export function requiresAuthoritativeCurrentBalance({ chain, type }) {
  const normalizedType = String(type || '').toLowerCase()
  return normalizedType === 'onchain'
    || normalizedType === 'custodial_partial'
}

// Imported movements remain historical evidence, not a current-balance source
// for wallets whose inventory can change outside the imported ledger.
export function supportsTransactionDerivedBalance(_wallet = {}) {
  return true
}

export function resolveWalletBaseValue({ chain, type, snapshotValue, transactionValue, transactionAvailable = Number(transactionValue) !== 0 }) {
  if (snapshotValue != null) {
    const valueEur = Number(snapshotValue)
    return {
      valueEur,
      unavailable: false,
      source: 'live',
      issue: null,
    }
  }
  if (requiresAuthoritativeCurrentBalance({ chain, type })) {
    return {
      valueEur: 0,
      unavailable: true,
      source: 'unavailable',
      issue: 'live_balance_unavailable',
    }
  }
  if (!transactionAvailable) {
    return { valueEur: 0, unavailable: true, source: 'unavailable', issue: 'no_imported_transactions' }
  }
  return {
    valueEur: Number(transactionValue) || 0,
    unavailable: false,
    source: 'import',
    issue: null,
  }
}

export function classifyBalanceSource({ baseSource, chain, type, hasOfficialCsv = false }) {
  const isNexoCustodial = ['nexo', 'nexo_pro'].includes(String(chain || '').toLowerCase())
    && String(type || '').toLowerCase() === 'exchange'
  return baseSource === 'import' && isNexoCustodial && hasOfficialCsv
    ? 'csv_import'
    : baseSource
}

/** @param {{ balanceSource?: string, balanceUnavailable?: boolean, chain?: string }} wallet */
export function shouldShowImportFallback(wallet) {
  const { balanceSource, balanceUnavailable, chain } = wallet ?? {}
  const normalizedChain = String(chain || '').trim().toLowerCase().replace(/[ -]/g, '_')
  return balanceSource === 'import'
    && !balanceUnavailable
    && !['nexo', 'nexo_pro'].includes(normalizedChain)
}

export function resolveCurrentHoldings({ holdings, chain: _chain, type: _type }) {
  return holdings
}
