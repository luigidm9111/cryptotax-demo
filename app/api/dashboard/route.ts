import { NextRequest, NextResponse } from 'next/server'
import { client, initDb } from '@/lib/db'
import { requireUserOr401, requireUserOrControlOr401 } from '@/lib/api-auth'
import { parseFiscalYear } from '@/lib/tax-policy'
import { portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { readDerivedResponse, registerDerivedBuilder, derivedBuilders } from '@/lib/derived-response'
import { ensurePrecomputeSchema } from '@/lib/precompute-store.mjs'
import { buildDashboardResponse } from '@/lib/dashboard-response'
import { buildPortfolioResponse, createPortfolioCalculationContext } from '@/lib/portfolio-response'
import { buildWalletResponse } from '@/lib/wallet-response'
import { groupWalletCards } from '@/lib/logical-wallets.mjs'
import { dashboardUnrealized } from '@/lib/dashboard-unrealized.mjs'

async function calculateDashboardChild(view: string, userId: number, options: URLSearchParams) {
  const builder = derivedBuilders.get(view)
  if (!builder) throw new Error(`Missing Dashboard calculator: ${view}`)
  const response = await builder(new NextRequest(`http://localhost/worker?${options}`), userId)
  if (!response.ok) throw new Error(`Dashboard calculator failed: ${view}`)
  return response.json()
}

registerDerivedBuilder('dashboard', async (req, userId) => {
  const year = Number(req.nextUrl.searchParams.get('year'))
  const date = req.nextUrl.searchParams.get('date')!
  const dashboard = await (await buildDashboardResponse(userId, year)).json()
  const portfolioContext = createPortfolioCalculationContext(userId, date)
  const portfolio = await (await buildPortfolioResponse(userId, new URLSearchParams({ date }), portfolioContext)).json()
  const wallets = groupWalletCards(await (await buildWalletResponse(userId, new URLSearchParams())).json(), userId)
  const chartViews = { cashback: 'chart-cashback', rewards: 'chart-rewards', pnl: 'chart-pnl' }
  const chartEntries = await Promise.all(Object.entries(chartViews).map(async ([kind, view]) => [
    kind, await calculateDashboardChild(view, userId, new URLSearchParams({ year: String(year) })),
  ] as const))
  const walletPortfolioEntries = await Promise.all(wallets.map(async wallet => {
    const response = await buildPortfolioResponse(userId, new URLSearchParams({ date, wallet_id: String(wallet.id) }), portfolioContext)
    if (!response.ok) throw new Error('Dashboard wallet portfolio failed')
    return [String(wallet.id), await response.json()] as const
  }))
  // Cards and click details must use the same date-scoped valuation, including
  // imported wallets whose generic wallet card has no live snapshot.
  const walletPortfolios = Object.fromEntries(walletPortfolioEntries)
  for (const wallet of wallets) wallet.valueEur = walletPortfolios[String(wallet.id)].totalEur
  const currencies: string[] = [...new Set<string>(portfolio.holdings
    .filter((holding: { valueEur: number }) => holding.valueEur > 1)
    .map((holding: { currency: string }) => holding.currency)
    .filter((currency: string) => currency.length <= 128 && !/[\x00-\x1f]/.test(currency)))]
  const currencyEntries = await Promise.all(currencies.map(async currency => [
    currency, await calculateDashboardChild('portfolio-by-wallet', userId, new URLSearchParams({ currency, date })),
  ] as const))
  const prices = Object.fromEntries(portfolio.holdings
    .filter((holding: { priceFresh?: boolean; lastPrice: number }) => holding.priceFresh === true && Number.isFinite(holding.lastPrice) && holding.lastPrice > 0)
    .map((holding: { currency: string; lastPrice: number }) => [holding.currency, { price: holding.lastPrice, source: 'snapshot' }]))
  const unrealized = dashboardUnrealized({ date, today: portfolioTodayRome(), portfolio, prices })
  const priceIncomplete = unrealized.status === 'incomplete'
  return NextResponse.json({
    ...dashboard, portfolio, wallets, prices, priceIncomplete, priceCacheMaxAgeMs: 300000,
    charts: Object.fromEntries(chartEntries),
    walletPortfolios,
    portfolioByCurrency: Object.fromEntries(currencyEntries),
    unrealized,
  })
})

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const today = portfolioTodayRome()
  const year = parseFiscalYear(req.nextUrl.searchParams.get('year') ?? today.slice(0,4))
  if (year == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  return readDerivedResponse('dashboard', user.id, req.nextUrl.searchParams)
}

// Existing control-plane guard, no session minting and no token-bearing source.
// Called once AFTER the existing balance cycle, not by the Dashboard browser.
export async function POST(req: NextRequest) {
  const actor = await requireUserOrControlOr401(req)
  if (actor instanceof NextResponse) return actor
  if (!actor.control) return NextResponse.json({ error: 'Control plane required' }, { status: 403 })
  await initDb()
  await ensurePrecomputeSchema(client)
  await client.execute('UPDATE precompute_epochs SET revision=revision+1,dirty_at=unixepoch()')
  return NextResponse.json({ queued: true }, { status: 202 })
}
