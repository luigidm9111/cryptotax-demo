import { fetchJsonWithRetry } from './live-market-prices.mjs'

const CHAINS = {
  base: {
    rpcUrl: 'https://mainnet.base.org',
    tokens: {
      '0x68c9af8041598dec77f26ab453dbcbaa60b7c409': { kind: 'erc4626', decimals: 6, asset: '0x6c66f349c032952aa0605e6171673beeb02cf901' },
      '0x6c66f349c032952aa0605e6171673beeb02cf901': { kind: 'erc4626', decimals: 6, asset: '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42' },
      '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42': { kind: 'stable', decimals: 6, priceSymbol: 'EURC' },
    },
  },
  gnosis: {
    rpcUrl: 'https://rpc.gnosischain.com',
    tokens: {
      '0x3e1c434541ecca30cd631b3a27170a223f896b03': { kind: 'erc4626', decimals: 18, asset: '0x9f40ca84a70685d2c48003b9dec27b3d98ace348' },
      '0x9f40ca84a70685d2c48003b9dec27b3d98ace348': { kind: 'erc4626', decimals: 18, asset: '0xcb444e90d8198415266c6a2724b7900fb12fc56e' },
      '0xcb444e90d8198415266c6a2724b7900fb12fc56e': { kind: 'stable', decimals: 18, priceSymbol: 'EURE' },
      '0xedbc7449a9b594ca4e053d9737ec5dc4cbccbfb2': { kind: 'atoken', decimals: 18, asset: '0xcb444e90d8198415266c6a2724b7900fb12fc56e' },
    },
  },
}

const DECIMALS = '0x313ce567'
const ASSET = '0x38d52e0f'
const CONVERT_TO_ASSETS = '0x07a2d13a'
const UNDERLYING_ASSET_ADDRESS = '0xb16a19de'
const rpcWord = value => BigInt(value).toString(16).padStart(64, '0')
const decodedWord = value => /^0x[0-9a-f]{64}$/i.test(value ?? '') ? BigInt(value) : null
const addressFromWord = value => /^0x[0-9a-f]{64}$/i.test(value ?? '') ? `0x${value.slice(-40).toLowerCase()}` : null
const chainKey = chain => String(chain ?? '').toLowerCase() === 'xdai' ? 'gnosis' : String(chain ?? '').toLowerCase()

// Configured 1:1 peg override for exact chain+contract pairs.
// Keyed by chain+contract, never by ticker: a same-named token elsewhere stays unpriced.
const PEGS = {
  // Static configured EUR unit price, not a verified market quote or fiat peg.
  gnosis: {
    '0x0aea21588dcebc3e52f39e8f8134f356f7597b30': 0.01,
    '0x6c4581c2b797971a63db3af371dceba8855ff4c7': 0.01,
    '0x548c20e6c24e4876e20dadbeab75362e2f5a4bc1': 0.01,
  },
  base: {
    '0x379e120c1921bfd8f5e0a1a3c699e7e800b66606': 'EUR', // WEUR
    '0xb4bb2032a73a53c0aa7dc9ee2d9658a978fa7bc2': 'USD', // WUSD
  },
  plasma: {
    '0x1cf1c71440ebd9cc998ce0b1b25ccef275c53d77': 'USD', // P1USD
  },
}

// GeckoTerminal current DEX price: validate network+contract, never resolve by symbol.
export async function quoteContractMarketEur({ chain, address, usdToEur, fetchImpl = fetch, sleepImpl }) {
  const network = { gnosis: 'xdai', base: 'base', cronos: 'cro', ethereum: 'eth', eth: 'eth', polygon: 'polygon_pos', arbitrum: 'arbitrum', optimism: 'optimism', scroll: 'scroll', plasma: 'plasma' }[chainKey(chain)]
  const contract = String(address ?? '').toLowerCase()
  if (!network || !/^0x[0-9a-f]{40}$/.test(contract) || !Number.isFinite(usdToEur) || usdToEur <= 0) return null
  try {
    const { data } = await fetchJsonWithRetry(`https://api.geckoterminal.com/api/v2/networks/${network}/tokens/${contract}`, { fetchImpl, sleepImpl, retries: 2 })
    const price = Number(data?.attributes?.price_usd)
    if (data?.type !== 'token' || data.id !== `${network}_${contract}` || String(data.attributes?.address).toLowerCase() !== contract || !Number.isFinite(price) || price <= 0) return null
    const eur = price * usdToEur
    return Number.isFinite(eur) && eur > 0 ? eur : null
  } catch { return null }
}

export function pegValueEur(chain, address, amount, usdToEur) {
  const currency = PEGS[chainKey(chain)]?.[String(address ?? '').toLowerCase()]
  if (!currency || !Number.isFinite(amount) || amount < 0) return null
  if (typeof currency === 'number') return amount * currency
  if (currency === 'EUR') return amount
  return Number.isFinite(usdToEur) && usdToEur > 0 ? amount * usdToEur : null
}

export function quoteSymbolsForKnownContract(chain, address) {
  const network = CHAINS[chainKey(chain)]
  const seen = new Set()
  let token = String(address ?? '').toLowerCase()
  while (network && !seen.has(token)) {
    seen.add(token)
    const config = network.tokens[token]
    if (!config) return []
    if (config.kind === 'stable') return [config.priceSymbol]
    token = config.asset
  }
  return []
}

async function ethCall(fetchImpl, rpcUrl, to, data) {
  try {
    const response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return null
    const json = await response.json()
    return typeof json.result === 'string' && /^0x[0-9a-f]{64}$/i.test(json.result) ? json.result.toLowerCase() : null
  } catch {
    return null
  }
}

export async function quoteKnownContractEur({ chain, address, amountRaw, prices, fetchImpl = fetch }) {
  const network = CHAINS[chainKey(chain)]
  let raw
  try { raw = BigInt(amountRaw) } catch { return null }
  const initialToken = String(address ?? '').toLowerCase()
  if (!network || !/^0x[0-9a-f]{40}$/.test(initialToken) || raw <= 0n) return null
  const priceSymbol = quoteSymbolsForKnownContract(chain, initialToken)[0]
  const priceEur = Number(prices?.[priceSymbol])
  if (!priceSymbol || !Number.isFinite(priceEur) || priceEur <= 0) return null

  const seen = new Set()
  let token = initialToken
  while (!seen.has(token)) {
    seen.add(token)
    const config = network.tokens[token]
    if (!config) return null
    const decimalsRaw = await ethCall(fetchImpl, network.rpcUrl, token, DECIMALS)
    if (decimalsRaw == null || decodedWord(decimalsRaw) !== BigInt(config.decimals)) return null

    if (config.kind === 'stable') {
      const amount = Number(raw) / 10 ** config.decimals
      const valueEur = amount * priceEur
      return Number.isFinite(valueEur) && valueEur > 0
        ? { amountRaw: raw, decimals: config.decimals, priceSymbol, priceEur, valueEur }
        : null
    }

    const underlying = await ethCall(
      fetchImpl,
      network.rpcUrl,
      token,
      config.kind === 'atoken' ? UNDERLYING_ASSET_ADDRESS : ASSET,
    )
    if (addressFromWord(underlying) !== config.asset) return null
    if (config.kind === 'erc4626') {
      const converted = await ethCall(fetchImpl, network.rpcUrl, token, `${CONVERT_TO_ASSETS}${rpcWord(raw)}`)
      raw = converted == null ? 0n : decodedWord(converted) ?? 0n
      if (raw <= 0n) return null
    }
    token = config.asset
  }
  return null
}
