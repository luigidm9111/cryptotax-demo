import { logicalWalletKey } from './logical-wallets.mjs'
import { walletChainIdentity } from './wallet-chain-identity.mjs'
// Indexed owned wallet metadata only; safe in GET and in the worker. Never trusts
// caller member IDs or a display name. No cross-address grouping is guessed.
export async function ownedLogicalMembers(client,userId,selectedId) {
  const rows=(await client.execute({sql:'SELECT id,name,address,chain,type,user_id,archived FROM wallets WHERE user_id=? ORDER BY id',args:[userId]})).rows
  const wallets=rows.map(r=>({id:Number(r[0]),name:String(r[1]),address:r[2],chain:String(r[3]),type:String(r[4]),user_id:Number(r[5]),archived:Number(r[6]??0)}))
  const selected=wallets.find(w=>w.id===Number(selectedId))
  if(!selected) return null
  const key=logicalWalletKey(selected,userId)
  const members=wallets.filter(w=>logicalWalletKey(w,userId)===key)
  const active=members.filter(w=>!w.archived)
  // Existing per-chain canonicalization/dedup operates on the lowest active ID.
  const chains=new Map()
  for(const w of active.length?active:members) {
    const a=walletChainIdentity(w.chain,w.address)
    const chainKey=JSON.stringify([w.chain.toLowerCase(),a.address,w.type])
    if(!chains.has(chainKey)) chains.set(chainKey,w)
  }
  return {key,id:Math.min(...(active.length?active:members).map(w=>w.id)),members,ids:members.map(w=>w.id),canonical:[...chains.values()]}
}
