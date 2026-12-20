import type { NewTransaction } from '../schema'

export type KoinlyTransaction = NewTransaction & {
  /** Koinly's stable row identity, kept out of the legacy transactions table. */
  koinlyId?: string
  /** Optional provider event identity supplied by a sync adapter. */
  providerEventId?: string
}

// Columns from koinly_full_report_pnl.xlsx (Italian headers)
// Data, Tipo, Etichetta, Descrizione, Inviato_Amm, Inviato_Val, Ricevuto_Amm, Ricevuto_Val, PnL_Realizzato, PNL incrementale, Valore_Netto, Tx_Hash

export function parseKoinlyCsvRow(row: Record<string, string>, walletId?: number): KoinlyTransaction | null {
  const date = row['Data'] ?? row['data'] ?? ''
  if (!date) return null

  const type = normalizeType(row['Tipo'] ?? row['tipo'] ?? '')
  const label = normalizeLabel(row['Etichetta'] ?? row['etichetta'] ?? '')
  const description = row['Descrizione'] ?? row['descrizione'] ?? ''

  const sentAmount = parseNum(row['Inviato_Amm'])
  const sentValueEur = parseNum(row['Inviato_Val'])
  const receivedAmount = parseNum(row['Ricevuto_Amm'])
  const receivedValueEur = parseNum(row['Ricevuto_Val'])
  const pnlRealized = parseNum(row['PnL_Realizzato'] ?? row['PNL_Realizzato'])
  const netValue = parseNum(row['Valore_Netto'])
  const txHash = row['Tx_Hash'] ?? row['tx_hash'] ?? null
  const koinlyId = row['Koinly_ID'] ?? row['Koinly_Id'] ?? row['koinly_id'] ?? row['koinlyId'] ?? null

  // Extract currencies from description or amounts
  const { sentCurrency, receivedCurrency } = extractCurrencies(description, row)

  return {
    externalId: koinlyId || txHash || undefined,
    date: normalizeDate(date),
    type,
    label: label || undefined,
    description: description || undefined,
    sentAmount: sentAmount ?? undefined,
    sentCurrency: sentCurrency ?? undefined,
    sentValueEur: sentValueEur ?? undefined,
    receivedAmount: receivedAmount ?? undefined,
    receivedCurrency: receivedCurrency ?? undefined,
    receivedValueEur: receivedValueEur ?? undefined,
    pnlRealized: pnlRealized ?? undefined,
    netValue: netValue ?? undefined,
    txHash: txHash ?? undefined,
    koinlyId: koinlyId || undefined,
    walletId,
    source: 'koinly_import',
  }
}

function parseNum(val: string | undefined): number | null {
  if (!val) return null
  const n = parseFloat(val.replace(',', '.').replace(/[^\d.-]/g, ''))
  return isNaN(n) ? null : n
}

function normalizeDate(d: string): string {
  // Handle formats: "2025-01-15 10:30:00", "15/01/2025", ISO, etc.
  if (!d) return new Date().toISOString()
  const cleaned = d.trim()
  // Already ISO-ish
  if (/^\d{4}-\d{2}-\d{2}/.test(cleaned)) return cleaned
  // DD/MM/YYYY
  const m = cleaned.match(/^(\d{2})\/(\d{2})\/(\d{4})/)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return cleaned
}

function normalizeType(t: string): string {
  const map: Record<string, string> = {
    'fiat_deposit': 'fiat_deposit',
    'fiat_withdrawal': 'fiat_withdrawal',
    'crypto_deposit': 'crypto_deposit',
    'crypto_withdrawal': 'crypto_withdrawal',
    'transfer': 'transfer',
    'reward': 'reward',
    'buy': 'buy',
    'exchange': 'exchange',
    'loan': 'loan',
    'loan_repayment': 'loan_repayment',
    'loan_fee': 'loan_fee',
    'cashback': 'cashback',
    'lost': 'lost',
  }
  return map[t.toLowerCase()] ?? t.toLowerCase()
}

function normalizeLabel(l: string): string {
  const map: Record<string, string> = {
    'interest': 'lending_interest',
    'from_pool': 'from_pool',
    'to_pool': 'to_pool',
    'fix balance': 'fix_balance',
    'fix_balance': 'fix_balance',
    'cost': 'cost',
    'unrealized minus from previous year': 'unrealized_minus',
    'assimilation': 'assimilation',
    'cashback': 'cashback',
    'reward': 'reward',
    'lending_interest': 'lending_interest',
    'lost': 'lost',
    'loan_fee': 'loan_fee',
  }
  return map[l.toLowerCase()] ?? l
}

function extractCurrencies(description: string, row: Record<string, string>): { sentCurrency: string | null; receivedCurrency: string | null } {
  // Try to find currency codes in description (e.g. "NEXO", "EURE", etc.)
  const tokenPattern = /\b([A-Z]{2,10})\b/g
  const tokens = [...description.matchAll(tokenPattern)].map(m => m[1])
  return {
    sentCurrency: tokens[0] ?? null,
    receivedCurrency: tokens[1] ?? tokens[0] ?? null,
  }
}
