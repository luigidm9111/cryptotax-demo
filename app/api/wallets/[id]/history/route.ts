import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
registerDerivedBuilder('wallet-history', (req, userId) => calculate(req.nextUrl.searchParams.get('id')!, userId))

initDb()

/**
 * GET /api/wallets/[id]/history
 * Returns daily wallet value over time (using current prices applied to historical quantities).
 * Used for the portfolio value chart on the wallet detail page.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUserOr401(_req)
  if (user instanceof NextResponse) return user
  const { id } = await params
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('wallet-history', user.id, new URLSearchParams({ id }))
}
async function calculate(id: string, userId: number) {
  const scoped = tenantReadClient(client, userId)
  const wid = parseInt(id)
  const group=await ownedLogicalMembers(client,userId,wid)
  if(!group) return NextResponse.json({error:'Wallet non trovato'},{status:404})
  if (!(await scoped.execute({ sql: 'SELECT id FROM wallets WHERE id=?', args: [wid] })).rows.length) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const rows = (await scoped.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, movements AS (
      SELECT DATE(date) as day, received_currency AS currency, SUM(received_amount) AS qty
      FROM deduplicated_wallet_transactions WHERE wallet_id IN (${group.ids.join(',')}) AND received_currency IS NOT NULL AND received_amount>0
        AND COALESCE(label,'') NOT IN ('loan')
        AND received_currency NOT IN (SELECT symbol FROM spam_assets)
      GROUP BY DATE(date), received_currency
      UNION ALL
      SELECT DATE(date), sent_currency, -SUM(sent_amount)
      FROM deduplicated_wallet_transactions WHERE wallet_id IN (${group.ids.join(',')}) AND sent_currency IS NOT NULL AND sent_amount>0
        AND COALESCE(label,'') NOT IN ('loan_repayment','loan_fee')
        AND sent_currency NOT IN (SELECT symbol FROM spam_assets)
      GROUP BY DATE(date), sent_currency
    ),
    per_day AS (
      SELECT day, currency, SUM(qty) AS daily_net FROM movements GROUP BY day, currency
    ),
    running AS (
      SELECT day, currency,
        SUM(daily_net) OVER (PARTITION BY currency ORDER BY day ROWS UNBOUNDED PRECEDING) AS running_qty
      FROM per_day
    ),
    last_price AS (
      SELECT received_currency AS currency,
        received_value_eur / received_amount AS price,
        ROW_NUMBER() OVER (PARTITION BY received_currency ORDER BY date DESC) AS rn
      FROM transactions WHERE received_amount > 0 AND received_value_eur > 0
    )
    SELECT r.day,
      ROUND(SUM(r.running_qty * CASE
        WHEN r.currency IN ('EUR','EURE','EURX','EURC','AEUR','USDX','USDS','XDAI','DAI','CEUR','CEURC') THEN 1.0
        ELSE COALESCE(lp.price, CASE WHEN r.currency IN ('USD','USDC','USDT','USDC.E','USDCE','P1USD','USDT0') THEN 0.92 ELSE 0 END)
      END), 2) AS value_eur
    FROM running r
    LEFT JOIN (SELECT currency, price FROM last_price WHERE rn=1) lp ON lp.currency = r.currency
    WHERE r.running_qty > 0.000001
    GROUP BY r.day ORDER BY r.day`,
    args: [],
  })).rows

  return NextResponse.json(rows.map(r => ({
    date: String(r[0]),
    valueEur: Number(r[1] ?? 0),
  })))
}
