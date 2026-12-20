// Valutazione portfolio a una data — "fotografia del wallet" per Quadro W.
// Replica la logica di /api/portfolio (holdings netti + ultimo prezzo noto <= data)
// in una funzione riutilizzabile, così il Quadro W usa snapshot auto-computati
// invece di valori manuali in tax_snapshots.

import { client } from './db'

const STABLE_EUR = new Set(['EUR','EURE','EURe','EURX','EURC','USDX','USDS','XDAI','DAI','CEUR','CEURC','EURS','WEEUR','weEUR','WEUR','AEUR'])
const STABLE_USD = new Set(['USD','USDC','USDT','USDC.E','USDCE','P1USD','USDT0','USDG'])

/**
 * Valore totale del portfolio cripto (EUR) a una certa data.
 * Esclude fiat puro (EUR/USD/…) e spam_assets, come /api/portfolio.
 * Prezzo = ultimo received_value_eur/received_amount noto fino alla data
 * (fallback 1.0 per EUR-stable, 0.92 per USD-stable).
 */
export async function portfolioTotalAt(date: string, userId: number): Promise<number> {
  // Upper bound inclusivo di tutto il giorno: altrimenti le tx con timestamp
  // 'YYYY-MM-DDT..' (es. riconciliazioni) sfuggono a `date <= 'YYYY-MM-DD'`.
  const dateUb = date.length === 10 ? date + 'T23:59:59.999Z' : date
  const rows = (await client.execute({
    sql: `SELECT currency, ROUND(SUM(qty), 8) as net_qty
    FROM (
      SELECT received_currency AS currency, SUM(received_amount) AS qty
      FROM transactions
      WHERE date <= ? AND user_id = ? AND wallet_id IS NOT NULL AND received_currency IS NOT NULL AND received_amount > 0
        AND NOT (COALESCE(label,'')='loan' AND received_currency IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON','EURE','DAI','SDAI','USDC','USDT','EURC','USDX','EURX'))
      GROUP BY received_currency
      UNION ALL
      SELECT sent_currency AS currency, -SUM(sent_amount) AS qty
      FROM transactions
      WHERE date <= ? AND user_id = ? AND wallet_id IS NOT NULL AND sent_currency IS NOT NULL AND sent_amount > 0
        AND NOT (COALESCE(label,'') IN ('loan_repayment','loan_fee') AND sent_currency IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON','EURE','DAI','SDAI','USDC','USDT','EURC','USDX','EURX'))
      GROUP BY sent_currency
    ) x
    GROUP BY currency
    HAVING net_qty > 0.000001
      AND currency NOT IN (SELECT symbol FROM spam_assets)
      AND currency NOT IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON')`,
    args: [dateUb, userId, dateUb, userId],
  })).rows

  const currencies = rows.map(r => r[0] as string)
  if (!currencies.length) return 0

  const ph = currencies.map(() => '?').join(',')
  const priceRows = (await client.execute({
    sql: `WITH max_d AS (
            SELECT received_currency, MAX(date) AS md
            FROM transactions
            WHERE received_currency IN (${ph}) AND user_id = ? AND received_amount > 0 AND received_value_eur > 0 AND date <= ?
              AND source != 'manual_reconciliation'
            GROUP BY received_currency
          )
          SELECT t.received_currency, t.received_value_eur / t.received_amount AS last_price
          FROM transactions t
          JOIN max_d m ON t.received_currency = m.received_currency AND t.date = m.md
          WHERE t.user_id = ? AND t.received_amount > 0 AND t.received_value_eur > 0 AND t.date <= ?
            AND t.source != 'manual_reconciliation'
          GROUP BY t.received_currency`,
    args: [...currencies, userId, dateUb, userId, dateUb],
  })).rows
  const priceMap: Record<string, number> = {}
  for (const pr of priceRows) priceMap[pr[0] as string] = Number(pr[1] ?? 0)

  let total = 0
  for (const r of rows) {
    const cur = r[0] as string
    const qty = Number(r[1] ?? 0)
    const dbPrice = priceMap[cur] ?? 0
    const price = dbPrice > 0 ? dbPrice
      : STABLE_EUR.has(cur) ? 1.0
      : STABLE_USD.has(cur) ? 0.92
      : 0
    total += qty * price
  }
  return Math.round(total * 100) / 100
}
