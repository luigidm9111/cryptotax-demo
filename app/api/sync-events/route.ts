import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { ensurePrecomputeSchema } from '@/lib/precompute-store.mjs'
import { parseOptionalPositiveInteger } from '@/lib/request-params.mjs'
import { sanitizeSyncError } from '@/lib/sync-events.mjs'

initDb()

const MAX_LIMIT = 100
const VALID_PHASES = new Set(['sync', 'balance', 'calcolo'])
const VALID_STATUSES = new Set(['started', 'succeeded', 'partial', 'failed'])

function eventFromRow(row: any) {
  let value: any
  try { value = JSON.parse(String(row[1])) } catch { return null }
  if (!VALID_PHASES.has(value?.phase) || !VALID_STATUSES.has(value?.status)) return null
  return {
    id: Number(row[0]),
    phase: value.phase,
    status: value.status,
    source: ['daily', 'manual', 'system'].includes(value.source) ? value.source : 'system',
    scope: ['wallet', 'cycle', 'generation'].includes(value.scope) ? value.scope : 'cycle',
    walletId: value.walletId != null && Number.isSafeInteger(Number(value.walletId)) && Number(value.walletId) > 0 ? Number(value.walletId) : null,
    walletName: value.walletName == null ? null : sanitizeSyncError(value.walletName).slice(0, 120),
    chain: value.chain == null ? null : sanitizeSyncError(value.chain).slice(0, 80),
    view: value.view == null ? null : sanitizeSyncError(value.view).slice(0, 80),
    startedAt: value.startedAt == null ? null : sanitizeSyncError(value.startedAt).slice(0, 40),
    durationMs: value.durationMs != null && Number.isFinite(Number(value.durationMs)) ? Number(value.durationMs) : null,
    error: value.error == null ? null : sanitizeSyncError(value.error),
    interrupted: false,
    summary: value.summary && typeof value.summary === 'object' ? value.summary : null,
    createdAt: String(row[2]),
  }
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()
  await ensurePrecomputeSchema(client)

  const params = req.nextUrl.searchParams
  const limitRaw = params.get('limit')
  const parsedLimit = parseOptionalPositiveInteger(limitRaw)
  if (parsedLimit === undefined) return NextResponse.json({ error: 'limit non valido' }, { status: 400 })
  const limit = Math.min(parsedLimit ?? 50, MAX_LIMIT)
  const before = parseOptionalPositiveInteger(params.get('before'))
  if (before === undefined) return NextResponse.json({ error: 'cursore non valido' }, { status: 400 })
  const status = params.get('status')
  if (status && !VALID_STATUSES.has(status)) return NextResponse.json({ error: 'status non valido' }, { status: 400 })
  const phase = params.get('phase')
  if (phase && !VALID_PHASES.has(phase)) return NextResponse.json({ error: 'phase non valida' }, { status: 400 })
  const includeCalculationsRaw=params.get('includeCalculations')
  if(includeCalculationsRaw!=null&&!['true','false'].includes(includeCalculationsRaw)) return NextResponse.json({error:'includeCalculations non valido'},{status:400})
  const includeCalculations=includeCalculationsRaw==='true'
  const walletId = parseOptionalPositiveInteger(params.get('walletId'))
  if (walletId === undefined) return NextResponse.json({ error: 'walletId non valido' }, { status: 400 })
  if (walletId !== null && !(await client.execute({ sql: 'SELECT 1 FROM wallets WHERE id=? AND user_id=?', args: [walletId, user.id] })).rows.length) {
    return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
  }

  const where = ["type='sync_event'", 'user_id=?']
  const args: (string | number)[] = [user.id]
  if (status) { where.push("json_extract(message,'$.status')=?"); args.push(status) }
  if(phase) {
    where.push(includeCalculations&&phase!=='calcolo'
      ? "(json_extract(message,'$.phase')=? OR json_extract(message,'$.phase')='calcolo')"
      : "json_extract(message,'$.phase')=?")
    args.push(phase)
  } else if(!includeCalculations) where.push("json_extract(message,'$.phase') != 'calcolo'")
  if (walletId !== null) { where.push("json_extract(message,'$.walletId')=?"); args.push(walletId) }
  if (before !== null) { where.push('id<?'); args.push(before) }

  const [rows, sync, calculation, earliest, wallets] = await Promise.all([
    client.execute({ sql: `SELECT id,message,created_at FROM notifications WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, args: [...args, limit + 1] }),
    client.execute({ sql: 'SELECT MAX(last_synced_at) FROM wallets WHERE user_id=?', args: [user.id] }),
    client.execute({ sql: 'SELECT MAX(fetched_at) FROM precompute_generations WHERE user_id=?', args: [user.id] }),
    client.execute({ sql: "SELECT MIN(created_at) FROM notifications WHERE type='sync_event' AND user_id=?", args: [user.id] }),
    client.execute({ sql: 'SELECT id,name,chain FROM wallets WHERE user_id=? ORDER BY name,id', args: [user.id] }),
  ])
  const hasMore = rows.rows.length > limit
  const selectedRows=rows.rows.slice(0,limit).map(row=>({row,event:eventFromRow(row)})).filter(item=>item.event)
  const events=selectedRows.map(item=>item.event!)
  await Promise.all(selectedRows.map(async({row,event})=>{
    if(event!.status!=='started') return
    let stored:any
    try { stored=JSON.parse(String(row[1])) } catch { return }
    const storedRunId=stored?.runId
    const runId=typeof storedRunId==='string'&&/^[\da-f-]{36}$/i.test(storedRunId)?storedRunId:null
    const terminal=runId
      ? await client.execute({sql:`SELECT 1 FROM notifications WHERE type='sync_event' AND user_id=?
          AND json_extract(message,'$.runId')=? AND json_extract(message,'$.phase')=?
          AND json_extract(message,'$.source')=? AND json_extract(message,'$.scope')=?
          AND json_extract(message,'$.status')!='started'
          AND COALESCE(json_extract(message,'$.walletId'),0)=? LIMIT 1`,
          args:[user.id,runId,event!.phase,event!.source,event!.scope,event!.walletId??0]})
      : typeof stored?.startedAt==='string'
        ? await client.execute({sql:`SELECT 1 FROM notifications WHERE type='sync_event' AND user_id=? AND id>?
            AND json_extract(message,'$.phase')=? AND json_extract(message,'$.source')=?
            AND json_extract(message,'$.scope')=? AND json_extract(message,'$.status')!='started'
            AND json_extract(message,'$.startedAt')=?
            AND COALESCE(json_extract(message,'$.view'),'')=?
            AND (?=0 OR COALESCE(json_extract(message,'$.walletId'),0)=?) LIMIT 1`,
            args:[user.id,event!.id,event!.phase,event!.source,event!.scope,stored.startedAt,event!.view??'',event!.walletId??0,event!.walletId??0]})
        : {rows:[]}
    if(terminal.rows.length) return
    const active=event!.scope==='wallet'
      ? await client.execute({sql:`SELECT 1 FROM precompute_sync_barriers WHERE name=? AND expires_at>unixepoch()${runId?' AND token=?':''}`,args:runId?[`wallet-${event!.walletId}`,runId]:[`wallet-${event!.walletId}`]})
      : event!.scope==='cycle'
        ? await client.execute({sql:`SELECT 1 FROM precompute_sync_barriers WHERE name='full-sync' AND expires_at>unixepoch()${runId?' AND token=?':''}`,args:runId?[runId]:[]})
        : await client.execute({sql:`SELECT 1 FROM precompute_jobs WHERE user_id=? AND lease_until>unixepoch()${runId?' AND lease_token=?':''}`,args:runId?[user.id,runId]:[user.id]})
    if(!active.rows.length) {
      event!.interrupted=true
      event!.error=event!.error??'Evento terminale assente; lease non attivo, esito non confermato.'
    }
  }))
  const lastEventId = events.at(-1)?.id
  return NextResponse.json({
    events,
    nextCursor: hasMore && lastEventId ? String(lastEventId) : null,
    freshness: {
      lastSuccessfulSync: sync.rows[0]?.[0] ?? null,
      lastSuccessfulCalculation: calculation.rows[0]?.[0] ?? null,
    },
    historyStartedAt: earliest.rows[0]?.[0] ?? null,
    wallets: wallets.rows.map(row => ({ id: Number(row[0]), name: sanitizeSyncError(row[1]).slice(0, 120), chain: sanitizeSyncError(row[2]).slice(0, 80) })),
  }, { headers: { 'Cache-Control': 'private, no-store' } })
}
