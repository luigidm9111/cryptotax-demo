const BLOCKSCOUT_HOSTS = Object.freeze({
  scroll: 'scroll.blockscout.com',
  optimism: 'explorer.optimism.io',
  arbitrum: 'arbitrum.blockscout.com',
  base: 'base.blockscout.com',
  gnosis: 'gnosis.blockscout.com',
})

export function blockscoutHostForChain(chain) {
  return BLOCKSCOUT_HOSTS[String(chain || '').toLowerCase()] ?? null
}

export function shouldRunBlockscoutFallback({ chain, inserted }) {
  return Number(inserted) === 0 && blockscoutHostForChain(chain) !== null
}

export function legacyBlockscoutHashIdentity(txHash, symbol) {
  return `${String(txHash || '')}|${String(symbol || '').toUpperCase()}`
}

export function blockscoutTransferIdentity(transfer) {
  const token = transfer?.token || {}
  const total = transfer?.total || {}
  const txHash = String(transfer?.transaction_hash || '').toLowerCase()
  const logIndex = transfer?.log_index ?? 'no-log-index'
  const tokenId = transfer?.token_id ?? total?.token_id ?? 'fungible'
  const contract = String(token?.address_hash || token?.address || '').toLowerCase()
  const symbol = String(token?.symbol || 'UNKNOWN').toUpperCase()
  return `${txHash}|${logIndex}|${contract}|${symbol}|${tokenId}`
}
