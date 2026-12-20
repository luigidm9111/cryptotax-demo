import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { TENANT_SCOPED_TRANSACTIONS_CTE } from '@/lib/tenant-scoped-transactions'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { logicalTimeline } from '@/lib/logical-timeline'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'
registerDerivedBuilder('chart-pnl', async (req, userId) => logicalTimeline(await calculate(req, { id: userId }), userId))

initDb()

/**
 * GET /api/charts/pnl-timeline?year=2026&wallet_id=3
 * PnL realizzato mensile + breakdown per wallet.
 * Stessa forma di risposta di cashback-timeline (riusata da CashRewardsChart).
 * Esclude label='swap' (crypto-to-crypto non tassabile) come computePnlSummary.
 *
 * TENANT_SCOPED_TRANSACTIONS_CTE applies effective_user_id = user.id to every
 * read, including the aggregate, wallet breakdown, and wallet-specific paths.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('chart-pnl', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const year = req.nextUrl.searchParams.get('year') ?? new Date().getFullYear().toString()
  const walletId = req.nextUrl.searchParams.get('wallet_id')
  const now = new Date()
  const currentYear = now.getFullYear().toString()
  const currentMonth = year === currentYear ? now.getMonth() + 1 : (Number(year) < Number(currentYear) ? 12 : 1)
  const members=walletId?await ownedLogicalMembers(client,user.id,Number(walletId)):null
  if(walletId&&!members) return NextResponse.json({error:'Wallet non trovato'},{status:404})
  const walletFilter = members ? `AND t.wallet_id IN (${members.ids.join(',')}) AND ? IS NOT NULL` : ''
  const scopedCte = `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, ${TENANT_SCOPED_TRANSACTIONS_CTE}`
  const scopedArgs = [user.id, user.id]
  const walletArgs = walletId ? [Number(walletId)] : []

  const res = await client.execute({
    sql: `${scopedCte}, months(m) AS (
      VALUES ('01'),('02'),('03'),('04'),('05'),('06'),
             ('07'),('08'),('09'),('10'),('11'),('12')
    )
    SELECT m.m AS month,
           COALESCE(SUM(t.pnl_realized), 0) AS total_eur,
           COUNT(t.id) AS tx_count
    FROM months m
    LEFT JOIN tenant_scoped_transactions t ON
      CAST(m.m AS INTEGER) = CAST(strftime('%m', t.date) AS INTEGER)
      AND strftime('%Y', t.date) = ?
      AND t.pnl_realized IS NOT NULL AND t.pnl_realized != 0
      AND COALESCE(t.label, '') != 'swap'
      ${walletFilter}
    WHERE CAST(m.m AS INTEGER) <= ?
    GROUP BY m.m
    ORDER BY m.m`,
    args: [...scopedArgs, year, ...walletArgs, currentMonth],
  })

  const monthly = res.rows.map(r => ({
    month: Number(r[0]),
    totalEur: Math.round((Number(r[1]) || 0) * 100) / 100,
    totalQty: 0,
    txCount: Number(r[2]) || 0,
  }))

  let perWallet: { walletId: number; name: string; monthly: { month: number; eur: number }[]; total: number }[] = []
  if (!walletId) {
    const walletRes = await client.execute({
      sql: `${scopedCte}
            SELECT t.wallet_id, w.name,
                   CAST(strftime('%m', t.date) AS INTEGER) AS month,
                   COALESCE(SUM(t.pnl_realized), 0) AS eur
            FROM tenant_scoped_transactions t
            JOIN wallets w ON w.id = t.wallet_id
            WHERE t.pnl_realized IS NOT NULL AND t.pnl_realized != 0
              AND COALESCE(t.label, '') != 'swap'
              AND strftime('%Y', t.date) = ?
            GROUP BY t.wallet_id, w.name, month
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

    perWallet = [...walletMap.entries()].map(([wid, { name, months }]) => ({
      walletId: wid,
      name,
      monthly: Array.from({ length: currentMonth }, (_, i) => ({
        month: i + 1,
        eur: months[i + 1] ?? 0,
      })),
      total: Math.round(Object.values(months).reduce((s, v) => s + v, 0) * 100) / 100,
    })).filter(w => w.total !== 0).sort((a, b) => Math.abs(b.total) - Math.abs(a.total))
  }

  const aggRes = await client.execute({
    sql: `${scopedCte}
          SELECT COALESCE(SUM(t.pnl_realized), 0), COUNT(*)
          FROM tenant_scoped_transactions t
          WHERE t.pnl_realized IS NOT NULL AND t.pnl_realized != 0
            AND COALESCE(t.label, '') != 'swap'
            AND strftime('%Y', t.date) = ? ${walletFilter}`,
    args: [...scopedArgs, year, ...walletArgs],
  })

  return NextResponse.json({
    year, currentMonth, monthly, perWallet,
    walletId: walletId ? Number(walletId) : undefined,
    total: Math.round((Number(aggRes.rows[0]?.[0]) || 0) * 100) / 100,
    txCount: Number(aggRes.rows[0]?.[1]) || 0,
  }, { headers: { 'Cache-Control': 'private, no-cache' } })
}
