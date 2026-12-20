import type { Transaction } from './schema'

interface TaxLot {
  acquiredDate: string
  costBasisPer: number | null
  remainingQty: number
  transactionId: number
}

interface ConsumedLot {
  quantity: number
  costBasisPer: number | null
}

export interface LifoWarning {
  code: 'missing_cost_basis' | 'missing_acquisition_value' | 'missing_proceeds' | 'missing_futures_pnl'
  message: string
  transactionId: number
  currency?: string
  quantity?: number
}

export interface SaleResult {
  currency: string
  saleDate: string
  proceeds: number | null
  costBasis: number | null
  gain: number | null
  transactionId: number
  isSwap?: boolean
  /** Costo dei soli lotti con costo noto (lotti mancanti/ignoti = 0). */
  partialCost?: number
  /** Quantità venduta senza alcun lotto d'acquisto tracciato. */
  missingQty?: number
}

export interface LifoSummary {
  sales: SaleResult[]
  capitalGainsProfit: number | null
  capitalGainsLoss: number | null
  capitalGainsNet: number | null
  futuresNet: number | null
  totalProceeds: number | null
  swapNet: number | null
  incomplete: boolean
  warnings: LifoWarning[]
  observed: {
    capitalGainsProfit: number
    capitalGainsLoss: number
    capitalGainsNet: number
    futuresNet: number
    totalProceeds: number
    swapNet: number
  }
}

const TRANSFER_LABELS = new Set(['transfer', 'to_pool', 'from_pool', 'bridge'])
const SKIP_LABELS = new Set(['fix_balance', 'unrealized_minus', 'assimilation'])
const FUTURES_LABEL = 'realized_gain'
const SWAP_LABEL = 'swap'

const BASE_CURRENCIES = new Set([
  'EUR', 'USD',
  'USDT', 'USDC', 'USDC.E', 'USDCE', 'USDT0', 'P1USD', 'USDG',
  'DAI', 'XDAI', 'WXDAI', 'USDX', 'USDS',
  'EURE', 'EURe', 'EURX', 'EURC', 'EURS', 'CEUR', 'CEURC', 'WEEUR', 'weEUR', 'WEUR', 'AEUR',
])

const CANONICAL: Record<string, string> = {
  WETH: 'ETH',
  WBTC: 'BTC', CBBTC: 'BTC', EBTC: 'BTC', LBTC: 'BTC', BTCB: 'BTC',
  WXDAI: 'XDAI',
}

export function canonical(cur: string): string {
  return CANONICAL[cur] ?? cur
}

function isEurBase(cur: string): boolean {
  return BASE_CURRENCIES.has(canonical(cur))
}

function finite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value)
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function consumeLifo(
  stack: TaxLot[],
  quantity: number,
): { consumed: ConsumedLot[]; missingQty: number; knownCost: number | null; partialCost: number } {
  let remaining = quantity
  const consumed: ConsumedLot[] = []
  let knownCost = 0
  let hasUnknownCost = false
  while (remaining > 1e-9 && stack.length > 0) {
    const lot = stack[stack.length - 1]
    const used = Math.min(lot.remainingQty, remaining)
    consumed.push({ quantity: used, costBasisPer: lot.costBasisPer })
    if (lot.costBasisPer == null) hasUnknownCost = true
    else knownCost += used * lot.costBasisPer
    lot.remainingQty -= used
    remaining -= used
    if (lot.remainingQty <= 1e-9) stack.pop()
  }
  return {
    consumed,
    missingQty: Math.max(0, remaining),
    knownCost: hasUnknownCost || remaining > 1e-9 ? null : knownCost,
    partialCost: knownCost,
  }
}

function addLot(stack: TaxLot[], tx: Transaction, quantity: number, costBasisPer: number | null) {
  if (quantity <= 1e-9) return
  stack.push({
    acquiredDate: tx.date,
    costBasisPer,
    remainingQty: quantity,
    transactionId: tx.id,
  })
}

/**
 * Calcola il LIFO in un contesto esplicito e isolato.  Il report fiscale non
 * invoca questa funzione automaticamente su tutta la produzione: un rerun
 * richiede prima riconciliazione e un comando separato.
 */
export function computeLifo(txs: Transaction[]): LifoSummary {
  const sorted = [...txs].sort((a, b) => a.date === b.date ? a.id - b.id : a.date.localeCompare(b.date))
  const lots = new Map<string, TaxLot[]>()
  const sales: SaleResult[] = []
  const warnings: LifoWarning[] = []
  let futuresObserved = 0
  let futuresMissing = false

  for (const tx of sorted) {
    const label = tx.label ?? ''
    if (label === FUTURES_LABEL) {
      if (finite(tx.pnlRealized)) futuresObserved += tx.pnlRealized
      else {
        futuresMissing = true
        warnings.push({ code: 'missing_futures_pnl', message: 'PnL derivati mancante', transactionId: tx.id })
      }
      continue
    }
    if (SKIP_LABELS.has(label)) continue
    if (tx.source === 'manual_reconciliation' && !label) continue

    const isTransfer = TRANSFER_LABELS.has(label) || tx.type === 'transfer'
    if (isTransfer) continue

    const hasSent = Boolean(tx.sentCurrency && tx.sentAmount && tx.sentAmount > 0)
    const hasReceived = Boolean(tx.receivedCurrency && tx.receivedAmount && tx.receivedAmount > 0)
    const cryptoSwap = label === SWAP_LABEL && hasSent && hasReceived
      && !isEurBase(tx.sentCurrency as string) && !isEurBase(tx.receivedCurrency as string)

    // Disposal deliberately comes first. This prevents a wrapper transaction
    // (WETH -> ETH) from consuming the lot it just acquired in the same row.
    let consumed: ConsumedLot[] = []
    let sentQuantity = 0
    let sentKnownCost: number | null = 0
    if (hasSent && !isEurBase(tx.sentCurrency as string)) {
      const currency = canonical(tx.sentCurrency as string)
      sentQuantity = tx.sentAmount as number
      const stack = lots.get(currency) ?? []
      const consumedResult = consumeLifo(stack, sentQuantity)
      consumed = consumedResult.consumed
      sentKnownCost = consumedResult.knownCost
      lots.set(currency, stack)
      if (consumedResult.missingQty > 1e-9 || sentKnownCost == null) {
        warnings.push({
          code: 'missing_cost_basis',
          message: 'Costo fiscalmente riconosciuto mancante o parziale; plusvalenza non certificabile',
          transactionId: tx.id,
          currency,
          quantity: consumedResult.missingQty || sentQuantity,
        })
      }
      const proceeds = finite(tx.sentValueEur) ? tx.sentValueEur : null
      if (proceeds == null) {
        warnings.push({ code: 'missing_proceeds', message: 'Corrispettivo EUR mancante', transactionId: tx.id, currency })
      }
      const gain = proceeds != null && sentKnownCost != null ? proceeds - sentKnownCost : null
      sales.push({
        currency,
        saleDate: tx.date,
        proceeds,
        costBasis: sentKnownCost,
        gain,
        transactionId: tx.id,
        isSwap: cryptoSwap,
        partialCost: consumedResult.partialCost,
        missingQty: consumedResult.missingQty,
      })
    }

    // Acquisition follows disposal. For a crypto swap the historical cost is
    // transferred, never replaced by the market value of the received wrapper.
    if (hasReceived && !isEurBase(tx.receivedCurrency as string)) {
      const currency = canonical(tx.receivedCurrency as string)
      const receivedQuantity = tx.receivedAmount as number
      const stack = lots.get(currency) ?? []
      if (cryptoSwap && sentQuantity > 0) {
        const knownConsumedQty = consumed
          .filter(lot => lot.costBasisPer != null)
          .reduce((sum, lot) => sum + lot.quantity, 0)
        const knownCost = sentKnownCost
        const transferredKnownQty = receivedQuantity * (knownConsumedQty / sentQuantity)
        const transferredPer = knownCost != null && transferredKnownQty > 1e-9
          ? knownCost / transferredKnownQty
          : null
        addLot(stack, tx, transferredKnownQty, transferredPer)
        addLot(stack, tx, Math.max(0, receivedQuantity - transferredKnownQty), null)
        if (transferredPer == null || transferredKnownQty < receivedQuantity - 1e-9) {
          // The disposal warning above already identifies the missing source;
          // keep a separate acquisition marker so later sales cannot look safe.
          if (!warnings.some(warning => warning.transactionId === tx.id && warning.code === 'missing_cost_basis')) {
            warnings.push({ code: 'missing_cost_basis', message: 'Costo trasferito nello swap incompleto', transactionId: tx.id, currency })
          }
        }
      } else {
        const costPer = finite(tx.receivedValueEur) ? tx.receivedValueEur / receivedQuantity : null
        if (costPer == null) {
          warnings.push({ code: 'missing_acquisition_value', message: 'Valore EUR di acquisizione mancante', transactionId: tx.id, currency, quantity: receivedQuantity })
        }
        addLot(stack, tx, receivedQuantity, costPer)
      }
      lots.set(currency, stack)
    }
  }

  const nonSwapSales = sales.filter(sale => !sale.isSwap)
  const knownNonSwapSales = nonSwapSales.filter(sale => sale.gain != null)
  const observedProfit = knownNonSwapSales.filter(sale => (sale.gain as number) > 0).reduce((sum, sale) => sum + (sale.gain as number), 0)
  const observedLoss = knownNonSwapSales.filter(sale => (sale.gain as number) < 0).reduce((sum, sale) => sum + (sale.gain as number), 0)
  const observedSwapNet = sales.filter(sale => sale.isSwap && sale.gain != null).reduce((sum, sale) => sum + (sale.gain as number), 0)
  const observedProceeds = knownNonSwapSales.filter(sale => sale.proceeds != null).reduce((sum, sale) => sum + (sale.proceeds as number), 0)
  const nonSwapGainIncomplete = nonSwapSales.some(sale => sale.gain == null)
  const nonSwapProceedsIncomplete = nonSwapSales.some(sale => sale.proceeds == null)
  const swapIncomplete = sales.some(sale => sale.isSwap && sale.gain == null)
  const incomplete = nonSwapGainIncomplete || nonSwapProceedsIncomplete || swapIncomplete || futuresMissing
  return {
    sales,
    capitalGainsProfit: nonSwapGainIncomplete ? null : round(observedProfit),
    capitalGainsLoss: nonSwapGainIncomplete ? null : round(observedLoss),
    capitalGainsNet: nonSwapGainIncomplete ? null : round(observedProfit + observedLoss),
    futuresNet: futuresMissing ? null : round(futuresObserved),
    totalProceeds: nonSwapProceedsIncomplete ? null : round(observedProceeds),
    swapNet: swapIncomplete ? null : round(observedSwapNet),
    incomplete,
    warnings,
    observed: {
      capitalGainsProfit: round(observedProfit),
      capitalGainsLoss: round(observedLoss),
      capitalGainsNet: round(observedProfit + observedLoss),
      futuresNet: round(futuresObserved),
      totalProceeds: round(observedProceeds),
      swapNet: round(observedSwapNet),
    },
  }
}
