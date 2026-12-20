import type { Client } from '@libsql/client'
import type { Transaction } from './schema'
import { computeLifo } from './lifo'

// Vendite di cripto VERE (NEXO, BTC, ETH…) arrivate dall'import senza
// pnl_realized: nel report fiscale il vecchio fallback "ricevuto − inviato"
// confronta due controvalori dello stesso scambio e dà sempre 0,00 €.
// Qui si calcola la plusvalenza col motore LIFO dell'app sull'intero storico,
// SOLO per queste righe: tutte le righe con pnl_realized già presente restano
// identiche. Stablecoin/fiat (EURX, xUSD, USDC, EURC…) sono base EUR nel LIFO
// e non generano vendita: per loro lo zero resta corretto.
// Se manca PARTE dello storico d'acquisto, la parte senza costo vale 0
// (prudenziale) e la riga è contata in `prudentialCount`. Se non esiste NESSUN
// lotto d'acquisto (asset interno/sintetico come xUSD della linea di credito
// Nexo, o storico assente) la riga NON viene ricalcolata: resta 0 come prima e
// finisce in `skippedNoHistory`, mai una plusvalenza inventata pari all'incasso.

// Valute interne Nexo / sintetiche trattate come fiat: mai vendite cripto.
const NON_CRYPTO = new Set(['XUSD', 'EURX', 'GBPX', 'USDX'])

export const CG_EXCLUDED_LABELS = ['cost', 'fix_balance', 'assimilation', 'unrealized_minus', 'loan_fee', 'swap',
  'to_pool', 'from_pool', 'card_purchase', 'transfer']

export interface MissingPnlFallback {
  gains: number[]
  net: number
  profit: number
  loss: number
  count: number
  prudentialCount: number
  skippedNoHistory: number
}

const n = (v: unknown) => (v == null ? null : Number(v))

export async function computeMissingPnlFallback(
  client: Client,
  userId: number,
  start: string,
  endExclusive: string,
): Promise<MissingPnlFallback> {
  const rows = (await client.execute({
    sql: `SELECT id, date, type, label, source, sent_amount, sent_currency, sent_value_eur,
                 received_amount, received_currency, received_value_eur, pnl_realized, net_value
          FROM transactions WHERE user_id = ?`,
    args: [userId],
  })).rows as unknown as Array<Record<string, unknown>>
  const targets = new Set<number>()
  const txs = rows.map(r => {
    const tx = {
      id: Number(r.id), date: String(r.date), type: String(r.type ?? ''), label: (r.label as string | null) ?? null,
      source: (r.source as string | null) ?? null,
      sentAmount: n(r.sent_amount), sentCurrency: (r.sent_currency as string | null) ?? null, sentValueEur: n(r.sent_value_eur),
      receivedAmount: n(r.received_amount), receivedCurrency: (r.received_currency as string | null) ?? null,
      receivedValueEur: n(r.received_value_eur), pnlRealized: n(r.pnl_realized), netValue: n(r.net_value),
    }
    if (tx.pnlRealized == null && tx.date >= start && tx.date < endExclusive
      && (tx.type === 'exchange' || tx.type === 'sell')
      && (tx.label == null || !CG_EXCLUDED_LABELS.includes(tx.label))) targets.add(tx.id)
    return tx
  }) as unknown as Transaction[]
  const lifo = computeLifo(txs)
  const gains: number[] = []
  let prudentialCount = 0
  let skippedNoHistory = 0
  for (const sale of lifo.sales) {
    if (!targets.has(sale.transactionId) || sale.proceeds == null) continue
    if (NON_CRYPTO.has(String(sale.currency).toUpperCase())) continue
    if (sale.costBasis == null && !(Number(sale.partialCost ?? 0) > 0)) {
      skippedNoHistory += 1
      continue
    }
    const cost = sale.costBasis ?? sale.partialCost ?? 0
    if (sale.costBasis == null) prudentialCount += 1
    gains.push(sale.proceeds - cost)
  }
  return {
    gains,
    net: gains.reduce((s, g) => s + g, 0),
    profit: gains.filter(g => g > 0).reduce((s, g) => s + g, 0),
    loss: gains.filter(g => g < 0).reduce((s, g) => s + g, 0),
    count: gains.length,
    prudentialCount,
    skippedNoHistory,
  }
}
