// Read-side only: reuse persisted earn snapshots, never fan out to RPC on mount.
export async function loadPersistedRewards(client, { userId, year, now = new Date() }) {
  const startDate = `${year}-01-01`
  const endDate = `${Number(year) + 1}-01-01`
  const wallets = await client.execute({
    sql: `SELECT w.id, w.name, w.chain, w.address,
      s.earned_eur, s.fetched_at,
      (SELECT b.earned_eur FROM earn_balance_snapshots b WHERE b.wallet_id=w.id
        AND datetime(b.fetched_at)<datetime(?) ORDER BY datetime(b.fetched_at) DESC,b.id DESC LIMIT 1) AS baseline
      FROM wallets w LEFT JOIN earn_balance_snapshots s ON s.id=(
        SELECT latest.id FROM earn_balance_snapshots latest WHERE latest.wallet_id=w.id
          AND datetime(latest.fetched_at)<datetime(?) AND datetime(latest.fetched_at)<=datetime(?)
        ORDER BY datetime(latest.fetched_at) DESC,latest.id DESC LIMIT 1)
      WHERE w.user_id=? AND (w.archived IS NULL OR w.archived=0)
        AND NOT EXISTS(SELECT 1 FROM wallets canonical WHERE canonical.user_id=w.user_id
          AND lower(canonical.chain)=lower(w.chain) AND lower(canonical.address)=lower(w.address)
          AND canonical.id<w.id AND (canonical.archived IS NULL OR canonical.archived=0))`,
    args: [startDate, endDate, now.toISOString(), userId],
  })
  const sources = []
  const unknownAccrual = []
  for (const row of wallets.rows) {
    const walletId = Number(row[0])
    if (row[4] == null || !row[5] || String(row[5]).slice(0, 4) !== String(year)) continue
    if (row[6] == null) unknownAccrual.push({ walletId, reason: 'No pre-year baseline; observed accrual only, annual coverage unknown' })
    const amount = Math.max(0, Number(row[4]) - Number(row[6] ?? 0))
    if (!Number.isFinite(amount)) continue
    const fetchedAt = String(row[5])
    const isoTime = fetchedAt.replace(' ', 'T')
    const timestamp = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(isoTime) ? isoTime : isoTime + 'Z')
    sources.push({
      walletId,
      name: String(row[1]),
      kind: 'observed',
      amount,
      month: Number(fetchedAt.slice(5, 7)),
      fetchedAt,
      stale: Number(year) === now.getUTCFullYear() && (!Number.isFinite(timestamp) || now.getTime() - timestamp > 7 * 3600_000),
    })
  }
  return {
    total: sources.reduce((sum, source) => sum + source.amount, 0),
    sources,
    unknownAccrual,
    provenance: 'persisted',
    asOf: now.toISOString(),
  }
}
