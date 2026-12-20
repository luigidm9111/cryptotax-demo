export const COINGECKO_IDS = {
  ETH: 'ethereum', OP: 'optimism', WETH: 'ethereum', WBTC: 'wrapped-bitcoin',
  xDAI: 'xdai', XDAI: 'xdai', MATIC: 'matic-network', CRO: 'crypto-com-chain',
  GNO: 'gnosis', USDC: 'usd-coin', 'USDC.E': 'usd-coin', USDCE: 'usd-coin',
  USDT: 'tether', DAI: 'dai', EURE: 'monerium-eur-money', EURC: 'euro-coin',
  SAFE: 'safe', LINK: 'chainlink', AAVE: 'aave',
  STRK: 'starknet', XPL: 'plasma', WXPL: 'plasma', SOL: 'solana', JUP: 'jupiter-exchange-solana',
  B3TR: 'vebetterdao', VET: 'vechain', VTHO: 'vethor-token',
}

const COINPAPRIKA_IDS = {
  ETH: 'eth-ethereum',
  WETH: 'eth-ethereum',
  WBTC: 'wbtc-wrapped-bitcoin',
  OP: 'op-optimism',
  xDAI: 'xdai-xdai',
  XDAI: 'xdai-xdai',
  MATIC: 'matic-polygon',
  CRO: 'cro-cryptocom-chain',
  GNO: 'gno-gnosis',
  USDC: 'usdc-usd-coin',
  'USDC.E': 'usdc-usd-coin',
  USDCE: 'usdc-usd-coin',
  USDT: 'usdt-tether',
  DAI: 'dai-dai',
  EURE: 'eure-monerium-eur-emoney',
  EURC: 'euroc-euro-coin',
  SAFE: 'safe-safe-token',
  LINK: 'link-chainlink',
  AAVE: 'aave-new',
  STRK: 'strk-starknet',
  SOL: 'sol-solana',
  JUP: 'jup-jupiter-exchange-token',
  B3TR: 'b3tr-vebetterdao',
  VET: 'vet-vechain',
  VTHO: 'vtho-vethor-token',
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function fetchJsonWithRetry(url, {
  fetchImpl = fetch,
  headers = {},
  retries = 4,
  sleepImpl = defaultSleep,
  timeoutMs = 15_000,
} = {}) {
  let lastError
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'crypto-tax-italy/1.0', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status} after ${retries} attempts`)
      } else if (!res.ok) {
        throw Object.assign(new Error(`HTTP ${res.status}`), { retryable: false })
      } else {
        return await res.json()
      }
    } catch (error) {
      lastError = error
      if (error?.retryable === false || attempt === retries) break
    }
    if (attempt < retries) await sleepImpl(Math.min(800 * 2 ** (attempt - 1), 6000))
  }
  throw lastError ?? new Error(`Price request failed after ${retries} attempts`)
}

function validPrice(value) {
  const price = Number(value)
  return Number.isFinite(price) && price > 0 ? price : null
}

export function normalizeMarketPriceSymbol(currency) {
  const symbol = String(currency ?? '').trim()
  return /^[A-Za-z0-9.]+$/.test(symbol) ? symbol.toUpperCase() : null
}

export async function getLiveEurPrices(symbols, {
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  now = Date.now(),
  maxFallbackAgeMs = 6 * 60 * 60 * 1000,
  cache = null,
  cacheTtlMs = 60_000,
} = {}) {
  const prices = {}
  const requested = [...new Set(symbols.map(String))].filter(symbol=>{
    const cached=cache?.get(symbol)
    if(cached && now-cached.at>=0 && now-cached.at<=cacheTtlMs && validPrice(cached.price)!=null) {prices[symbol]=cached.price;return false}
    return true
  })
  const normalized = requested.map(symbol => [symbol, normalizeMarketPriceSymbol(symbol)])
  const cgIds = [...new Set(normalized.map(([, symbol]) => symbol && COINGECKO_IDS[symbol]).filter(Boolean))]

  if (cgIds.length) {
    try {
      const data = await fetchJsonWithRetry(
        `https://api.coingecko.com/api/v3/simple/price?ids=${cgIds.join(',')}&vs_currencies=eur`,
        { fetchImpl, sleepImpl },
      )
      for (const [symbol, key] of normalized) {
        const price = key ? validPrice(data?.[COINGECKO_IDS[key]]?.eur) : null
        if (price != null) prices[symbol] = price
      }
    } catch {}
  }

  for (const symbol of requested) {
    const key = normalizeMarketPriceSymbol(symbol)
    const paprikaId = key && COINPAPRIKA_IDS[key]
    if (prices[symbol] != null || !paprikaId) continue
    try {
      const data = await fetchJsonWithRetry(
        `https://api.coinpaprika.com/v1/tickers/${paprikaId}?quotes=EUR`,
        { fetchImpl, sleepImpl },
      )
      const updatedAt = Date.parse(data?.last_updated)
      const age = now - updatedAt
      const price = validPrice(data?.quotes?.EUR?.price)
      if (!Number.isFinite(updatedAt) || age < -10 * 60 * 1000 || age > maxFallbackAgeMs || price == null) continue
      prices[symbol] = price
    } catch {}
  }

  if(cache) for(const [symbol,price] of Object.entries(prices)) {
    if(requested.includes(symbol)) cache.set(symbol,{price,at:now})
  }
  return prices
}
