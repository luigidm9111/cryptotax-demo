import type { NewTransaction } from '../schema'
import { createHash } from 'node:crypto'

// Nexo CSV columns (exported from Nexo web app as of 2026):
// Transaction,Type,Credit Line,Input Currency,Input Amount,Output Currency,Output Amount,
// USD Equivalent,Fee,Fee Currency,Details,Date / Time (UTC)

const NEXO_TYPE_MAP: Record<string, { type: string; label?: string }> = {
  'interest': { type: 'reward', label: 'lending_interest' },
  'interest additional': { type: 'reward', label: 'lending_interest' },
  'deposit': { type: 'crypto_deposit' },
  'withdrawal': { type: 'crypto_withdrawal' },
  'exchange': { type: 'exchange' },
  'exchange credit': { type: 'exchange' },
  'buy / sell': { type: 'exchange' },
  'cashback': { type: 'cashback', label: 'cashback' },
  'exchange cashback': { type: 'cashback', label: 'exchange_cashback' },
  'referral bonus': { type: 'reward', label: 'reward' },
  'loan': { type: 'loan' },
  'repayment': { type: 'loan_repayment' },
  'manual repayment': { type: 'loan_repayment' },
  'liquidation': { type: 'lost', label: 'lost' },
  'exchange liquidation': { type: 'exchange', label: 'liquidation' },
  'top up crypto': { type: 'fiat_deposit' },
  'fiat deposit': { type: 'fiat_deposit' },
  'deposit to exchange': { type: 'fiat_deposit' },
  'fiat withdrawal': { type: 'fiat_withdrawal' },
  'transfer': { type: 'transfer' },
  'transfer in': { type: 'transfer', label: 'transfer' },
  'transfer out': { type: 'transfer', label: 'transfer' },
  'transfer to pro wallet': { type: 'transfer', label: 'transfer' },
  'transfer from pro wallet': { type: 'transfer', label: 'transfer' },
  'nexo card purchase': { type: 'exchange', label: 'card_purchase' },
  'nexo card cashback reversal': { type: 'cashback', label: 'card_cashback_reversal' },
  'nexo card refund': { type: 'fiat_deposit', label: 'card_refund' },
  'credit card withdrawal credit': { type: 'exchange' },
  'credit card withdrawal': { type: 'exchange' },
  'exchange deposited on': { type: 'exchange' },
  'manual sell order': { type: 'exchange' },
  'withdraw exchanged': { type: 'exchange' },
  'exchange to withdraw': { type: 'exchange' },
  'assimilation': { type: 'reward', label: 'interest' },
}

function stableNexoExternalId(row: Record<string, string>) {
  const sourceId = (row['Transaction'] ?? row['transaction'] ?? '').trim()
  if (sourceId) return sourceId
  const canonical = Object.entries(row)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => [key.trim(), String(value ?? '').trim()])
  return `nexo:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`
}

export function parseNexoCsvRow(row: Record<string, string>, walletId?: number): NewTransaction | null {
  const dateStr = row['Date / Time (UTC)'] ?? row['date / time (utc)'] ?? row['Date and Time'] ?? row['date and time'] ?? ''
  if (!dateStr) return null

  const rawType = (row['Type'] ?? row['type'] ?? '').toLowerCase().trim()
  const mapped = NEXO_TYPE_MAP[rawType] ?? { type: rawType }

  const inputCurrency = row['Input Currency'] ?? row['input currency'] ?? null
  const inputAmount = parseNum(row['Input Amount'] ?? row['input amount'])
  const outputCurrency = row['Output Currency'] ?? row['output currency'] ?? null
  const outputAmount = parseNum(row['Output Amount'] ?? row['output amount'])
  const usdEquiv = parseNum(row['USD Equivalent'] ?? row['usd equivalent'])
  const details = row['Details'] ?? row['details'] ?? ''
  const txHash = (row['Transaction'] ?? row['transaction'] ?? '').trim() || null
  const externalId = stableNexoExternalId(row)

  const eurEquiv = usdEquiv ? usdEquiv / 1.1 : null

  // Detect direction
  const isReceive = ['reward', 'cashback', 'fiat_deposit', 'crypto_deposit', 'deposit', 'assimilation'].includes(mapped.type)
  const isSend = ['crypto_withdrawal', 'fiat_withdrawal', 'loan_repayment', 'lost'].includes(mapped.type)
  const isTransfer = mapped.type === 'transfer'
  const isExchange = mapped.type === 'exchange'

  // ── TRANSFER ─────────────────────────────────────────────────────────────
  if (isTransfer) {
    const desc = details.toLowerCase()
    const isInternalWalletMove = desc.includes('credit line wallet') && desc.includes('savings wallet')
    const isOutgoing = desc.includes('transfer to') || desc.includes('transfer out') || desc.includes('transfer from savings') || rawType.includes('out') || rawType.includes('to pro')
    const qty = outputAmount ?? inputAmount
    const cur = outputCurrency ?? inputCurrency
    return {
      externalId,
      date: normalizeNexoDate(dateStr),
      type: 'transfer',
      label: 'transfer',
      description: details || undefined,
      sentAmount: isInternalWalletMove || isOutgoing ? (qty ?? undefined) : undefined,
      sentCurrency: isInternalWalletMove || isOutgoing ? (cur ?? undefined) : undefined,
      receivedAmount: isInternalWalletMove || !isOutgoing ? (qty ?? undefined) : undefined,
      receivedCurrency: isInternalWalletMove || !isOutgoing ? (cur ?? undefined) : undefined,
      pnlRealized: 0,
      netValue: eurEquiv ?? undefined,
      txHash: txHash ?? undefined,
      walletId,
      source: 'csv_nexo',
    }
  }

  // ── EXCHANGE ─────────────────────────────────────────────────────────────
  if (isExchange) {
    return {
      externalId,
      date: normalizeNexoDate(dateStr),
      type: 'exchange',
      label: mapped.label,
      description: details || undefined,
      sentAmount: inputAmount != null ? Math.abs(inputAmount) : undefined,
      sentCurrency: inputCurrency ?? undefined,
      sentValueEur: eurEquiv ?? undefined,
      receivedAmount: outputAmount != null ? Math.abs(outputAmount) : undefined,
      receivedCurrency: outputCurrency ?? undefined,
      receivedValueEur: eurEquiv ?? undefined,
      pnlRealized: undefined,
      netValue: undefined,
      txHash: txHash ?? undefined,
      walletId,
      source: 'csv_nexo',
    }
  }

  // ── SEND ─────────────────────────────────────────────────────────────────
  if (isSend) {
    return {
      externalId,
      date: normalizeNexoDate(dateStr),
      type: mapped.type,
      label: mapped.label,
      description: details || undefined,
      sentAmount: (inputAmount ?? outputAmount) != null ? Math.abs(inputAmount ?? outputAmount ?? 0) : undefined,
      sentCurrency: inputCurrency ?? outputCurrency ?? undefined,
      sentValueEur: eurEquiv ?? undefined,
      receivedAmount: undefined,
      receivedCurrency: undefined,
      pnlRealized: mapped.type === 'lost' ? -(eurEquiv ?? 0) : undefined,
      netValue: undefined,
      txHash: txHash ?? undefined,
      walletId,
      source: 'csv_nexo',
    }
  }

  // ── RECEIVE ──────────────────────────────────────────────────────────────
  if (isReceive) {
    return {
      externalId,
      date: normalizeNexoDate(dateStr),
      type: mapped.type,
      label: mapped.label,
      description: details || undefined,
      sentAmount: undefined,
      sentCurrency: undefined,
      receivedAmount: (inputAmount ?? outputAmount) != null ? Math.abs(inputAmount ?? outputAmount ?? 0) : undefined,
      receivedCurrency: outputCurrency ?? inputCurrency ?? undefined,
      receivedValueEur: eurEquiv ?? undefined,
      pnlRealized: 0,
      netValue: eurEquiv ?? undefined,
      txHash: txHash ?? undefined,
      walletId,
      source: 'csv_nexo',
    }
  }

  // ── FALLBACK ─────────────────────────────────────────────────────────────
  return {
    externalId,
    date: normalizeNexoDate(dateStr),
    type: mapped.type,
    label: mapped.label,
    description: details || undefined,
    sentAmount: inputAmount != null ? Math.abs(inputAmount) : undefined,
    sentCurrency: inputCurrency ?? undefined,
    sentValueEur: inputAmount ? (eurEquiv ?? undefined) : undefined,
    receivedAmount: outputAmount ?? undefined,
    receivedCurrency: outputCurrency ?? undefined,
    receivedValueEur: outputAmount ? (eurEquiv ?? undefined) : undefined,
    pnlRealized: undefined,
    netValue: eurEquiv ?? undefined,
    txHash: txHash ?? undefined,
    walletId,
    source: 'csv_nexo',
  }
}

function parseNum(val: string | undefined): number | null {
  if (!val || val === '-') return null
  const n = parseFloat(val.replace(',', '.').replace(/[^\d.-]/g, ''))
  return isNaN(n) ? null : n
}

export function normalizeNexoDate(value: string): string {
  const normalized = value.trim().replace(' ', 'T')
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
    ? normalized
    : `${normalized}Z`
  const timestamp = new Date(withZone)
  return Number.isNaN(timestamp.getTime()) ? normalized : timestamp.toISOString()
}