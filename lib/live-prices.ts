import { client } from '@/lib/db'
import { normalizeMarketPriceSymbol } from './live-market-prices.mjs'

// ── Live price helpers (same sources as /api/prices) ─────────────────────────
const EUR_STABLE = new Set(['EUR','EURX','EURC','EURE','CEUR','CEURC','EURS','XDAI','DAI','SDAI','WEUR','WEEUR','USDS','AEUR'])
const USD_STABLE = new Set(['USD','USDC','USDT','USDC.E','USDCE','P1USD','USDT0','USDG'])

const COINGECKO_IDS: Record<string, string> = {
  BTC:'bitcoin', ETH:'ethereum', SOL:'solana', BNB:'binancecoin', MATIC:'matic-network',
  AVAX:'avalanche-2', DOT:'polkadot', ADA:'cardano', XRP:'ripple', LINK:'chainlink',
  UNI:'uniswap', AAVE:'aave', NEXO:'nexo', CRO:'crypto-com-chain',
  WETH:'weth', WBTC:'wrapped-bitcoin', STETH:'staked-ether', GNO:'gnosis',
  OP:'optimism', ARB:'arbitrum', STRK:'starknet', ETHFI:'ether-fi',
  PENDLE:'pendle', ENA:'ethena', SAFE:'safe', WEETH:'wrapped-eeth', LIQUIDETH:'ether-fi-liquid-eth', LIQUIDUSD:'ether-fi-liquid-usd',
  LDO:'lido-dao', CRV:'curve-dao-token', MKR:'maker', COW:'cow-protocol',
  JUP:'jupiter-exchange-solana', LUNA:'terra-luna-2',
  SDAI:'savings-dai', GHO:'gho', MORPHO:'morpho',
  WPAY:'wpay', B3TR:'vebetterdao', VET:'vechain',
}
const BINANCE_SYMS: Record<string, string> = {
  VVS:'VVS', CRC:'CRO', WXPL:'XPL', MTD:'MTD', FER:'FER', GCRC:'CRO', COW:'COW', LUNA:'LUNA',
}
let cgCache: { data: Record<string, number>; ts: number } | null = null
let bnCache: { eurPerUsdt: number; ts: number } | null = null
const CACHE_TTL = 5 * 60 * 1000

export async function getLivePrices(symbols: string[]): Promise<Record<string, number>> {
  const prices: Record<string, number> = {}
  const normalized = symbols.map(symbol => [symbol, normalizeMarketPriceSymbol(symbol)] as const)
  // Stables first
  for (const [symbol, key] of normalized) {
    if (key && EUR_STABLE.has(key)) prices[symbol] = 1.0
    else if (key && USD_STABLE.has(key)) prices[symbol] = 0.92
  }
  const needCG = [...new Set(normalized.filter(([symbol, key]) => !prices[symbol] && key && COINGECKO_IDS[key]).map(([, key]) => key!))]
  const needBN = [...new Set(normalized.filter(([symbol, key]) => !prices[symbol] && key && BINANCE_SYMS[key]).map(([, key]) => key!))]
  const fetches: Promise<void>[] = []
  if (needCG.length) {
    fetches.push((async () => {
      const now = Date.now()
      if (!cgCache || now - cgCache.ts >= CACHE_TTL) {
        try {
          const ids = [...new Set(needCG.map(s => COINGECKO_IDS[s]))].join(',')
          const cgKey = process.env.COINGECKO_API_KEY ?? ''
          const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=eur`, {
            signal: AbortSignal.timeout(8000),
            headers: cgKey ? { 'x-cg-demo-api-key': cgKey } : {},
          })
          if (res.ok) {
            const json = await res.json() as Record<string, { eur: number }>
            const data: Record<string, number> = {}
            for (const [sym, id] of Object.entries(COINGECKO_IDS)) {
              if (json[id]?.eur) data[sym] = json[id].eur
            }
            cgCache = { data, ts: now }
          }
        } catch { /* use stale */ }
      }
      if (cgCache && Date.now() - cgCache.ts < CACHE_TTL) {
        for (const [symbol, key] of normalized) {
          if (key && cgCache.data[key]) prices[symbol] = cgCache.data[key]
        }
      }
    })())
  }
  if (needBN.length) {
    fetches.push((async () => {
      const now = Date.now()
      if (!bnCache || now - bnCache.ts >= CACHE_TTL) {
        try {
          const r = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=EURUSDT', { signal: AbortSignal.timeout(5000) })
          if (r.ok) {
            const { price } = await r.json() as { price: string }
            const eurPerUsdt = 1 / Number(price)
            if (Number.isFinite(eurPerUsdt) && eurPerUsdt > 0) bnCache = { eurPerUsdt, ts: now }
          }
        } catch { bnCache ??= { eurPerUsdt: 0.92, ts: 0 } }
      }
      const eurPerUsdt = bnCache?.eurPerUsdt ?? 0.92
      if (!bnCache || Date.now() - bnCache.ts >= CACHE_TTL) return
      await Promise.all(needBN.map(async sym => {
        try {
          const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${BINANCE_SYMS[sym]}USDT`, { signal: AbortSignal.timeout(5000) })
          if (r.ok) {
            const { price } = await r.json() as { price: string }
            const priceEur = Number(price) * eurPerUsdt
            if (Number.isFinite(priceEur) && priceEur > 0) {
              for (const [symbol, key] of normalized) if (key === sym) prices[symbol] = priceEur
            }
          }
        } catch { /* skip */ }
      }))
    })())
  }
  await Promise.all(fetches)
  // Manual overrides from DB
  if (symbols.length) {
    const overrideKeys = [...new Set(symbols.map(symbol => String(symbol).trim().toUpperCase()).filter(Boolean))]
    const ph = overrideKeys.map(() => '?').join(',')
    const over = await client.execute({ sql: `SELECT symbol, price_eur FROM token_price_overrides WHERE symbol IN (${ph})`, args: overrideKeys })
    const overrides = new Map(over.rows.map(row => [String(row[0]).toUpperCase(), Number(row[1])]))
    for (const symbol of symbols) {
      const price = overrides.get(String(symbol).trim().toUpperCase())
      if (price !== undefined && Number.isFinite(price) && price > 0) prices[symbol] = price
    }
  }
  return prices
}
