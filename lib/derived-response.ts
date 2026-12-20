import { NextRequest, NextResponse } from 'next/server'
import { client, initDb } from '@/lib/db'
import { derivedIdentity } from './precompute-identity.mjs'
import { ensurePrecomputeSchema, readOutput, requestVariant } from './precompute-store.mjs'
import { VIEW_OPTIONS } from './precompute-options.mjs'
import { ownedLogicalMembers } from './logical-members.mjs'
import { readDashboardPhoto } from './dashboard-photo.mjs'
import { portfolioTodayRome } from './portfolio-date.mjs'
import { isDashboardUnrealizedReady } from './dashboard-unrealized.mjs'

export type DerivedBuilder = (req: NextRequest, userId: number) => Promise<Response>
// Explicit calculator adapters: called only by the compiled worker, never GET.
export const derivedBuilders = new Map<string, DerivedBuilder>()
export function registerDerivedBuilder(view: string, build: DerivedBuilder) {
  if (!(view in VIEW_OPTIONS)) throw new Error('Unsupported calculator registration')
  derivedBuilders.set(view, build)
}
function dashboardBundleReady(value: any, expected: { year?: string | number; date?: string } = {}) {
  const date = value?.portfolio?.date
  const wallets = value?.wallets
  const walletPortfolios = value?.walletPortfolios
  const portfolioByCurrency = value?.portfolioByCurrency
  const charts = value?.charts
  const currentDate = date === portfolioTodayRome()
  return typeof date === 'string'
    && (expected.year === undefined || String(value.year) === String(expected.year))
    && (expected.date === undefined || date === expected.date)
    && Array.isArray(wallets) && Array.isArray(value.portfolio?.holdings)
    && typeof value.portfolio.totalEur === 'number'
    && walletPortfolios && typeof walletPortfolios === 'object'
    && portfolioByCurrency && typeof portfolioByCurrency === 'object'
    && wallets.every((wallet: { id: number }) => {
      const snapshot = walletPortfolios[String(wallet.id)]
      return snapshot?.date === date && Array.isArray(snapshot.holdings) && typeof snapshot.totalEur === 'number'
    })
    && (!currentDate || wallets.every((wallet: { id: number; valueEur?: number }) => {
      const snapshot = walletPortfolios[String(wallet.id)]
      return typeof wallet.valueEur === 'number' && Math.abs(snapshot.totalEur - wallet.valueEur) < 0.01
    }))
    && value.portfolio.holdings.filter((holding: { valueEur?: number }) => (holding.valueEur ?? 0) > 1)
      .every((holding: { currency: string }) => Array.isArray(portfolioByCurrency[holding.currency]?.breakdown) && portfolioByCurrency[holding.currency]?.date === date)
    && ['cashback', 'rewards', 'pnl'].every(kind => Array.isArray(charts?.[kind]?.chartData) && String(charts[kind].year) === String(value.year))
    && isDashboardUnrealizedReady(value.unrealized, date)
}
export async function readDerivedResponse(view: string, userId: number, params = new URLSearchParams()) {
  await initDb()
  await ensurePrecomputeSchema(client)
  if (params.toString().length > 2048) return NextResponse.json({ error: 'Filtri troppo lunghi' }, { status: 400 })
  let identity
  try { identity = derivedIdentity(view, params) }
  catch { return NextResponse.json({error:'Filtri non validi'},{status:400}) }
  const walletId=identity.options.wallet_id??identity.options.id
  if(walletId) {
    const group=await ownedLogicalMembers(client,userId,Number(walletId))
    if(!group) return NextResponse.json({error:'Wallet non trovato'},{status:404})
    identity=derivedIdentity(view,new URLSearchParams({...identity.options,[identity.options.wallet_id?'wallet_id':'id']:String(group.id)}))
  }
  try { await requestVariant(client, userId, identity) }
  catch { return NextResponse.json({error:'Limite varianti raggiunto; riprova più tardi'},{status:429}) }
  const output = await readOutput(client, userId, identity)
  const headers: Record<string,string> = { 'Cache-Control': 'private, no-store' }
  if (view === 'dashboard' && output?.status === 200) {
    let cached: any = null
    try { cached = JSON.parse(Buffer.from(output.body, 'base64').toString('utf8')) } catch { /* malformed legacy cache is not a complete photo */ }
    if (!dashboardBundleReady(cached, identity.options)) {
      await client.execute({ sql: 'UPDATE precompute_epochs SET revision=revision+1,dirty_at=unixepoch() WHERE user_id=? AND dirty_at=0', args: [userId] })
      return NextResponse.json({ error: 'Prima fotografia in preparazione in background', photoUnavailable: true, updating: true }, { status: 503, headers: { ...headers, 'Retry-After': '5' } })
    }
  }
  if (!output) {
    // Legacy fallback is exact-key and read-only; never substitute a different requested date.
    if(view==='dashboard') {
      const legacy=await readDashboardPhoto(client,{userId,year:Number(identity.options.year),date:String(identity.options.date)})
      if(legacy && dashboardBundleReady(legacy, identity.options)) {
        const photo={...legacy.photo,updating:true,sourceYear:Number(identity.options.year),sourceDate:String(identity.options.date),requestedOptions:identity.options,provenance:'legacy-dashboard-photo'}
        Object.assign(headers,{'X-Snapshot-Fetched-At':photo.fetchedAt,'X-Prices-As-Of':photo.priceAsOf??'unknown','X-Snapshot-Updating':'true','X-Snapshot-Stale':String(photo.stale)})
        return NextResponse.json({...legacy,photo},{status:200,headers})
      }
    }
    return NextResponse.json({ error: 'Prima fotografia in preparazione in background', photoUnavailable: true, updating: true }, { status: 503, headers: { ...headers, 'Retry-After': '5' } })
  }
  if (output.photo.stale && !output.pending && output.photo.variant.retryAt<=Date.now()/1000) await client.execute({ sql: 'UPDATE precompute_epochs SET dirty_at=1 WHERE user_id=? AND dirty_at=0', args: [userId] })
  Object.assign(headers, output.headers, { 'Cache-Control': 'private, no-store',
    'X-Snapshot-Fetched-At': output.photo.fetchedAt, 'X-Prices-As-Of': output.photo.priceAsOf ?? 'unknown',
    'X-Snapshot-Updating': String(output.photo.updating), 'X-Snapshot-Stale': String(output.photo.stale),'X-Sync-Incomplete':String(output.photo.sync.partial) })
  const bytes = Buffer.from(output.body, 'base64')
  if ((headers['content-type'] ?? '').includes('application/json')) {
    const value = JSON.parse(bytes.toString('utf8'))
    // Keep array response contracts. Their metadata is in the response headers.
    if (value && typeof value === 'object' && !Array.isArray(value)) value.photo = output.photo
    return NextResponse.json(value, { status: output.status, headers })
  }
  return new NextResponse(bytes as unknown as BodyInit, { status: output.status, headers })
}
