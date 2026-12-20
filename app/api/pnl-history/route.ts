import { NextRequest, NextResponse } from 'next/server'
import { initDb, client as baseClient } from '@/lib/db'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { parseFiscalYear } from '@/lib/tax-policy'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('pnl-history', (req, userId) => calculate(req, { id: userId }))

initDb()

export async function POST(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id, label } = await req.json()
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  await baseClient.execute({
    sql: 'UPDATE transactions SET label = ? WHERE id = ? AND user_id = ?',
    args: [label ?? null, Number(id), user.id],
  })
  return NextResponse.json({ ok: true })
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const year = req.nextUrl.searchParams.get('year') ?? '2025'
  if (year !== 'all' && parseFiscalYear(year) == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  return readDerivedResponse('pnl-history', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const client = tenantReadClient(baseClient, user.id)
  const { searchParams } = req.nextUrl
  const year = searchParams.get('year') ?? '2025'
  if (year !== 'all' && parseFiscalYear(year) == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  const granularity = searchParams.get('granularity') ?? 'month' // day | month | all

  // ── DRILL-DOWN: transactions for a specific date ──────────────────────────
  const drillDate = searchParams.get('date')
  if (drillDate) {
    const rows = await client.execute({
      sql: `SELECT t.id, t.date, t.type, t.label, t.description,
              t.sent_currency, t.sent_amount, t.sent_value_eur,
              t.received_currency, t.received_amount, t.received_value_eur,
              t.pnl_realized, t.net_value,
              t.wallet_source_name, t.wallet_dest_name,
              COALESCE(w.name, t.wallet_source_name) AS wallet_name
            FROM transactions t
            LEFT JOIN wallets w ON w.id = t.wallet_id
            WHERE date(t.date) = ?
            ORDER BY ABS(COALESCE(t.pnl_realized,0)) DESC, t.date ASC
            LIMIT 200`,
      args: [drillDate],
    })
    const txs = rows.rows.map(r => ({
      id: Number(r[0]), date: r[1], type: r[2], label: r[3], description: r[4],
      sentCurrency: r[5], sentAmount: r[6] ? Number(r[6]) : null, sentEur: r[7] ? Number(r[7]) : null,
      recvCurrency: r[8], recvAmount: r[9] ? Number(r[9]) : null, recvEur: r[10] ? Number(r[10]) : null,
      pnlRealized: r[11] ? Number(r[11]) : null, netValue: r[12] ? Number(r[12]) : null,
      walletSrc: r[13], walletDst: r[14], walletName: r[15],
    }))
    const totalPnl = txs.reduce((s, t) => s + (t.pnlRealized ?? 0), 0)
    return NextResponse.json({ date: drillDate, transactions: txs, totalPnl: Math.round(totalPnl * 100) / 100 })
  }

  // ── COST-BASIS MODE: daily EUR flow into/out of crypto ───────────────────
  const mode = searchParams.get('mode')
  if (mode === 'costbasis') {
    const FIAT = `('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON')`
    const wYear = year !== 'all' ? `AND date LIKE '${year}%'` : ''
    const cbRows = (await client.execute({
      sql: `SELECT
        date(date) as period,
        ROUND(SUM(CASE WHEN received_currency NOT IN ${FIAT}
          THEN COALESCE(received_value_eur, 0) ELSE 0 END), 2) as recv_eur,
        ROUND(SUM(CASE WHEN sent_currency NOT IN ${FIAT}
          AND COALESCE(label,'') NOT IN ('loan_repayment','loan_fee','fix_balance')
          THEN COALESCE(sent_value_eur, 0) ELSE 0 END), 2) as sent_eur,
        COUNT(CASE WHEN sent_currency NOT IN ${FIAT} AND sent_amount > 0 AND sent_value_eur IS NULL
          AND COALESCE(label,'') NOT IN ('loan_repayment','loan_fee','fix_balance','transfer')
          THEN 1 END) as null_sent,
        ROUND(SUM(CASE WHEN type IN ('exchange','sell')
          AND COALESCE(label,'') NOT IN ('cost','fix_balance','assimilation','loan_fee','loan_repayment')
          THEN COALESCE(pnl_realized, 0) ELSE 0 END), 2) as realized_pnl
      FROM transactions
      WHERE COALESCE(label,'') NOT IN ('loan','assimilation') ${wYear}
      GROUP BY period ORDER BY period ASC`,
      args: [],
    })).rows
    let cum = 0
    const data = cbRows.map(r => {
      const recv = Number(r[1] ?? 0)
      const sent = Number(r[2] ?? 0)
      const nullSent = Number(r[3] ?? 0)
      const pnl = Number(r[4] ?? 0)
      cum = Math.round((cum + recv - sent) * 100) / 100
      return {
        period: r[0] as string,
        recvEur: recv, sentEur: sent,
        netEur: Math.round((recv - sent) * 100) / 100,
        nullSent, pnl, cumCostBasis: cum,
      }
    })
    return NextResponse.json(data)
  }

  let periodExpr: string
  if (granularity === 'day') periodExpr = `date(date)`
  else if (granularity === 'all') periodExpr = `strftime('%Y', date)`
  else periodExpr = `strftime('%Y-%m', date)`

  const whereYear = year !== 'all' ? `WHERE date LIKE '${year}%'` : ''

  const rows = (await client.execute({
    sql: `SELECT
      ${periodExpr} AS period,
      ROUND(SUM(
        CASE WHEN type IN ('exchange','sell')
          AND COALESCE(label,'') NOT IN ('cost','fix_balance','assimilation','unrealized_minus','loan_fee')
          THEN COALESCE(pnl_realized, 0) ELSE 0 END
      ), 2) AS pnl_trading,
      ROUND(SUM(
        CASE WHEN label IN ('cashback','reward','lending_interest','airdrop','staking')
          THEN COALESCE(net_value, 0) ELSE 0 END
      ), 2) AS rewards
    FROM transactions
    ${whereYear}
    GROUP BY period
    ORDER BY period ASC`,
    args: [],
  })).rows

  // Running cumulative sums
  let cumTrading = 0
  let cumRewards = 0
  const data = rows.map(r => {
    const pnlTrading = Number(r[1] ?? 0)
    const rewards = Number(r[2] ?? 0)
    cumTrading = Math.round((cumTrading + pnlTrading) * 100) / 100
    cumRewards = Math.round((cumRewards + rewards) * 100) / 100
    return {
      period: r[0] as string,
      pnl: pnlTrading,          // periodo: pnl trading
      rewards,                   // periodo: rewards
      cumulative: cumTrading,    // cumulativo trading (compatibilità)
      cumRewards,                // cumulativo rewards
      cumTotal: Math.round((cumTrading + cumRewards) * 100) / 100,
    }
  })

  return NextResponse.json(data, {
    headers: { 'Cache-Control': 'private, no-cache' },
  })
}
