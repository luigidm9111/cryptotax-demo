import { NextRequest, NextResponse } from 'next/server'
import { initDb, client as baseClient } from '@/lib/db'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { walletChainIdentity } from '@/lib/wallet-chain-identity.mjs'
import { requireUserOr401 } from '@/lib/api-auth'
import { getLivePrices } from '@/lib/live-prices'
import { classifyBalanceSource, resolveWalletBaseValue } from '@/lib/wallet-balance-policy.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { CURRENT_BALANCE_TRANSACTIONS_CTE } from '@/lib/current-balance-transactions'
import { loadPersistedRewards } from '@/lib/persisted-rewards.mjs'

initDb()

export async function buildWalletResponse(userId: number, searchParams: URLSearchParams) {
  const guard = { id: userId }
  const client = tenantReadClient(baseClient, userId)
  const showArchived = searchParams.get('archived') === '1'
  const showAll = searchParams.get('all') === '1'
  const archivedFilter = showAll ? '' : showArchived ? 'AND w.archived = 1' : 'AND (w.archived IS NULL OR w.archived = 0)'

  // 1) Compute net balances per wallet per currency from transactions.
  // Nexo has an explicit in-app reconciliation checkpoint: only subsequent
  // imported movements describe the current inventory. Internal Nexo account
  // moves are neutral for the aggregate custodial balance.
  const netRows = (await client.execute(`WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE},
    ${CURRENT_BALANCE_TRANSACTIONS_CTE}
    SELECT wallet_id, currency, SUM(qty) AS net_qty FROM (
      SELECT wallet_id, received_currency AS currency, SUM(received_amount) AS qty
      FROM current_balance_transactions
      WHERE wallet_id IS NOT NULL AND received_currency IS NOT NULL AND received_amount > 0
        AND received_currency NOT IN (SELECT symbol FROM spam_assets)
      GROUP BY wallet_id, received_currency
      UNION ALL
      SELECT wallet_id, sent_currency, -SUM(sent_amount)
      FROM current_balance_transactions
      WHERE wallet_id IS NOT NULL AND sent_currency IS NOT NULL AND sent_amount > 0
        AND sent_currency NOT IN (SELECT symbol FROM spam_assets)
      GROUP BY wallet_id, sent_currency
    ) GROUP BY wallet_id, currency
    HAVING SUM(qty) > 0.000001
      AND currency NOT IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON')
  `)).rows

  const nexoCheckpointIds = new Set((await client.execute(`WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
    SELECT DISTINCT wallet_id FROM deduplicated_wallet_transactions
    WHERE source = 'manual_reconciliation' AND wallet_id IS NOT NULL
  `)).rows.map(row => Number(row[0])))
  const officialCsvWalletIds = new Set((await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE},
          ${CURRENT_BALANCE_TRANSACTIONS_CTE}
          SELECT DISTINCT t.wallet_id
          FROM current_balance_transactions t
          JOIN wallets w ON w.id = t.wallet_id
          WHERE w.user_id = ?
            AND lower(w.chain) IN ('nexo', 'nexo_pro')
            AND lower(w.type) = 'exchange'
            AND t.source IN ('csv_nexo', 'csv_nexo_pro')`,
    args: [guard.id],
  })).rows.map(row => Number(row[0])))

  // 2) Collect all unique currencies and fetch LIVE prices
  const allCurrencies = [...new Set(netRows.map(r => String(r[1])))]
  const livePrices = await getLivePrices(allCurrencies)

  // 3) Compute wallet values with live prices
  const walletValues = new Map<number, number>()
  for (const r of netRows) {
    const wid = Number(r[0])
    const currency = String(r[1])
    const qty = Number(r[2])
    const price = livePrices[currency] ?? 0
    walletValues.set(wid, (walletValues.get(wid) ?? 0) + qty * price)
  }

  // 4) Fetch wallet metadata + loans + tx counts + snapshots
  const walletsRes = await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
    SELECT w.id, w.name, w.address, w.chain, w.type,
           w.balance_eur_override, w.archived, w.last_synced_at,
           w.created_at,
           t.cnt, t.last_tx,
           sn.value_eur AS snap_value, sn.fetched_at AS snap_fetched,
           ln.loans_eur,
           EXISTS(SELECT 1 FROM wallet_balance_snapshots unpriced
                  WHERE unpriced.wallet_id = w.id
                    AND unpriced.currency = '__UNPRICED__'
                    AND unpriced.fetched_at = sn.fetched_at
                    AND unpriced.amount > 0) AS valuation_incomplete,
                  w.earn_enabled
    FROM wallets w
    LEFT JOIN (SELECT wallet_id, COUNT(*) AS cnt, MAX(date) AS last_tx FROM deduplicated_wallet_transactions GROUP BY wallet_id) t
      ON t.wallet_id = w.id
    LEFT JOIN wallet_balance_snapshots sn
      ON sn.id = (
        SELECT latest.id FROM wallet_balance_snapshots latest
        WHERE latest.wallet_id = w.id
          AND latest.currency = '__TOTAL__'
          AND datetime(latest.fetched_at) >= datetime('now', '-24 hours')
        ORDER BY datetime(latest.fetched_at) DESC, latest.id DESC
        LIMIT 1
      )
    LEFT JOIN (
      SELECT wallet_id, ROUND(SUM(amt), 2) AS loans_eur FROM (
        SELECT wallet_id, SUM(COALESCE(received_value_eur, 0)) AS amt
        FROM deduplicated_wallet_transactions WHERE label = 'loan' AND wallet_id IS NOT NULL AND received_amount > 0 GROUP BY wallet_id
        UNION ALL
        SELECT wallet_id, -SUM(COALESCE(sent_value_eur, 0)) AS amt
        FROM deduplicated_wallet_transactions WHERE label = 'loan_repayment' AND wallet_id IS NOT NULL AND sent_amount > 0 GROUP BY wallet_id
      ) GROUP BY wallet_id
    ) ln ON ln.wallet_id = w.id
    WHERE 1=1 ${archivedFilter} AND w.user_id = ?
  `,
    args: [guard.id],
  })

  const monitoredEarnRows = await client.execute({
    sql: `SELECT s.wallet_id, s.earned_eur
          FROM earn_balance_snapshots s
          JOIN wallets w ON w.id=s.wallet_id
          WHERE w.user_id=? AND s.id=(
            SELECT latest.id FROM earn_balance_snapshots latest
            WHERE latest.wallet_id=s.wallet_id ORDER BY datetime(latest.fetched_at) DESC, latest.id DESC LIMIT 1
          )`,
    args: [guard.id],
  })
  const monitoredEarnValues = new Map(monitoredEarnRows.rows.map(r => [Number(r[0]), Number(r[1])]))
  const persisted = await loadPersistedRewards(client, { userId, year: new Date().getFullYear() })
  const annualEarnValues = new Map<number, number>()
  for (const source of persisted.sources) {
    if (source.kind !== 'settled') annualEarnValues.set(source.walletId, (annualEarnValues.get(source.walletId) ?? 0) + source.amount)
  }


  const canonicalWalletIdByIdentity = new Map<string, number>()
  for (const r of walletsRes.rows) {
    if (String(r[4]).toLowerCase() !== 'onchain' || !r[2] || Boolean(r[6])) continue
    const identity = `${String(r[3]).toLowerCase()}\0${walletChainIdentity(r[3],r[2]).address}`
    canonicalWalletIdByIdentity.set(identity, Math.min(canonicalWalletIdByIdentity.get(identity) ?? Number(r[0]), Number(r[0])))
  }

  const consolidatedWalletValues = new Map<number, number>()
  const consolidatedTxCounts = new Map<number, number>()
  const consolidatedLastTx = new Map<number, string>()
  const consolidatedOverrides = new Map<number, number>()
  const overrideRows = (await client.execute({
    sql: `SELECT id, address, chain, type, balance_eur_override
          FROM wallets WHERE balance_eur_override IS NOT NULL AND user_id = ? ORDER BY id DESC`,
    args: [guard.id],
  })).rows
  for (const overrideRow of overrideRows) {
    const overrideId = Number(overrideRow[0])
    const identity = `${String(overrideRow[2]).toLowerCase()}\0${walletChainIdentity(overrideRow[2],overrideRow[1]).address}`
    const targetId = String(overrideRow[3]).toLowerCase() === 'onchain' && overrideRow[1]
      ? canonicalWalletIdByIdentity.get(identity) ?? overrideId
      : overrideId
    if (!consolidatedOverrides.has(targetId) || overrideId === targetId) {
      consolidatedOverrides.set(targetId, Number(overrideRow[4]))
    }
  }
  for (const r of walletsRes.rows) {
    const wid = Number(r[0])
    const identity = `${String(r[3]).toLowerCase()}\0${walletChainIdentity(r[3],r[2]).address}`
    const targetId = String(r[4]).toLowerCase() === 'onchain' && r[2]
      ? canonicalWalletIdByIdentity.get(identity) ?? wid
      : wid
    consolidatedWalletValues.set(targetId, (consolidatedWalletValues.get(targetId) ?? 0) + (walletValues.get(wid) ?? 0))
    consolidatedTxCounts.set(targetId, (consolidatedTxCounts.get(targetId) ?? 0) + Number(r[9] ?? 0))

    const lastTx = r[10] ? String(r[10]) : ''
    if (lastTx > (consolidatedLastTx.get(targetId) ?? '')) consolidatedLastTx.set(targetId, lastTx)
  }

  const verifiedEarnValues = new Map<number, number | null>()
  const yearlyRewardsRows = await client.execute({
    sql: `SELECT t.wallet_id, t.label, COALESCE(t.received_currency, ''), COALESCE(t.received_value_eur, t.net_value, 0),
                 COALESCE(t.received_amount, 0)
          FROM transactions t
          WHERE t.user_id = ? AND t.date >= ? AND t.label IN ('cashback', 'reward', 'lending_interest', 'interest', 'earn')`,
    args: [guard.id, `${new Date().getFullYear()}-01-01`],
  })
  const yearlyRewards = new Map<number, { cashbackYtdEur: number; rewardsYtdEur: number }>()
  for (const r of yearlyRewardsRows.rows) {
    const wid = Number(r[0])
    const label = String(r[1] ?? '')
    const valueEur = Number(r[3] ?? 0)
    const totals = yearlyRewards.get(wid) ?? { cashbackYtdEur: 0, rewardsYtdEur: 0 }
    if (label === 'cashback') totals.cashbackYtdEur += valueEur
    else totals.rewardsYtdEur += valueEur
    yearlyRewards.set(wid, totals)
  }
  const result = walletsRes.rows.map(r => {
    const wid = Number(r[0])
    const identity = `${String(r[3]).toLowerCase()}\0${walletChainIdentity(r[3],r[2]).address}`
    const duplicateWallet = String(r[4]).toLowerCase() === 'onchain'
      && Boolean(r[2])
      && canonicalWalletIdByIdentity.get(identity) !== wid
    const transactionDerived = ['nexo', 'nexo_pro'].includes(String(r[3]).toLowerCase())
      && String(r[4]).toLowerCase() === 'exchange'
    const override = duplicateWallet || transactionDerived ? null : consolidatedOverrides.get(wid) ?? null
    const snapVal = transactionDerived ? null : r[11] != null ? Number(r[11]) : null
    const txVal = Math.round((consolidatedWalletValues.get(wid) ?? 0) * 100) / 100
    const resolvedBase = resolveWalletBaseValue({
      chain: String(r[3]),
      type: String(r[4]),
      snapshotValue: snapVal,
      transactionValue: txVal,
      transactionAvailable: transactionDerived
        ? nexoCheckpointIds.has(wid)
        : (consolidatedTxCounts.get(wid) ?? 0) > 0,
    })
    const valueEur = duplicateWallet ? 0 : override ?? (resolvedBase.unavailable
      ? 0
      : resolvedBase.valueEur)
    const rewards = yearlyRewards.get(wid) ?? { cashbackYtdEur: 0, rewardsYtdEur: 0 }
    // Ether.fi liquid is the same wallet's yield: expose it in the standard
    // rewards field so cards never hide it behind a second representation.
    const liquidRewardsEur = 0
    const rewardsYtdEur = rewards.rewardsYtdEur
    const balanceSource = duplicateWallet ? 'unavailable' : override != null ? 'override' : classifyBalanceSource({
      baseSource: resolvedBase.source,
      chain: String(r[3]),
      type: String(r[4]),
      hasOfficialCsv: officialCsvWalletIds.has(wid),
    })
    return {
      id: wid, name: r[1], address: r[2], chain: r[3], type: r[4],
      // last_synced_at reale (r[7]); r[12] è solo lo snapshot fetched_at (feature separata)
      lastSyncedAt: r[7] ? String(r[7]) : null,
      lastTxDate: consolidatedLastTx.get(wid) || (r[10] ? String(r[10]) : null),
      createdAt: String(r[8]),
      txCount: duplicateWallet ? 0 : consolidatedTxCounts.get(wid) ?? Number(r[9] ?? 0),
      valueEur,
      balanceUnavailable: duplicateWallet || (override == null && resolvedBase.unavailable),
      balanceSource,
      balanceIssue: duplicateWallet ? 'duplicate_wallet_address' : override != null ? null : resolvedBase.issue,
      valuationIncomplete: override == null && !resolvedBase.unavailable && Boolean(r[14]),
      earnEnabled: Boolean(r[15]),
      cashbackYtdEur: rewards.cashbackYtdEur,
      rewardsYtdEur,
      verifiedLiquidRewardsYtdEur: liquidRewardsEur,
      verifiedEarnKind: null,
      verifiedEarnYear: null,
      earnEur: annualEarnValues.get(wid) ?? 0,
      earnAccrualUnknown: persisted.unknownAccrual.some(source => source.walletId === wid),
      hasSnapshot: r[12] != null,
      balanceOverride: override,
      loansEur: Number(r[13] ?? 0),
      archived: Boolean(r[6]),
    }
  })

  result.sort((a, b) => (b.valueEur ?? 0) - (a.valueEur ?? 0))
  return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-cache' } })
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const body = await req.json()
  const result = await baseClient.execute({
    sql: `INSERT INTO wallets (name, address, chain, type, sync_from_date, user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    args: [body.name, body.address ?? null, body.chain ?? 'ethereum', body.type ?? 'onchain', body.syncFromDate ?? null, guard.id],
  })
  return NextResponse.json(result.rows[0], { status: 201 })
}

export async function PATCH(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const body = await req.json()
  const { id, address, name, chain, balanceOverride, archived, earnEnabled } = body
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  const sets: string[] = []
  const args: (string | number | null)[] = []
  if (address !== undefined) { sets.push('address = ?'); args.push(address ?? null) }
  if (name !== undefined)    { sets.push('name = ?');    args.push(name) }
  if (chain !== undefined)   { sets.push('chain = ?');   args.push(chain) }
  if (balanceOverride !== undefined) { sets.push('balance_eur_override = ?'); args.push(balanceOverride ?? null) }
  if (archived !== undefined) { sets.push('archived = ?'); args.push(archived ? 1 : 0) }
  if (earnEnabled !== undefined) { sets.push('earn_enabled = ?'); args.push(earnEnabled ? 1 : 0) }
  if (!sets.length) return NextResponse.json({ error: 'nothing to update' }, { status: 400 })

  args.push(Number(id), guard.id)
  await baseClient.execute({ sql: `UPDATE wallets SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args })
  return NextResponse.json({ ok: true })
}
