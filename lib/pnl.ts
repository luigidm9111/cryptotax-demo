import type { Transaction } from './schema'
import { aggregateNullable, type NullableAggregate } from './tax-integrity.ts'
import { getTaxPolicy } from './tax-policy.ts'

export const LABELS = [
  'cashback', 'reward', 'lending_interest', 'cost', 'lost',
  'loan_fee', 'from_pool', 'to_pool', 'fix_balance', 'assimilation',
  'crypto_repayment', 'unrealized_minus',
] as const

export type Label = typeof LABELS[number]

export const LABEL_COLORS: Record<string, string> = {
  cashback: '#10b981',
  reward: '#3b82f6',
  lending_interest: '#8b5cf6',
  cost: '#ef4444',
  lost: '#dc2626',
  loan_fee: '#f59e0b',
  from_pool: '#06b6d4',
  to_pool: '#0891b2',
  fix_balance: '#6b7280',
  assimilation: '#a78bfa',
}

export interface PnlIntegrity {
  status: 'complete' | 'partial' | 'unavailable'
  missingFields: string[]
  warnings: string[]
}

export interface PnlSummary {
  pnlRealized: number | null
  cashback: number | null
  reward: number | null
  lendingInterest: number | null
  cost: number | null
  lost: number | null
  loanFee: number | null
  pnlPositive: number | null
  pnlNegative: number | null
  netTaxable: number | null
  taxDue: number | null
  patrimonyAvg: number | null
  aboveThreshold: boolean | null
  observed: {
    pnlRealized: number
    cashback: number
    reward: number
    lendingInterest: number
    cost: number
    lost: number
    loanFee: number
    netTaxable: number
  }
  metrics: {
    pnlRealized: NullableAggregate
    cashback: NullableAggregate
    reward: NullableAggregate
    lendingInterest: NullableAggregate
    cost: NullableAggregate
    lost: NullableAggregate
    loanFee: NullableAggregate
  }
  integrity: PnlIntegrity
}

type MetricName = 'pnlRealized' | 'cashback' | 'reward' | 'lendingInterest' | 'cost' | 'lost'

// Fiscal PnL trusts only explicit disposal categories produced by importers.
// `buy`, deposits, withdrawals and transfers may carry provider-supplied PnL
// artifacts, but are acquisition/movement rows and must not enter disposal PnL.
export const PNL_TRANSACTION_TYPES = ['exchange', 'sell'] as const
export const PNL_EXCLUDED_LABELS = ['cost', 'fix_balance', 'assimilation', 'unrealized_minus', 'loan_fee', 'swap'] as const
const PNL_TYPES = new Set<string>(PNL_TRANSACTION_TYPES)
const PNL_EXCLUDED_LABEL_SET = new Set<string>(PNL_EXCLUDED_LABELS)
export const isPnlTransaction = (tx: Transaction) => PNL_TYPES.has(tx.type) && !PNL_EXCLUDED_LABEL_SET.has(tx.label ?? '')

function statusRank(status: NullableAggregate['status']): number {
  return status === 'unavailable' ? 2 : status === 'partial' ? 1 : 0
}

function summarizeIntegrity(
  metrics: Record<MetricName, NullableAggregate>,
  observedRelevantValues: number,
): PnlIntegrity {
  const missingFields: string[] = []
  const warnings: string[] = []
  for (const [name, metric] of Object.entries(metrics) as [MetricName, NullableAggregate][]) {
    if (metric.missingCount === 0) continue
    missingFields.push(name)
    warnings.push(`${name}: ${metric.missingCount} valore/i mancante/i; il totale osservato non è certificabile`)
  }
  const hasMissingMetric = Object.values(metrics).some(metric => metric.missingCount > 0)
  const rank = observedRelevantValues === 0
    ? 2
    : hasMissingMetric || Math.max(...Object.values(metrics).map(metric => statusRank(metric.status)), 0) > 0
      ? 1
      : 0
  return {
    status: rank === 2 ? 'unavailable' : rank === 1 ? 'partial' : 'complete',
    missingFields,
    warnings,
  }
}

const sumIf = (values: Array<number | null>, predicate: (value: number | null) => boolean): NullableAggregate =>
  aggregateNullable(values.map(value => predicate(value) ? value : null))

/**
 * Valore EUR di una riga income (cashback/reward/lending). Usa net_value se
 * valorizzato dall'import, altrimenti ricade sul received_value_eur (campi
 * reali prezzati, mai inventati). Net_value e received_value_eur sono il
 * medesimo dato fiscale percorso da import diversi.
 */
export function incomeEurValue(tx: Transaction): number | null {
  const v = tx.netValue ?? tx.receivedValueEur ?? tx.sentValueEur
  return v != null && Number.isFinite(v) ? v : null
}

/**
 * Plusvalenza/minusvalenza realizzata di una transazione di disposal. Usa
 * pnl_realized se fornito dall'import; altrimenti, quando entrambi i controvalori
 * reali sono presenti, deriva received_value_eur - sent_value_eur (stessa
 * definizione del calcolo LIFO). Non converte mai un dato mancante in zero.
 */
export function realizedEurValue(tx: Transaction): number | null {
  if (tx.pnlRealized != null && Number.isFinite(tx.pnlRealized)) return tx.pnlRealized
  if (tx.receivedValueEur != null && tx.sentValueEur != null
    && Number.isFinite(tx.receivedValueEur) && Number.isFinite(tx.sentValueEur)) {
    return tx.receivedValueEur - tx.sentValueEur
  }
  return null
}

/**
 * Aggrega il PnL senza convertire NULL in zero.  I campi numerici rimangono
 * null quando un dato richiesto è mancante; `observed` è esposto solo per
 * diagnosi e non è un risultato fiscale dichiarabile.
 */
export function computePnlSummary(txs: Transaction[], year = new Date().getFullYear()): PnlSummary {
  const taxableTxs = txs.filter(isPnlTransaction)
  const pnlMetric = aggregateNullable(taxableTxs.map(realizedEurValue))
  const cashbackMetric = aggregateNullable(txs.filter(tx => tx.label === 'cashback').map(incomeEurValue))
  const rewardMetric = aggregateNullable(txs.filter(tx => tx.label === 'reward').map(incomeEurValue))
  const lendingMetric = aggregateNullable(txs.filter(tx => tx.label === 'lending_interest').map(incomeEurValue))
  const costMetric = aggregateNullable(txs.filter(tx => tx.label === 'cost').map(tx => tx.netValue == null ? null : Math.abs(tx.netValue)))
  const lostMetric = aggregateNullable(txs.filter(tx => tx.label === 'lost').map(tx => tx.netValue == null ? null : Math.abs(tx.netValue)))
  const loanFeeMetric = aggregateNullable(txs.filter(tx => tx.label === 'loan_fee').map(tx => tx.netValue == null ? null : Math.abs(tx.netValue)))
  const metrics = {
    pnlRealized: pnlMetric,
    cashback: cashbackMetric,
    reward: rewardMetric,
    lendingInterest: lendingMetric,
    cost: costMetric,
    lost: lostMetric,
  }
  const observedRelevantValues = taxableTxs.reduce((count, tx) => count
    + [tx.pnlRealized, tx.netValue, tx.receivedValueEur, tx.sentValueEur]
      .filter(value => value != null && Number.isFinite(value)).length, 0)
  const integrity = summarizeIntegrity(metrics, observedRelevantValues)
  const allComplete = integrity.status === 'complete'
    && Object.values(metrics).every(metric => metric.missingCount === 0)
  const pnlPositive = allComplete
    ? Math.max(0, pnlMetric.value ?? 0) + (cashbackMetric.value ?? 0) + (lendingMetric.value ?? 0) + (rewardMetric.value ?? 0)
    : null
  const pnlNegative = allComplete
    ? Math.max(0, -(pnlMetric.value ?? 0)) + (costMetric.value ?? 0) + (lostMetric.value ?? 0)
    : null
  const netTaxable = allComplete ? (pnlPositive ?? 0) - (pnlNegative ?? 0) : null
  const policy = getTaxPolicy(year, 'ordinary_crypto')
  const taxDue = netTaxable == null || policy.capitalGainsRate == null
    ? null
    : netTaxable > 0 ? netTaxable * policy.capitalGainsRate : 0
  const aboveThreshold = netTaxable == null ? null : netTaxable > 0

  return {
    pnlRealized: pnlMetric.value,
    cashback: cashbackMetric.value,
    reward: rewardMetric.value,
    lendingInterest: lendingMetric.value,
    cost: costMetric.value,
    lost: lostMetric.value,
    loanFee: loanFeeMetric.value,
    pnlPositive,
    pnlNegative,
    netTaxable,
    taxDue,
    patrimonyAvg: null,
    aboveThreshold,
    observed: {
      pnlRealized: pnlMetric.observed,
      cashback: cashbackMetric.observed,
      reward: rewardMetric.observed,
      lendingInterest: lendingMetric.observed,
      cost: costMetric.observed,
      lost: lostMetric.observed,
      loanFee: loanFeeMetric.observed,
      netTaxable: (Math.max(0, pnlMetric.observed) + cashbackMetric.observed + lendingMetric.observed + rewardMetric.observed)
        - (Math.max(0, -pnlMetric.observed) + costMetric.observed + lostMetric.observed),
    },
    metrics: {
      pnlRealized: pnlMetric,
      cashback: cashbackMetric,
      reward: rewardMetric,
      lendingInterest: lendingMetric,
      cost: costMetric,
      lost: lostMetric,
      loanFee: loanFeeMetric,
    },
    integrity,
  }
}

export function computeCumulativePnl(txs: Transaction[]): { date: string; pnl: number | null }[] {
  const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  let cumulative = 0
  let complete = true
  return sorted
    .filter(isPnlTransaction)
    .map(tx => {
      if (tx.pnlRealized == null || !Number.isFinite(tx.pnlRealized)) complete = false
      if (complete) cumulative += tx.pnlRealized as number
      return { date: tx.date.slice(0, 10), pnl: complete ? cumulative : null }
    })
}

/**
 * Riduce una serie cumulativa a un punto end-of-day. Normalizza timestamp/ISO
 * a YYYY-MM-DD, tiene l'ultimo valore cronologico del giorno e ordina i giorni.
 */
export function compactCumulativePnlByDay(
  points: { date: string; pnl: number | null }[],
): { date: string; pnl: number | null }[] {
  const sorted = [...points].sort((a, b) => {
    const aTime = Date.parse(a.date)
    const bTime = Date.parse(b.date)
    if (Number.isFinite(aTime) && Number.isFinite(bTime)) return aTime - bTime
    return a.date.localeCompare(b.date)
  })
  const byDay = new Map<string, { date: string; pnl: number | null }>()
  for (const point of sorted) {
    const date = point.date.slice(0, 10)
    byDay.set(date, { date, pnl: point.pnl })
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export function computeAssetBreakdown(txs: Transaction[]): { currency: string; pnl: number | null; observedPnl: number; count: number }[] {
  const map = new Map<string, { values: Array<number | null>; count: number }>()
  for (const tx of txs) {
    if (!isPnlTransaction(tx)) continue
    const cur = tx.receivedCurrency ?? tx.sentCurrency ?? 'UNKNOWN'
    const entry = map.get(cur) ?? { values: [], count: 0 }
    entry.values.push(tx.pnlRealized)
    entry.count++
    map.set(cur, entry)
  }
  return Array.from(map.entries())
    .map(([currency, value]) => {
      const metric = aggregateNullable(value.values)
      return { currency, pnl: metric.value, observedPnl: metric.observed, count: value.count }
    })
    .sort((a, b) => Math.abs(b.observedPnl) - Math.abs(a.observedPnl))
}
