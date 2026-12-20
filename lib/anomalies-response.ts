import { NextRequest, NextResponse } from 'next/server'
import { requireUserOr401 } from '@/lib/api-auth'
import { initDb, client as baseClient } from '@/lib/db'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'

initDb()

export async function buildAnomaliesResponse(userId: number) {
  const user = { id: userId }
  const client = tenantReadClient(baseClient, userId)
  // 1. Wallet balances: net qty per (wallet, currency) today, con dedupe canónico
  //    (unifica wallets por chain+address y colapsa duplicados).
  const balances = await client.execute({
    sql: `
      WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE},
      net_bal AS (
        SELECT wallet_id, received_currency AS currency, SUM(received_amount) AS qty
        FROM deduplicated_wallet_transactions
        WHERE wallet_id IS NOT NULL AND received_currency IS NOT NULL AND received_amount > 0
        GROUP BY wallet_id, received_currency
        UNION ALL
        SELECT wallet_id, sent_currency AS currency, -SUM(sent_amount) AS qty
        FROM deduplicated_wallet_transactions
        WHERE wallet_id IS NOT NULL AND sent_currency IS NOT NULL AND sent_amount > 0
        GROUP BY wallet_id, sent_currency
      ),
      last_price AS (
        SELECT received_currency AS currency,
          received_value_eur / received_amount AS price,
          ROW_NUMBER() OVER (PARTITION BY received_currency ORDER BY julianday(date) DESC,id DESC) AS rn
        FROM deduplicated_wallet_transactions WHERE received_amount > 0 AND received_value_eur > 0
      )
      SELECT w.id AS wallet_id, w.name, w.chain, w.type,
             b.currency, ROUND(SUM(b.qty), 8) AS net_qty,
             COALESCE(lp.price, 0) AS last_price,
             ROUND(SUM(b.qty) * COALESCE(lp.price, 0), 2) AS value_eur
      FROM wallets w
      JOIN (
        SELECT wallet_id, currency, SUM(qty) AS qty
        FROM net_bal GROUP BY wallet_id, currency HAVING SUM(qty) > 0.000001
      ) b ON b.wallet_id = w.id
      LEFT JOIN (SELECT currency, price FROM last_price WHERE rn = 1) lp ON lp.currency = b.currency
      WHERE w.user_id = ? AND (w.archived IS NULL OR w.archived = 0)
      GROUP BY w.id, w.name, w.chain, w.type, b.currency, lp.price
      ORDER BY w.id, value_eur DESC
    `,
    args: [user.id],
  })

  // Uscite verso destinazioni che rappresentano GASTI REALI senza contro-ingresso
  // (prelievo carta / pool / rimborso prestito / merchant). Sono spese NON anomalie:
  // le escludo dal flag "saldo negativo" e le riporto in poolSpend (spese) a parte.
  // Criteri generici su description, valgono per qualsiasi wallet (Nexo, Rebind, etc.):
  //   - indirizzi on-chain/to pool/burn
  //   - Nexo: card / loan / credit line / repayment / merchant card (CRV*, BANCA)
  //   - pagamenti ricorrenti verso servizi
  const spendPattern = `(
    LOWER(COALESCE(t.description,'')) LIKE '% to 0x%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%to pool%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%burn%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%loan%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%credit line%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%repayment%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%repay %'
    OR LOWER(COALESCE(t.description,'')) LIKE '%card%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%crv*%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%banca %'
    OR LOWER(COALESCE(t.description,'')) LIKE '%merchant%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%purchase%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%payment%'
    OR (LOWER(COALESCE(w.chain,'')) = 'nexo' AND LOWER(COALESCE(t.description,'')) LIKE '%withdrawal%')
    OR LOWER(COALESCE(t.description,'')) LIKE '%solo pnl storico%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%transfer from%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%transfer to%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%savings wallet%'
    OR LOWER(COALESCE(t.description,'')) LIKE '%0x0000000000000000000000000000000000000000%'
  )`

  // 2. Negative balance events. Escludo le spese reali: restano solo le uscite
  //    VERAMENTE sospette (senza contropartita né descrizione di spesa).
  const negativeBalances = await client.execute({
    sql: `
      WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE},
      balance_legs AS (
        SELECT id,wallet_id,date,received_currency AS currency,COALESCE(received_amount,0) AS delta
        FROM deduplicated_wallet_transactions WHERE received_currency IS NOT NULL
        UNION ALL
        SELECT id,wallet_id,date,sent_currency AS currency,-COALESCE(sent_amount,0) AS delta
        FROM deduplicated_wallet_transactions WHERE sent_currency IS NOT NULL
      ),
      balance_events AS (
        SELECT id,wallet_id,date,currency,SUM(delta) AS delta
        FROM balance_legs GROUP BY id,wallet_id,date,currency
      ),
      balance_history AS (
        SELECT id,wallet_id,currency,
          SUM(delta) OVER (PARTITION BY wallet_id,currency ORDER BY julianday(date),id ROWS UNBOUNDED PRECEDING) AS running_balance
        FROM balance_events
      ),
      running AS (
        SELECT t.id, t.wallet_id, w.name AS wallet_name, t.sent_currency AS currency,
          t.date, t.sent_amount, t.type, t.description, b.running_balance
        FROM deduplicated_wallet_transactions t
        JOIN wallets w ON w.id = t.wallet_id
        JOIN balance_history b ON b.id=t.id AND b.wallet_id=t.wallet_id AND b.currency=t.sent_currency
        WHERE t.sent_currency IS NOT NULL
          -- Il saldo progressivo è attendibile solo per import custodial/exchange lineari.
          -- Su wallet on-chain una uscita può essere spesa, gas, pool o DeFi e la storia
          -- importata può iniziare dopo il funding: il saldo corrente live resta autorevole.
          AND w.type = 'exchange'
          AND w.user_id = ?
          AND (w.archived IS NULL OR w.archived = 0)
          -- Exchange/sell trasformano un asset in un altro e non riducono il patrimonio:
          -- non sono candidati. Restano solo prelievi custodial non spiegati.
          AND t.type = 'crypto_withdrawal'
          AND t.wallet_id IS NOT NULL
          AND t.source NOT IN ('manual_reconciliation', 'manual_fix')
          AND COALESCE(t.label,'') NOT IN ('dismissed', 'futures_fee', 'realized_gain')
          AND NOT ${spendPattern}
          -- Un'uscita con ingresso contemporaneo, stessa valuta/importo e altro wallet
          -- dello stesso utente è un trasferimento interno anche se l'import legacy
          -- non aveva ancora collegato i due external_id.
          AND NOT EXISTS (
            SELECT 1
            FROM deduplicated_wallet_transactions t3
            JOIN wallets w3 ON w3.id = t3.wallet_id
            WHERE w3.user_id = w.user_id
              AND t3.wallet_id != t.wallet_id
              AND julianday(t3.date) = julianday(t.date)
              AND t3.received_currency = t.sent_currency
              AND ABS(COALESCE(t3.received_amount, 0) - t.sent_amount)
                    <= MAX(0.000001, ABS(t.sent_amount) * 0.00000001)
          )
        GROUP BY t.id, t.wallet_id, t.sent_currency
      )
      SELECT wallet_id, wallet_name, currency, date, sent_amount, type, description, running_balance
      FROM running
      WHERE running_balance < -0.000001
      ORDER BY date DESC
      LIMIT 50
    `,
    args: [user.id],
  })

  // 2b. Spese pool reali (non anomalie) — riepilogo aggregato per (wallet, currency).
  const poolSpend = await client.execute({
    sql: `
      WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
      SELECT w.id AS wallet_id, w.name AS wallet_name, t.sent_currency AS currency,
             ROUND(SUM(t.sent_amount), 2) AS total_spent
      FROM deduplicated_wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id
      WHERE t.sent_currency IS NOT NULL
        AND w.user_id = ?
        AND t.type IN ('exchange','sell','crypto_withdrawal')
        AND t.wallet_id IS NOT NULL
        AND ${spendPattern}
        -- Escludi yield-token artifact (YIE-*/YO-*): sono rebase/broken-decimals
        -- con importi astronomici (fino a 14 miliardi), NON spese pool reali.
        AND t.sent_currency NOT LIKE 'YIE-%' AND t.sent_currency NOT LIKE 'YO%'
      GROUP BY w.id, w.name, t.sent_currency
      ORDER BY total_spent DESC
      LIMIT 20
    `,
    args: [user.id],
  })

  // 3. Group wallet balances by wallet
  const walletMap = new Map<number, {
    wallet_id: number; name: string; chain: string; type: string;
    holdings: { currency: string; qty: number; lastPrice: number; valueEur: number }[]
    totalEur: number
  }>()

  for (const r of balances.rows) {
    const wid = Number(r[0])
    if (!walletMap.has(wid)) {
      walletMap.set(wid, {
        wallet_id: wid, name: r[1] as string, chain: r[2] as string, type: r[3] as string,
        holdings: [], totalEur: 0,
      })
    }
    const w = walletMap.get(wid)!
    const valueEur = Number(r[7] ?? 0)
    w.holdings.push({
      currency: r[4] as string,
      qty: Number(r[5]),
      lastPrice: Number(r[6]),
      valueEur,
    })
    w.totalEur += valueEur
  }

  const walletBalances = [...walletMap.values()].sort((a, b) => b.totalEur - a.totalEur)

  // 4. Known-closed exchanges (assets should be 0)
  const CLOSED_CHAINS = new Set(['crypto_com', 'crypto_wallet'])
  const suspectWallets = walletBalances.filter(w =>
    CLOSED_CHAINS.has(w.chain) && w.totalEur > 1
  )

  // 5. Missing price tokens
  const unknownPriceHoldings = walletBalances.flatMap(w =>
    w.holdings.filter(h => h.lastPrice === 0 && h.qty > 0.001).map(h => ({
      walletId:w.wallet_id,wallet: w.name, currency: h.currency, qty: h.qty,
    }))
  )

  return NextResponse.json({
    walletBalances,
    suspectWallets,
    negativeBalances: negativeBalances.rows.map(r => ({
      walletId: Number(r[0]), walletName: r[1], currency: r[2],
      date: r[3], amount: Number(r[4]), type: r[5], description: r[6],
      runningBalance: Number(r[7]),
    })),
    unknownPriceHoldings,
    poolSpend: poolSpend.rows.map(r => ({
      walletId: Number(r[0]), walletName: r[1], currency: r[2],
      totalSpent: Number(r[3]),
    })),
  })
}
