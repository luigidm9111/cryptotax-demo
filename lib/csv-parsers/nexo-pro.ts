import type { NewTransaction } from '../schema'

// Nexo Pro CSV columns (from the provided file):
// Data,Ora,Tipo,Simbolo asset,Importo,Prezzo,Totale,Valuta,Tasso di cambio,Totale in EUR,ID transazione

const NEXO_PRO_TYPE_MAP: Record<string, { type: string; label?: string }> = {
  'interest': { type: 'reward', label: 'lending_interest' },
  'interest additional': { type: 'reward', label: 'lending_interest' },
  'deposit': { type: 'crypto_deposit' },
  'withdrawal': { type: 'crypto_withdrawal' },
  'exchange': { type: 'exchange' },
  'buy / sell': { type: 'exchange' },
  'cashback': { type: 'cashback', label: 'cashback' },
  'referral bonus': { type: 'reward', label: 'reward' },
  'loan': { type: 'loan' },
  'repayment': { type: 'loan_repayment' },
  'liquidation': { type: 'lost', label: 'lost' },
  'top up crypto': { type: 'fiat_deposit' },
  'fiat deposit': { type: 'fiat_deposit' },
  'fiat withdrawal': { type: 'fiat_withdrawal' },
  'transfer': { type: 'transfer' },
}

export function parseNexoProCsvRow(row: Record<string, string>, walletId?: number): NewTransaction | null {
  const dateStr = row['Data'] ?? row['data'] ?? ''
  const timeStr = row['Ora'] ?? row['ora'] ?? ''
  if (!dateStr) return null

  // Format: "DD/MM/YYYY" + "HH:MM:SS" -> ISO
  const dateTime = normalizeNexoProDate(dateStr, timeStr)

  const rawType = (row['Tipo'] ?? row['tipo'] ?? '').toLowerCase().trim()
  const mapped = NEXO_PRO_TYPE_MAP[rawType] ?? { type: rawType }

  const assetSymbol = row['Simbolo asset'] ?? row['simbolo asset'] ?? null
  const amount = parseNum(row['Importo'] ?? row['importo'])
  const price = parseNum(row['Prezzo'] ?? row['prezzo'])
  const total = parseNum(row['Totale'] ?? row['totale'])
  const currency = row['Valuta'] ?? row['valuta'] ?? 'EUR'
  const exchangeRate = parseNum(row['Tasso di cambio'] ?? row['tasso di cambio'])
  const totalEur = parseNum(row['Totale in EUR'] ?? row['totale in eur'] ?? row['Totale in EUR'])
  const txHash = row['ID transazione'] ?? row['id transazione'] ?? null

  // Determine if receive or send based on type and amount sign
  const isReceive = ['reward', 'cashback', 'fiat_deposit', 'crypto_deposit'].includes(mapped.type)
  const isSend = ['crypto_withdrawal', 'fiat_withdrawal', 'loan_repayment'].includes(mapped.type)
  // For exchange, both send and receive

  return {
    externalId: txHash || undefined,
    date: dateTime,
    type: mapped.type,
    label: mapped.label,
    description: undefined,
    sentAmount: isSend ? (amount ?? undefined) : (mapped.type === 'exchange' ? (amount ?? undefined) : undefined),
    sentCurrency: isSend ? (assetSymbol ?? undefined) : (mapped.type === 'exchange' ? (assetSymbol ?? undefined) : undefined),
    sentValueEur: mapped.type === 'exchange' ? (totalEur ?? undefined) : (isSend ? (totalEur ?? undefined) : undefined),
    receivedAmount: isReceive ? (amount ?? undefined) : (mapped.type === 'exchange' ? (amount ?? undefined) : undefined),
    receivedCurrency: isReceive ? (assetSymbol ?? undefined) : (mapped.type === 'exchange' ? (assetSymbol ?? undefined) : undefined),
    receivedValueEur: isReceive ? (totalEur ?? undefined) : (mapped.type === 'exchange' ? (totalEur ?? undefined) : undefined),
    pnlRealized: undefined,
    netValue: totalEur ?? undefined,
    txHash: txHash ?? undefined,
    walletId,
    source: 'csv_nexo_pro',
  }
}

function parseNum(val: string | undefined): number | null {
  if (!val) return null
  // Handle Italian format: "1.234,56" or "1234,56"
  const normalized = val.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '')
  const n = parseFloat(normalized)
  return isNaN(n) ? null : n
}

function normalizeNexoProDate(dateStr: string, timeStr: string): string {
  // dateStr: "DD/MM/YYYY", timeStr: "HH:MM:SS"
  const dateParts = dateStr.split('/')
  if (dateParts.length !== 3) return dateStr.replace(' ', 'T').trim()
  const day = dateParts[0].padStart(2, '0')
  const month = dateParts[1].padStart(2, '0')
  const year = dateParts[2]
  const time = timeStr?.trim() || '00:00:00'
  return `${year}-${month}-${day}T${time}`
}