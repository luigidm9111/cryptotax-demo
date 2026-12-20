// Cost basis engine — media mobile cronologica, deposit-aware.
//
// Perché esiste: il vecchio calcolo costBasis = Σ(received_value) − Σ(sent_value)
// è SBAGLIATO con alto churn. Due bug:
//  1. le vendite sottraggono il valore di MERCATO (proceeds), non il costo →
//     il pool di costo si corrompe con la differenza prezzo-acquisto/prezzo-vendita.
//  2. residuo qty piccolo / residuo EUR rumoroso → avgCost assurdo
//     (es. NEXO avgCost 1.96 invece di ~0.75, GNO 105/170 invece di ~107).
//
// Soluzione: media mobile (moving-average) processata cronologicamente.
//  - Acquisizioni (trade-in, income, deposit esterni) → aggiungono al pool il valore
//    di mercato. NB: i deposit contano come acquisizione (il residuo spesso proviene
//    da un buy recente depositato), così avgCost riflette il prezzo d'acquisto reale.
//  - Uscite (vendite, spese, withdrawal, transfer) → rimuovono dal pool al COSTO MEDIO
//    corrente (NON al valore di mercato → niente corruzione).
//  - PnL realizzato calcolato SOLO su cessioni reali (trade-out + spese), non sui
//    semplici transfer/withdrawal tra wallet propri.
//  - Movimenti di liquidità (to_pool/from_pool/bridge/transfer/loan_repayment) sono
//    cost-neutral: portano il costo medio corrente, non lo spostano.

export interface TxLeg {
  type: string | null
  label: string | null
  source?: string | null
  sentCurrency: string | null
  sentAmount: number | null
  sentValueEur: number | null
  receivedCurrency: string | null
  receivedAmount: number | null
  receivedValueEur: number | null
}

export interface CostBasis {
  qty: number
  costBasisEur: number // pool di costo residuo
  avgCost: number
  realizedPnl: number
}

// Label cost-neutral: movimenti che NON sono acquisti/vendite reali.
// Portano il costo medio corrente invece del valore di mercato.
const TRANSFER_LABELS = new Set([
  'to_pool', 'from_pool', 'bridge', 'transfer', 'loan_repayment',
])
// Label di cessione tassabile (oltre ai trade) → realizzano PnL.
const DISPOSAL_LABELS = new Set(['cost', 'lost', 'futures_fee', 'dismissed', 'loan_fee'])

function isTrade(t: TxLeg): boolean {
  return !!(t.sentCurrency && t.receivedCurrency &&
    (t.sentAmount ?? 0) > 0 && (t.receivedAmount ?? 0) > 0)
}

/**
 * Calcola cost basis (media mobile) per ogni currency.
 * txs DEVE essere ordinato cronologicamente (date asc, id asc).
 */
export function computeCostBasis(txs: TxLeg[]): Map<string, CostBasis> {
  const m = new Map<string, { qty: number; pool: number; realized: number }>()
  const get = (c: string) => {
    let e = m.get(c)
    if (!e) { e = { qty: 0, pool: 0, realized: 0 }; m.set(c, e) }
    return e
  }

  for (const t of txs) {
    const trade = isTrade(t)
    const label = t.label ?? ''

    // staging-move DeFi: type='transfer' senza label E valore EUR = 0 su entrambe le leg.
    // Koinly emette queste righe come pre-staging di swap on-chain; la riga swap successiva
    // processa già il movimento reale. Saltare qui evita doppio-conteggio nel pool.
    const isZeroValueUnlabeledTransfer =
      t.type === 'transfer' && !t.label &&
      (t.sentValueEur ?? 0) === 0 && (t.receivedValueEur ?? 0) === 0
    if (isZeroValueUnlabeledTransfer) continue

    // BUG CRITICO risolto 2026-07-19: Koinly emette migliaia di righe type='transfer'
    // (spostamenti tra wallet propri) con label=NULL (non la stringa 'transfer') E
    // valore EUR non-zero su entrambe le leg. TRANSFER_LABELS controlla solo `label`,
    // quindi queste righe sfuggivano al trattamento cost-neutral ed erano processate
    // come acquisto/vendita reali — corrompendo il pool di costo medio per QUALSIASI
    // asset trasferito tra wallet propri (BTC, NEXO, ETH, GNO, WETH, SDAI, CRO...).
    // Fix: qualunque riga con type='transfer' è cost-neutral, indipendentemente dal label.
    const isTypeTransfer = t.type === 'transfer'

    // --- leg ricevuto (entrata) ---
    if (t.receivedCurrency && (t.receivedAmount ?? 0) > 0) {
      const e = get(t.receivedCurrency)
      const amt = t.receivedAmount as number
      const avg = e.qty > 1e-9 ? e.pool / e.qty : 0
      if (TRANSFER_LABELS.has(label) || isTypeTransfer) {
        // movimento interno: porta il costo medio corrente (cost-neutral)
        e.pool += avg * amt
      } else if (t.source === 'etherscan_sync' && t.receivedValueEur === null) {
        // deposit on-chain senza prezzo EUR (backfill non ancora fatto): cost-neutral
        // evita lotti a costo 0 che gonfierebbero PnL latente
        e.pool += avg * amt
      } else {
        // acquisizione (trade-in / income / deposit esterno): valore di mercato
        e.pool += t.receivedValueEur ?? 0
      }
      e.qty += amt
    }

    // --- leg inviato (uscita) ---
    if (t.sentCurrency && (t.sentAmount ?? 0) > 0) {
      const e = get(t.sentCurrency)
      const amt = t.sentAmount as number
      const avg = e.qty > 1e-9 ? e.pool / e.qty : 0
      const costRemoved = avg * amt
      e.pool -= costRemoved
      e.qty -= amt
      // realizza solo su cessioni reali (trade-out o spesa), non su transfer/withdrawal
      if (trade || DISPOSAL_LABELS.has(label)) {
        e.realized += (t.sentValueEur ?? 0) - costRemoved
      }
    }
  }

  const out = new Map<string, CostBasis>()
  for (const [c, e] of m) {
    const qty = e.qty > 1e-9 ? e.qty : 0
    const pool = qty > 0 ? Math.max(e.pool, 0) : 0
    out.set(c, {
      qty,
      costBasisEur: pool,
      avgCost: qty > 0 ? pool / qty : 0,
      realizedPnl: e.realized,
    })
  }
  return out
}
