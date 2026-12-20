const ENDPOINTS = {
  cashback: '/api/charts/cashback-timeline',
  rewards: '/api/charts/rewards-timeline',
  pnl: '/api/charts/pnl-timeline',
}

export function matchesChartSnapshot(data, year, walletId) {
  if (!data || String(data.year) !== String(year)) return false
  const snapshotWalletId = data.walletId == null ? undefined : Number(data.walletId)
  return snapshotWalletId === walletId
}

export async function loadChartSnapshot({ kind, year, walletId, initialData, fetchImpl = fetch }) {
  if (matchesChartSnapshot(initialData, year, walletId)) return initialData
  const params = new URLSearchParams({ year })
  if (walletId !== undefined) params.set('wallet_id', String(walletId))
  const response = await fetchImpl(`${ENDPOINTS[kind]}?${params}`)
  if (!response.ok) throw new Error('Fotografia non disponibile')
  return response.json()
}
