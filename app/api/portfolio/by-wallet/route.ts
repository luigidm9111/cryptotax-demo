import { NextRequest, NextResponse } from 'next/server'
import { initDb, client as baseClient } from '@/lib/db'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { requireUserOr401 } from '@/lib/api-auth'
import { isCurrentPortfolioDate, portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { CURRENT_BALANCE_TRANSACTIONS_CTE } from '@/lib/current-balance-transactions'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { logicalWalletKey,logicalWalletName } from '@/lib/logical-wallets.mjs'
registerDerivedBuilder('portfolio-by-wallet', (req, userId) => calculate(req, { id: userId }))

initDb()

// GET /api/portfolio/by-wallet?currency=BTC&date=2026-05-17
// Returns per-wallet net quantity for a given currency at a given date
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  if (!req.nextUrl.searchParams.get('currency')) return NextResponse.json({ error: 'currency required' }, { status: 400 })
  return readDerivedResponse('portfolio-by-wallet', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const client = tenantReadClient(baseClient, user.id)
  const { searchParams } = req.nextUrl
  const currency = searchParams.get('currency')
  const date = searchParams.get('date') ?? portfolioTodayRome()
  const dateUb = date.length === 10 ? date + 'T23:59:59.999Z' : date
  const currentDate = isCurrentPortfolioDate(date)
  const balanceTransactionTable = currentDate ? 'current_balance_transactions' : 'deduplicated_wallet_transactions'
  const reliableWalletFilter = currentDate
    ? `WHERE (w.balance_eur_override IS NULL
           OR (lower(w.chain) IN ('nexo', 'nexo_pro') AND lower(w.type) = 'exchange'))
         AND (w.archived IS NULL OR w.archived = 0)
         AND NOT EXISTS (
           SELECT 1 FROM wallets override_wallet
           WHERE lower(w.type) = 'onchain' AND lower(override_wallet.type) = 'onchain'
             AND lower(override_wallet.chain) = lower(w.chain)
             AND lower(override_wallet.address) = lower(w.address)
             AND override_wallet.balance_eur_override IS NOT NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM wallets source_wallet
           WHERE (source_wallet.archived IS NULL OR source_wallet.archived = 0)
             AND (lower(source_wallet.type) != 'onchain' OR source_wallet.id = (
               SELECT MIN(canonical.id) FROM wallets canonical
               WHERE lower(canonical.type) = 'onchain'
                 AND (canonical.archived IS NULL OR canonical.archived = 0)
                 AND lower(canonical.chain) = lower(source_wallet.chain)
                 AND lower(canonical.address) = lower(source_wallet.address)
             ))
             AND (source_wallet.id = w.id OR (
               lower(source_wallet.type) = 'onchain' AND lower(w.type) = 'onchain'
               AND source_wallet.address IS NOT NULL
               AND lower(source_wallet.chain) = lower(w.chain)
               AND lower(source_wallet.address) = lower(w.address)
             ))
             AND lower(source_wallet.type) IN ('onchain', 'custodial_partial')
         )`
    : ''

  if (!currency) return NextResponse.json({ error: 'currency required' }, { status: 400 })

  let rows = (await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, ${CURRENT_BALANCE_TRANSACTIONS_CTE}
      SELECT w.id, w.name, ROUND(SUM(qty), 8) AS net_qty, w.chain, w.address, w.type
      FROM (
        SELECT wallet_id, SUM(received_amount) AS qty
        FROM ${balanceTransactionTable}
        WHERE received_currency = ? AND received_amount > 0 AND date <= ? AND wallet_id IS NOT NULL
        GROUP BY wallet_id
        UNION ALL
        SELECT wallet_id, -SUM(sent_amount)
        FROM ${balanceTransactionTable}
        WHERE sent_currency = ? AND sent_amount > 0 AND date <= ? AND wallet_id IS NOT NULL
        GROUP BY wallet_id
      ) x
      JOIN wallets w ON w.id = x.wallet_id
      ${reliableWalletFilter}
      GROUP BY w.id, w.name
      HAVING ABS(net_qty) > 0.000001
      ORDER BY net_qty DESC`,
    args: [currency, dateUb, currency, dateUb]
  })).rows

  if (currentDate) {
    const snapshotRows = (await client.execute({
      sql: `WITH latest AS (
              SELECT w.id AS wallet_id, w.name, w.chain, w.address, w.type,
                     (SELECT s.id FROM wallet_balance_snapshots s
                      WHERE s.wallet_id = w.id AND s.currency = '__TOTAL__'
                        AND datetime(s.fetched_at) >= datetime('now', '-24 hours')
                      ORDER BY datetime(s.fetched_at) DESC, s.id DESC LIMIT 1) AS marker_id
              FROM wallets w
              WHERE lower(w.type) = 'onchain'
                AND (w.archived IS NULL OR w.archived = 0)
                AND NOT EXISTS (
                  SELECT 1 FROM wallets override_wallet
                  WHERE lower(override_wallet.type) = 'onchain'
                    AND lower(override_wallet.chain) = lower(w.chain)
                    AND lower(override_wallet.address) = lower(w.address)
                    AND override_wallet.balance_eur_override IS NOT NULL
                )
                AND NOT EXISTS (
                  SELECT 1 FROM wallets canonical
                  WHERE lower(canonical.type) = 'onchain'
                    AND (canonical.archived IS NULL OR canonical.archived = 0)
                    AND lower(canonical.chain) = lower(w.chain)
                    AND lower(canonical.address) = lower(w.address)
                    AND canonical.id < w.id
                )
            )
            SELECT l.wallet_id, l.name, ROUND(s.amount, 8), l.chain, l.address, l.type
            FROM latest l
            JOIN wallet_balance_snapshots marker ON marker.id = l.marker_id AND marker.value_eur IS NOT NULL
            JOIN wallet_balance_snapshots s
              ON s.wallet_id = l.wallet_id AND s.fetched_at = marker.fetched_at
            WHERE s.currency NOT IN ('__TOTAL__', '__UNPRICED__')
              AND s.currency = ? AND ABS(s.amount) > 0.000001`,
      args: [currency],
    })).rows
    rows = [...rows, ...snapshotRows]
  }

  const consolidated = new Map<string, { walletId: number; walletName: string; qty: number }>()
  for (const row of rows) {
    const walletId = Number(row[0])
    const wallet={id:walletId,name:String(row[1]),chain:String(row[3]),address:row[4],type:row[5]}
    const key=logicalWalletKey(wallet,user.id)
    const current = consolidated.get(key)
    if (!current) {
      consolidated.set(key, { walletId, walletName: logicalWalletName(wallet), qty: Number(row[2]) })
    } else {
      current.qty += Number(row[2])
      if (walletId < current.walletId) {
        current.walletId = walletId
        current.walletName = logicalWalletName(wallet)
      }
    }
  }
  const breakdown = [...consolidated.values()].filter(row => Math.abs(row.qty) > 0.000001)

  return NextResponse.json({ currency, date, breakdown }, {
    headers: { 'Cache-Control': 'private, no-cache' },
  })
}
