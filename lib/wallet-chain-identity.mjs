// Chain identity rules: EVM addresses are case-insensitive; Solana, Bitcoin,
// Stellar and other non-EVM identities are not lowercased or merged cross-chain.
const EVM=new Set(['eth','ethereum','xdai','gnosis','base','optimism','arbitrum','polygon','scroll','bsc','bnb','avalanche','fantom','cronos','celo','plasma','linea','vechain','wirex_arc'])
export function walletChainIdentity(chain,address) {
  const normalizedChain=String(chain??'').toLowerCase()
  const canonicalChain=normalizedChain==='eth'?'ethereum':normalizedChain==='xdai'?'gnosis':normalizedChain
  const value=String(address??'').trim()
  return {chain:canonicalChain,address:EVM.has(canonicalChain)?value.toLowerCase():value,family:EVM.has(canonicalChain)?'evm':canonicalChain}
}
export function walletAddressSql(alias) {
  if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias)) throw new TypeError('Invalid internal SQL alias')
  return `(CASE WHEN lower(${alias}.chain) IN (${[...EVM].map(chain=>`'${chain}'`).join(',')}) THEN lower(${alias}.address) ELSE ${alias}.address END)`
}
export function chainAwareWalletSql(sql) {
  // Rewrite only aliases bound to wallets; never token/protocol addresses.
  const aliases=new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+wallets\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)/gi)].map(m=>m[1]))
  return sql.replace(/\blower\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\.address\s*\)/gi,(expression,alias)=>aliases.has(alias)?walletAddressSql(alias):expression)
}
