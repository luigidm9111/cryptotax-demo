import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { TENANT_SCOPED_TRANSACTIONS_CTE } from '@/lib/tenant-scoped-transactions'

import { loadPersistedRewards } from '@/lib/persisted-rewards.mjs'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { logicalTimeline } from '@/lib/logical-timeline'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'
registerDerivedBuilder('chart-rewards', async (req, userId) => logicalTimeline(await calculate(req, { id: userId }), userId))

initDb()

/**
 * GET /api/charts/rewards-timeline?year=2026&wallet_id=3
 * Rewards unificati: reward | airdrop | lending_interest | interest | earn.
 * NON include from_pool/to_pool: sono movimenti cost-neutral tra pool/vault interno
 * e wallet visibile (capitale che entra/esce, non reddito) — stesso trattamento del
 * motore cost-basis (lib/cost-basis.ts TRANSFER_LABELS).
 * Solo mesi fino a oggi + breakdown per wallet.
 *
 * La serie mensile è composta da:
 *  - rewards da ledger con label reddituale (Nexo, etc.);
 *  - Ether.fi liquid (burn WEEUR → EURC verificati): ha date on-chain reali, quindi
 *    viene distribuito sulla timeline per mese. Rebind Earn è un rendimento lifetime
 *    senza attribuzione mensile → resta come fonte verificata sum-only, mai plottato
 *    su mesi inventati.
 *
 * TENANT_SCOPED_TRANSACTIONS_CTE applies effective_user_id = user.id to every
 * read, including the aggregate, wallet breakdown, and wallet-specific paths.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('chart-rewards', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const year = req.nextUrl.searchParams.get('year') ?? new Date().getFullYear().toString()
  const walletId = req.nextUrl.searchParams.get('wallet_id')
  const members=walletId?await ownedLogicalMembers(client,user.id,Number(walletId)):null
  if(walletId&&!members) return NextResponse.json({error:'Wallet non trovato'},{status:404})
  const memberFilter=members?`IN (${members.ids.join(',')}) AND ? IS NOT NULL`:'= ?'
  const now = new Date()
  const currentYear = now.getFullYear().toString()
  const currentMonth = year === currentYear ? now.getMonth() + 1 : (Number(year) < Number(currentYear) ? 12 : 1)
  const requestedWalletId = walletId ? Number(walletId) : 0
  if (walletId && (!Number.isSafeInteger(requestedWalletId) || requestedWalletId < 1)) {
    return NextResponse.json({ error: 'wallet_id non valido' }, { status: 400 })
  }
  const labels = `'reward','airdrop','lending_interest','interest','earn'`
  const scopedCte = `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, ${TENANT_SCOPED_TRANSACTIONS_CTE}`
  const scopedArgs = [user.id, user.id]

  const etherfiByWallet = new Map<number, Map<number, number>>()

  const selectedWalletId = walletId ? requestedWalletId : null
  const persistedRewards = await loadPersistedRewards(client, { userId: user.id, year: Number(year), now })
  const earnSources = persistedRewards.sources.filter(source => source.kind !== 'settled'
    && (!selectedWalletId || members!.ids.includes(source.walletId)))
  const earnPoints = earnSources.flatMap(source => source.kind === 'verified_lifetime'
    ? [{ walletId: source.walletId, name: source.name, month: currentMonth, amount: source.amount }]
    : [{ walletId: source.walletId, name: source.name, month: Number(source.month), amount: source.amount }])
  const unifiedEarnTotal = earnPoints.reduce((sum, point) => sum + point.amount, 0)

  const verifiedSources = async () => {
    const sources: { name: string; total: number; note: string }[] = []

    for (const source of earnSources.filter(source => source.kind === 'verified_lifetime')) {
      sources.push({ name: source.name, total: source.amount,
        note: 'totale lifetime verificato; punto cumulativo, attribuzione mensile sconosciuta' })
    }

    let etherfiTotal = 0
    for (const [wid, sub] of etherfiByWallet) {
      if (selectedWalletId && !members!.ids.includes(wid)) continue
      for (const v of sub.values()) etherfiTotal += v
    }
    if (etherfiTotal > 0) {
      sources.push({
        name: 'Ether.fi liquid',
        total: Math.round(etherfiTotal * 100) / 100,
        note: 'verificato da burn WEEUR → EURC',
      })
    }
    for (const source of earnSources.filter(source => source.kind === 'observed')) {
      sources.push({ name: source.name, total: source.amount,
        note: `foto osservata al ${source.fetchedAt}${source.stale ? ' · non aggiornata' : ''}; non attribuzione mensile del rendimento` })
    }
    return sources
  }

  // Wallet-specific drill-down: single wallet, no per-wallet breakdown.
  if (walletId) {
    const res = await client.execute({
      sql: `${scopedCte}, months(m) AS (
        VALUES ('01'),('02'),('03'),('04'),('05'),('06'),
               ('07'),('08'),('09'),('10'),('11'),('12')
      )
      SELECT m.m AS month,
             COALESCE(SUM(t.received_value_eur), 0) AS total_eur,
             COALESCE(SUM(t.received_amount), 0) AS total_qty,
             COUNT(t.id) AS tx_count
      FROM months m
      LEFT JOIN tenant_scoped_transactions t ON
        CAST(m.m AS INTEGER) = CAST(strftime('%m', t.date) AS INTEGER)
        AND strftime('%Y', t.date) = ?
        AND t.label IN (${labels})
        AND t.received_value_eur > 0
        AND t.wallet_id ${memberFilter}
      WHERE CAST(m.m AS INTEGER) <= ?
      GROUP BY m.m
      ORDER BY m.m`,
      args: [...scopedArgs, year, requestedWalletId, currentMonth],
    })

    const data = res.rows.map(r => ({
      month: Number(r[0]),
      totalEur: Math.round((Number(r[1]) || 0) * 100) / 100,
      totalQty: Math.round((Number(r[2]) || 0) * 100) / 100,
      txCount: Number(r[3]) || 0,
    }))

    // Merge Ether.fi liquid realized (real dates) into this wallet's timeline.
    const efMonth=new Map<number,number>()
    for(const memberId of members!.ids) for(const [month,value] of etherfiByWallet.get(memberId)??[]) efMonth.set(month,(efMonth.get(month)??0)+value)
    let efTotal = 0
    for (const [m, v] of efMonth) {
      if (m >= 1 && m <= currentMonth) {
        data[m - 1].totalEur = Math.round((data[m - 1].totalEur + v) * 100) / 100
        efTotal += v
      }
    }

    for (const point of earnPoints) {
      if (point.month >= 1 && point.month <= currentMonth) data[point.month - 1].totalEur += point.amount
    }

    const aggRes = await client.execute({
      sql: `${scopedCte}
            SELECT COALESCE(SUM(t.received_value_eur), 0), COUNT(*)
            FROM tenant_scoped_transactions t
            WHERE t.label IN (${labels}) AND strftime('%Y', t.date) = ?
              AND t.received_value_eur > 0 AND t.wallet_id ${memberFilter}`,
      args: [...scopedArgs, year, requestedWalletId],
    })

    return NextResponse.json({
      year, walletId: requestedWalletId, currentMonth,
      monthly: data,
      total: Math.round(((Number(aggRes.rows[0]?.[0]) || 0) + efTotal + unifiedEarnTotal) * 100) / 100,
      txCount: Number(aggRes.rows[0]?.[1]) || 0,
      verifiedSources: await verifiedSources(),
    }, { headers: { 'Cache-Control': 'private, no-cache' } })
  }

  // Aggregate over all wallets (sum all wallets view).
  const res = await client.execute({
    sql: `${scopedCte}, months(m) AS (
      VALUES ('01'),('02'),('03'),('04'),('05'),('06'),
             ('07'),('08'),('09'),('10'),('11'),('12')
    )
    SELECT m.m AS month,
           COALESCE(SUM(t.received_value_eur), 0) AS total_eur,
           COALESCE(SUM(t.received_amount), 0) AS total_qty,
           COUNT(t.id) AS tx_count
    FROM months m
    LEFT JOIN tenant_scoped_transactions t ON
      CAST(m.m AS INTEGER) = CAST(strftime('%m', t.date) AS INTEGER)
      AND strftime('%Y', t.date) = ?
      AND t.label IN (${labels})
      AND t.received_value_eur > 0
    WHERE CAST(m.m AS INTEGER) <= ?
    GROUP BY m.m
    ORDER BY m.m`,
    args: [...scopedArgs, year, currentMonth],
  })

  const monthly = res.rows.map(r => ({
    month: Number(r[0]),
    totalEur: Math.round((Number(r[1]) || 0) * 100) / 100,
    totalQty: Math.round((Number(r[2]) || 0) * 100) / 100,
    txCount: Number(r[3]) || 0,
  }))

  // Merge Ether.fi liquid realized into the "all wallets" timeline.
  for (const sub of etherfiByWallet.values()) {
    for (const [m, v] of sub) {
      if (m >= 1 && m <= currentMonth) {
        monthly[m - 1].totalEur = Math.round((monthly[m - 1].totalEur + v) * 100) / 100
      }
    }
  }
  for (const point of earnPoints) {
    if (point.month >= 1 && point.month <= currentMonth) monthly[point.month - 1].totalEur += point.amount
  }

  // Ledger reward breakdown per wallet.
  const walletRes = await client.execute({
    sql: `${scopedCte}
          SELECT t.wallet_id, w.name,
                 CAST(strftime('%m', t.date) AS INTEGER) AS month,
                 COALESCE(SUM(t.received_value_eur), 0) AS eur
          FROM tenant_scoped_transactions t
          JOIN wallets w ON w.id = t.wallet_id
          WHERE t.label IN (${labels})
            AND t.received_value_eur > 0
            AND strftime('%Y', t.date) = ?
          GROUP BY t.wallet_id, w.name, month
          HAVING eur > 0
          ORDER BY w.name, month`,
    args: [...scopedArgs, year],
  })

  const walletMap = new Map<number, { name: string; months: Record<number, number> }>()
  for (const r of walletRes.rows) {
    const wid = Number(r[0])
    const name = String(r[1])
    const month = Number(r[2])
    const eur = Math.round((Number(r[3]) || 0) * 100) / 100
    if (!walletMap.has(wid)) walletMap.set(wid, { name, months: {} })
    walletMap.get(wid)!.months[month] = eur
  }

  // Add Ether.fi liquid as its own per-wallet line (real dates → monthly).
  if (etherfiByWallet.size > 0) {
    const idList = [...etherfiByWallet.keys()]
    const ph = idList.map(() => '?').join(',')
    const nameRes = await client.execute({
      sql: `SELECT id, name FROM wallets WHERE id IN (${ph})`,
      args: idList,
    })
    const names = new Map<number, string>()
    for (const r of nameRes.rows) names.set(Number(r[0]), String(r[1]))
    for (const [wid, sub] of etherfiByWallet) {
      const name = names.get(wid) ?? 'Ether.fi'
      if (!walletMap.has(wid)) walletMap.set(wid, { name, months: {} })
      for (const [m, v] of sub) {
        if (m >= 1 && m <= currentMonth) {
          walletMap.get(wid)!.months[m] = Math.round(((walletMap.get(wid)!.months[m] ?? 0) + v) * 100) / 100
        }
      }
    }
  }

  for (const point of earnPoints) {
    if (!walletMap.has(point.walletId)) walletMap.set(point.walletId, { name: point.name, months: {} })
    const months = walletMap.get(point.walletId)!.months
    if (point.month >= 1 && point.month <= currentMonth) months[point.month] = (months[point.month] ?? 0) + point.amount
  }

  const perWallet = [...walletMap.entries()].map(([wid, { name, months }]) => ({
    walletId: wid,
    name,
    monthly: Array.from({ length: currentMonth }, (_, i) => ({
      month: i + 1,
      eur: months[i + 1] ?? 0,
    })),
    total: Math.round(Object.values(months).reduce((s, v) => s + v, 0) * 100) / 100,
  })).filter(w => w.total > 0).sort((a, b) => b.total - a.total)

  const aggRes = await client.execute({
    sql: `${scopedCte}
          SELECT COALESCE(SUM(t.received_value_eur), 0), COUNT(*)
          FROM tenant_scoped_transactions t
          WHERE t.label IN (${labels}) AND strftime('%Y', t.date) = ?
            AND t.received_value_eur > 0`,
    args: [...scopedArgs, year],
  })

  let etherfiAllTotal = 0
  for (const sub of etherfiByWallet.values()) for (const v of sub.values()) etherfiAllTotal += v

  return NextResponse.json({
    year, currentMonth, monthly, perWallet,
    total: Math.round(((Number(aggRes.rows[0]?.[0]) || 0) + etherfiAllTotal + unifiedEarnTotal) * 100) / 100,
    txCount: Number(aggRes.rows[0]?.[1]) || 0,
    verifiedSources: await verifiedSources(),
  }, { headers: { 'Cache-Control': 'private, no-cache' } })
}
