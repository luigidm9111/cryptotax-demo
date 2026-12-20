const DEFAULT_CRONOS_RPCS = Object.freeze([
  'https://cronos-evm-rpc.publicnode.com',
  'https://1rpc.io/cro',
  'https://cronos.drpc.org',
])

export async function fetchCronosNativeBalance(address, {
  fetchImpl = fetch,
  endpoints = DEFAULT_CRONOS_RPCS,
} = {}) {
  if (!/^0x[0-9a-f]{40}$/i.test(String(address))) throw new Error('Invalid Cronos address')
  let lastError = null
  for (const endpoint of endpoints) {
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'crypto-tax-italy/1.0' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (payload.error || !/^0x[0-9a-f]+$/i.test(String(payload.result))) {
        throw new Error(payload.error?.message || 'Malformed Cronos RPC balance')
      }
      const amount = Number(BigInt(payload.result)) / 1e18
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Malformed Cronos RPC amount')
      return { symbol: 'CRO', amount }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('Cronos RPC unavailable')
}

export { DEFAULT_CRONOS_RPCS }
