import { walletChainIdentity } from './wallet-chain-identity.mjs'
export const BLOCKSCOUT_CURRENT_BALANCE_CHAINS = Object.freeze([
  'eth', 'ethereum', 'xdai', 'gnosis', 'base', 'scroll', 'polygon', 'arbitrum', 'optimism',
])

export const AUTHORITATIVE_CURRENT_BALANCE_CHAINS = Object.freeze([
  ...BLOCKSCOUT_CURRENT_BALANCE_CHAINS,
  'solana',
  'vechain',
  'cronos',
  'plasma',
])

export const FORMALLY_UNSUPPORTED_CURRENT_BALANCE_CHAINS = Object.freeze([
  // Fixed token allowlists cannot prove complete Starknet wallet inventory.
  'starknet',
])

export function expectedAuthoritativeWalletIds(wallets, { plasmaEnabled }) {
  const candidates = activeSupportedWallets(wallets, { plasmaEnabled })
  const canonicalIds = canonicalWalletIds(candidates)

  return candidates
    .filter(wallet => Number(wallet.id) === canonicalIds.get(walletIdentity(wallet)))
    .map(wallet => Number(wallet.id))
    .sort((a, b) => a - b)
}

// Custodial wallets with no transaction-derived or read-only balance source
// are current-balance-conditional.
export function expectedConditionalWalletIds(wallets) {
  return wallets
    .filter(wallet => Number(wallet.archived ?? 0) === 0)
    .filter(wallet => String(wallet.type).toLowerCase() === 'custodial_partial')
    .map(wallet => Number(wallet.id))
    .sort((a, b) => a - b)
}

export function expectedUnavailableWalletIds(wallets, { plasmaEnabled }) {
  const unsupportedChains = new Set(FORMALLY_UNSUPPORTED_CURRENT_BALANCE_CHAINS)
  const supportedChains = new Set(AUTHORITATIVE_CURRENT_BALANCE_CHAINS)
  const allActive = wallets.filter(isActiveOnchainWallet)
  const canonicalIds = canonicalWalletIds(allActive)
  const active = allActive.filter(wallet => Number(wallet.id) === canonicalIds.get(walletIdentity(wallet)))

  const onchainUnavailable = active.filter(wallet => {
    const chain = String(wallet.chain).toLowerCase()
    if (unsupportedChains.has(chain) || !supportedChains.has(chain)) return true
    return chain === 'plasma' && !plasmaEnabled
  }).map(wallet => Number(wallet.id))
  return [...new Set(onchainUnavailable)].sort((a, b) => a - b)
}

function isActiveOnchainWallet(wallet) {
  return String(wallet.type).toLowerCase() === 'onchain'
    && Boolean(String(wallet.address ?? '').trim())
    && Number(wallet.archived ?? 0) === 0
}

function activeSupportedWallets(wallets, { plasmaEnabled }) {
  const supportedChains = new Set(AUTHORITATIVE_CURRENT_BALANCE_CHAINS)
  return wallets.filter(wallet => {
    if (!isActiveOnchainWallet(wallet)) return false
    const chain = String(wallet.chain ?? '').toLowerCase()
    if (!supportedChains.has(chain)) return false
    if (chain === 'plasma' && !plasmaEnabled) return false
    return true
  })
}

function walletIdentity(wallet) {
  return `${String(wallet.chain).toLowerCase()}\0${walletChainIdentity(wallet.chain,wallet.address).address}`
}

function canonicalWalletIds(wallets) {
  const ids = new Map()
  for (const wallet of wallets) {
    const key = walletIdentity(wallet)
    const id = Number(wallet.id)
    ids.set(key, Math.min(ids.get(key) ?? id, id))
  }
  return ids
}
