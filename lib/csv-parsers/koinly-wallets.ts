/**
 * Parser for Koinly "Transactions with Wallets" CSV export.
 * Format: Data, Tipo, Etichetta, Descrizione, Inviato_Amm, Inviato_Val (=currency),
 *         Wallet_Sorgente, Ricevuto_Amm, Ricevuto_Val (=currency),
 *         Wallet_Destinazione, PnL_Realizzato, Valore_Netto, Tx_Hash
 *
 * NOTE: In this format Inviato_Val / Ricevuto_Val are CURRENCY CODES, not EUR values.
 * This differs from the Excel export where they are EUR amounts.
 */
import type { NewTransaction, NewWallet } from '../schema'

export type KoinlyWalletTransaction = NewTransaction & {
  koinlyId?: string
  providerEventId?: string
}

export const WALLET_CHAIN_MAP: Record<string, { chain: string; type: string }> = {
  nexo:        { chain: 'nexo',     type: 'exchange' },
  'nexo pro':  { chain: 'nexo',     type: 'exchange' },
  cdcapp:      { chain: 'cronos',   type: 'exchange' },
  cronos:      { chain: 'cronos',   type: 'onchain'  },
  ethereum:    { chain: 'ethereum', type: 'onchain'  },
  starknet:    { chain: 'starknet', type: 'onchain'  },
  gnosis:      { chain: 'gnosis',   type: 'onchain'  },
  base:        { chain: 'base',     type: 'onchain'  },
  scroll:      { chain: 'scroll',   type: 'onchain'  },
  polygon:     { chain: 'polygon',  type: 'onchain'  },
  arbitrum:    { chain: 'arbitrum', type: 'onchain'  },
  optimism:    { chain: 'optimism', type: 'onchain'  },
  solana:      { chain: 'solana',   type: 'onchain'  },
  bitcoin:     { chain: 'bitcoin',  type: 'onchain'  },
}

export function detectWalletMeta(name: string): { chain: string; type: string; address: string | null } {
  const n = name.toLowerCase()
  let chain = 'manual'
  let type = 'manual'

  for (const [key, meta] of Object.entries(WALLET_CHAIN_MAP)) {
    if (n.includes(key)) { chain = meta.chain; type = meta.type; break }
  }

  // Extract truncated address from name like "BASE - 0x09ad...1d"
  const addrMatch = name.match(/0x[0-9a-fA-F]+/)
  const address = addrMatch?.[0] ?? null

  return { chain, type, address }
}

/** Extract all unique wallet names from CSV rows */
export function extractWalletNames(rows: Record<string, string>[]): string[] {
  const names = new Set<string>()
  for (const row of rows) {
    const src = (row['Wallet_Sorgente'] ?? row['wallet_sorgente'] ?? '').trim()
    const dst = (row['Wallet_Destinazione'] ?? row['wallet_destinazione'] ?? '').trim()
    if (src) names.add(src)
    if (dst) names.add(dst)
  }
  return Array.from(names).filter(Boolean)
}

/** Detect if CSV has wallets format (vs Excel/plain format) */
export function isWalletsFormat(headers: string[]): boolean {
  const lower = headers.map(h => h.toLowerCase())
  return lower.includes('wallet_sorgente') || lower.includes('wallet_destinazione')
}

const LABEL_MAP: Record<string, string> = {
  cashback: 'cashback',
  reward: 'reward',
  interest: 'lending_interest',
  lending_interest: 'lending_interest',
  loan: 'loan',
  loan_fee: 'loan_fee',
  loan_repayment: 'loan_repayment',
  cost: 'cost',
  lost: 'lost',
  from_pool: 'from_pool',
  to_pool: 'to_pool',
  fix_balance: 'fix_balance',
  'fix balance': 'fix_balance',
  assimilation: 'assimilation',
  swap: 'swap',
  transfer: 'transfer',
  unrealized_minus: 'unrealized_minus',
  'unrealized minus from previous year': 'unrealized_minus',
  crypto_repayment: 'crypto_repayment',
}

export function parseKoinlyWalletsRow(
  row: Record<string, string>,
  walletMap: Map<string, number>,
): KoinlyWalletTransaction | null {
  const get = (key: string) => row[key] ?? row[key.toLowerCase()] ?? ''

  const dateRaw = get('Data').trim()
  if (!dateRaw) return null

  const type = get('Tipo').toLowerCase().trim() || 'transfer'
  const labelRaw = get('Etichetta').trim()
  const label = (LABEL_MAP[labelRaw.toLowerCase()] ?? labelRaw) || null

  const description = get('Descrizione').trim() || null
  const sentAmount = parseNum(get('Inviato_Amm'))
  const sentCurrency = get('Inviato_Val').trim() || null   // ← currency code in wallets format
  const receivedAmount = parseNum(get('Ricevuto_Amm'))
  const receivedCurrency = get('Ricevuto_Val').trim() || null
  const pnlRealized = parseNum(get('PnL_Realizzato'))
  const netValue = parseNum(get('Valore_Netto'))
  const txHash = get('Tx_Hash').trim() || null
  const koinlyId = get('Koinly_ID').trim() || null

  const walletSourceName = get('Wallet_Sorgente').trim() || null
  const walletDestName = get('Wallet_Destinazione').trim() || null

  // Resolve wallet ID: prefer source, fallback to dest
  const walletId = walletSourceName
    ? (walletMap.get(walletSourceName) ?? null)
    : (walletDestName ? (walletMap.get(walletDestName) ?? null) : null)

  return {
    externalId: koinlyId ?? txHash ?? undefined,
    date: normalizeDate(dateRaw),
    type,
    label,
    description,
    sentAmount: sentAmount ?? undefined,
    sentCurrency: sentCurrency ?? undefined,
    sentValueEur: undefined,           // not available in wallets CSV directly
    receivedAmount: receivedAmount ?? undefined,
    receivedCurrency: receivedCurrency ?? undefined,
    receivedValueEur: undefined,       // not available
    pnlRealized: pnlRealized ?? undefined,
    netValue: netValue ?? undefined,
    txHash: txHash ?? undefined,
    koinlyId: koinlyId ?? undefined,
    walletSourceName: walletSourceName ?? undefined,
    walletDestName: walletDestName ?? undefined,
    walletId: (walletId ?? undefined),
    source: 'koinly_import',
  }
}

function parseNum(v: string): number | null {
  if (!v) return null
  const n = parseFloat(v.replace(',', '.').replace(/[^\d.-]/g, ''))
  return isNaN(n) ? null : n
}

function normalizeDate(d: string): string {
  if (!d) return new Date().toISOString()
  const c = d.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(c)) return c
  const m = c.match(/^(\d{2})\/(\d{2})\/(\d{4})/)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return c
}
