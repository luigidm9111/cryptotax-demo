import { normalizeMarketPriceSymbol } from './live-market-prices.mjs'

const STABLE_NO_UNREALIZED = new Set([
  'EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON',
  'USDC','USDT','USDC.E','USDCE','P1USD','USDT0','USDG','DAI','USDS','USDX',
  'EURE','EURe','EURC','EURX','EURS','EURT','CEUR','CEURC','XDAI','BUSD','TUSD','FDUSD',
  'WEEUR','weEUR','WEUR','AEUR',
])

export function isNoUnrealizedCurrency(currency) {
  return STABLE_NO_UNREALIZED.has(currency)
    || STABLE_NO_UNREALIZED.has(normalizeMarketPriceSymbol(currency))
}

export function isDashboardUnrealizedReady(value, date) {
  if (value?.date !== date) return false
  if (value.status === 'complete') return Number.isFinite(value.total) && Array.isArray(value.rows)
  if (value.status === 'incomplete') return value.total === null && value.rows === null
    && Array.isArray(value.missingCurrencies) && value.missingCurrencies.length > 0
  return value.status === 'unavailable' && value.total === null && value.rows === null
}

export function dashboardUnrealized({ date, today, portfolio, prices }) {
  if (date !== today || portfolio?.date !== date || !portfolio) return { date, total: null, rows: null, status: 'unavailable' }

  const eligible = (portfolio.holdings ?? []).filter(holding => !holding.isSpam && !holding.unrealizedExcluded
    && !isNoUnrealizedCurrency(holding.currency)
    && Number.isFinite(holding.qty) && holding.qty > 0
    && Number.isFinite(holding.costBasisEur) && holding.costBasisEur > 0)
  if (!eligible.length) return { date, total: null, rows: null, status: 'unavailable' }
  const missingCurrencies = [...new Set(eligible.filter(holding => {
    const price = prices?.[holding.currency]?.price
    return !Number.isFinite(price) || price <= 0
  }).map(holding => holding.currency))]
  if (missingCurrencies.length) return { date, total: null, rows: null, status: 'incomplete', missingCurrencies }

  let total = 0
  const rows = []
  for (const holding of eligible) {
    const quoted = prices[holding.currency]
    const livePrice = quoted.price
    if (livePrice <= 0) continue
    const avgCost = holding.qty > 0 && holding.costBasisEur > 0 ? holding.costBasisEur / holding.qty : 0
    if (avgCost <= 0 || avgCost > livePrice * 10) continue
    const unrealized = (livePrice - avgCost) * holding.qty
    total += unrealized
    if (Math.abs(unrealized) > 0.5) rows.push({ currency: holding.currency, unrealized: Math.round(unrealized * 100) / 100 })
  }
  rows.sort((a, b) => Math.abs(b.unrealized) - Math.abs(a.unrealized))
  return { date, total, rows: rows.slice(0, 20), status: 'complete' }
}

export { STABLE_NO_UNREALIZED }
