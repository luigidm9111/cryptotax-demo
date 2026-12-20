import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('prices', req => calculate(req))

initDb()

// EUR-pegged stablecoins: always = 1.0
const EUR_STABLE: Record<string, number> = {
  EUR: 1, EURX: 1, EURC: 1, EURT: 1, EURE: 1, AEUR: 1, AGEUR: 1, CEUR: 1,
  STEUR: 1, EURA: 1, EUROE: 1, EUROC: 1, LIQUIDEUR: 1,
}

// Symbol → CoinGecko ID mapping
const COINGECKO_IDS: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana',
  BNB: 'binancecoin', MATIC: 'matic-network', POL: 'matic-network',
  AVAX: 'avalanche-2', DOT: 'polkadot', ADA: 'cardano',
  XRP: 'ripple', LTC: 'litecoin', BCH: 'bitcoin-cash', DOGE: 'dogecoin',
  LINK: 'chainlink', UNI: 'uniswap', AAVE: 'aave',
  CRV: 'curve-dao-token', COMP: 'compound-governance-token',
  SNX: 'havven', MKR: 'maker', YFI: 'yearn-finance',
  SUSHI: 'sushi', '1INCH': '1inch',
  NEXO: 'nexo', CRO: 'crypto-com-chain',
  USDC: 'usd-coin', USDT: 'tether', DAI: 'dai', BUSD: 'binance-usd',
  WETH: 'weth', WBTC: 'wrapped-bitcoin', STETH: 'staked-ether',
  CBETH: 'coinbase-wrapped-staked-eth', RETH: 'rocket-pool-eth',
  LDO: 'lido-dao', RPL: 'rocket-pool', FXS: 'frax-share',
  FRAX: 'frax', LUSD: 'liquity-usd', CRVUSD: 'crvusd',
  GNO: 'gnosis', XDAI: 'xdai', wxDAI: 'wrapped-xdai', SDAI: 'savings-dai',
  OP: 'optimism', ARB: 'arbitrum', STRK: 'starknet',
  IMX: 'immutable-x', BLUR: 'blur',
  PENDLE: 'pendle', ENA: 'ethena', ETHFI: 'ether-fi',
  VVS: 'vvs-finance', CRC: 'crypto-com-chain', ATOM: 'cosmos',
  NEAR: 'near', FTM: 'fantom', SHIB: 'shiba-inu', PEPE: 'pepe',
  INJ: 'injective-protocol', TIA: 'celestia', PYTH: 'pyth-network',
  COW: 'cow-protocol', GRT: 'the-graph', FET: 'fetch-ai',
  EIGEN: 'eigenlayer', SAFE: 'safe',
  METH: 'mantle-staked-ether', EZETH: 'renzo-restaked-eth',
  RSETH: 'kelp-dao-restaked-eth', WEETH: 'wrapped-eeth', LIQUIDETH: 'ether-fi-liquid-eth', LIQUIDUSD: 'ether-fi-liquid-usd', B3TR: 'vebetterdao',
  WPAY: 'wpay',  // WirexPay
}

// Binance symbol overrides (symbol → Binance pair base)
const BINANCE_SYMS: Record<string, string> = {
  VVS: 'VVS', CRC: 'CRO', WXPL: 'XPL', MTD: 'MTD', FER: 'FER',
  GCRC: 'CRO', COW: 'COW', LUNA: 'LUNA',
}

let cgCache: { data: Record<string, number>; ts: number } | null = null
let bnCache: { eurPerUsdt: number; ts: number } | null = null
const CACHE_TTL = 5 * 60 * 1000 // 5 min

async function getEurPerUsdt(): Promise<number> {
  const now = Date.now()
  if (bnCache && now - bnCache.ts < CACHE_TTL) return bnCache.eurPerUsdt
  try {
    const r = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=EURUSDT',
      { signal: AbortSignal.timeout(5000) })
    if (!r.ok) return bnCache?.eurPerUsdt ?? 0.92
    const { price } = await r.json() as { price: string }
    const eurPerUsdt = 1 / parseFloat(price) // EURUSDT = how many USDT per 1 EUR → invert
    bnCache = { eurPerUsdt, ts: now }
    return eurPerUsdt
  } catch { return bnCache?.eurPerUsdt ?? 0.92 }
}

async function fetchBinancePrices(symbols: string[]): Promise<Record<string, number>> {
  const needed = symbols.filter(s => BINANCE_SYMS[s])
  if (!needed.length) return {}
  const eurPerUsdt = await getEurPerUsdt()
  const results: Record<string, number> = {}
  await Promise.all(needed.map(async sym => {
    const base = BINANCE_SYMS[sym]
    try {
      const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${base}USDT`,
        { signal: AbortSignal.timeout(5000) })
      if (!r.ok) return
      const { price } = await r.json() as { price: string }
      results[sym] = parseFloat(price) * eurPerUsdt
    } catch { /* skip */ }
  }))
  return results
}

async function fetchCoinGeckoPrices(symbols: string[]): Promise<Record<string, number>> {
  const now = Date.now()
  if (cgCache && now - cgCache.ts < CACHE_TTL) return cgCache.data

  const ids = [...new Set(symbols.map(s => COINGECKO_IDS[s.toUpperCase()]).filter(Boolean))]
  if (!ids.length) return cgCache?.data ?? {}

  try {
    const cgKey = process.env.COINGECKO_API_KEY ?? ''
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=eur`,
      {
        signal: AbortSignal.timeout(8000),
        headers: cgKey ? { 'x-cg-demo-api-key': cgKey } : {},
      }
    )
    if (!res.ok) return cgCache?.data ?? {}
    const json = await res.json() as Record<string, { eur: number }>

    const idToPrice = new Map(Object.entries(json).map(([id, v]) => [id, v.eur]))
    const result: Record<string, number> = {}
    for (const [sym, id] of Object.entries(COINGECKO_IDS)) {
      const price = idToPrice.get(id)
      if (price !== undefined) result[sym] = price
    }
    cgCache = { data: result, ts: now }
    return result
  } catch {
    return cgCache?.data ?? {}
  }
}

type PriceSource = 'stable' | 'coingecko' | 'binance' | 'override' | 'unknown'

// GET /api/prices?symbols=ETH,BTC,NEXO
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('prices', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get('symbols') ?? ''
  const symbols = raw ? raw.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : []

  const [cgPrices, bnPrices, overrideRows] = await Promise.all([
    fetchCoinGeckoPrices(symbols),
    fetchBinancePrices(symbols),
    client.execute({ sql: `SELECT symbol, price_eur FROM token_price_overrides`, args: [] }),
  ])

  const overrides: Record<string, number> = {}
  for (const row of overrideRows.rows) {
    overrides[row[0] as string] = Number(row[1])
  }

  const allSyms = symbols.length
    ? symbols
    : [...Object.keys(EUR_STABLE), ...Object.keys(cgPrices), ...Object.keys(bnPrices), ...Object.keys(overrides)]

  const prices: Record<string, { price: number; source: PriceSource }> = {}
  for (const sym of [...new Set(allSyms)]) {
    if (overrides[sym] !== undefined) {
      prices[sym] = { price: overrides[sym], source: 'override' }
    } else if (EUR_STABLE[sym] !== undefined) {
      prices[sym] = { price: EUR_STABLE[sym], source: 'stable' }
    } else if (cgPrices[sym] !== undefined) {
      prices[sym] = { price: cgPrices[sym], source: 'coingecko' }
    } else if (bnPrices[sym] !== undefined) {
      prices[sym] = { price: bnPrices[sym], source: 'binance' }
    } else {
      prices[sym] = { price: 0, source: 'unknown' }
    }
  }

  return NextResponse.json(
    { prices, overrides },
    { headers: { 'Cache-Control': 'public, max-age=120, stale-while-revalidate=60' } }
  )
}

// POST /api/prices — set manual override
export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  const { symbol, priceEur } = await req.json() as { symbol: string; priceEur: number }
  if (!symbol || typeof priceEur !== 'number') {
    return NextResponse.json({ error: 'symbol and priceEur required' }, { status: 400 })
  }
  const sym = symbol.toUpperCase()
  await client.execute({
    sql: `INSERT INTO token_price_overrides (symbol, price_eur, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(symbol) DO UPDATE SET price_eur = excluded.price_eur, updated_at = excluded.updated_at`,
    args: [sym, priceEur, new Date().toISOString()],
  })
  // Invalidate CoinGecko cache so next GET refetches
  if (cgCache) delete cgCache.data[sym]
  return NextResponse.json({ ok: true, symbol: sym, priceEur })
}

// DELETE /api/prices?symbol=CRC
export async function DELETE(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  const symbol = req.nextUrl.searchParams.get('symbol')?.toUpperCase()
  if (!symbol) return NextResponse.json({ error: 'symbol required' }, { status: 400 })
  await client.execute({ sql: `DELETE FROM token_price_overrides WHERE symbol = ?`, args: [symbol] })
  return NextResponse.json({ ok: true, symbol })
}
