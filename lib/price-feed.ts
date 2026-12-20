// Prezzi correnti in EUR da Binance (CryptoCompare richiede ora una chiave a pagamento).
const BINANCE_TICKER = 'https://api.binance.com/api/v3/ticker/price'
const STABLECOINS = new Set(['EUR', 'USD', 'USDT', 'USDC', 'EURE', 'XDAI', 'SDAI', 'EURC', 'WEEUR', 'AEUR'])
// Prezzo fisso per token senza mercato affidabile (decisione di maintainer, 15/12/2026).
const FIXED_EUR: Record<string, number> = { CRC: 0.01 }

export async function fetchPricesEur(symbols: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  const toFetch: string[] = []
  for (const s of symbols) {
    const up = s.toUpperCase()
    if (STABLECOINS.has(up)) result.set(s, 1)
    else if (FIXED_EUR[up] != null) result.set(s, FIXED_EUR[up])
    else toFetch.push(s)
  }
  if (toFetch.length === 0) return result

  try {
    const res = await fetch(BINANCE_TICKER, { signal: AbortSignal.timeout(10_000) })
    const data = await res.json() as Array<{ symbol: string; price: string }>
    const prices = new Map(data.map(t => [t.symbol, Number(t.price)]))
    const eurUsd = prices.get('EURUSDT')
    if (!eurUsd || !(eurUsd > 0)) return result
    for (const s of toFetch) {
      const usd = prices.get(`${s.toUpperCase()}USDT`)
      if (usd && usd > 0) result.set(s, usd / eurUsd)
    }
  } catch (e) {
    console.error('Price fetch error:', e)
  }
  return result
}
