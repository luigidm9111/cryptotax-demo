import { logicalWalletKey,logicalWalletName } from './logical-wallets.mjs'
// Presentation-only adapter. Diagnostic classifications and raw IDs used by
// edits are retained; financial candidate selection remains in the originals.
export async function logicalPresentation(client,userId,view,response) {
  if(!response.ok||!response.headers.get('content-type')?.includes('application/json')||['wallets','wallet-detail','prices','tx-columns','admin-users','admin-stats','admin-coca','admin-rules'].includes(view)) return response
  const rows=(await client.execute({sql:'SELECT id,name,address,chain,type,archived FROM wallets WHERE user_id=? ORDER BY id',args:[userId]})).rows
  const wallets=rows.map(r=>({id:Number(r[0]),name:String(r[1]),address:r[2],chain:String(r[3]),type:String(r[4]),archived:Number(r[5]??0)}))
  const byId=new Map(wallets.map(w=>[w.id,w])),byName=new Map(),groups=new Map()
  for(const wallet of wallets) {
    byName.set(wallet.name,logicalWalletName(wallet))
    const key=logicalWalletKey(wallet,userId)
    if(!groups.has(key)) groups.set(key,[])
    groups.get(key).push(wallet)
  }
  const payload=await response.json()
  const mergeBalances=input=> {
    const merged=new Map()
    for(const row of input??[]) {
      const wallet=byId.get(Number(row.wallet_id))
      if(!wallet) continue
      const key=logicalWalletKey(wallet,userId),members=groups.get(key),active=members.filter(w=>!w.archived)
      const id=Math.min(...(active.length?active:members).map(w=>w.id))
      let group=merged.get(key)
      if(!group) {group={...row,wallet_id:id,name:logicalWalletName(wallet),chain:members.length>1?'multi':row.chain,memberIds:members.map(w=>w.id),diagnosticMemberIds:[],holdings:[],totalEur:0};merged.set(key,group)}
      group.diagnosticMemberIds.push(row.wallet_id);group.totalEur+=row.totalEur
      for(const holding of row.holdings) {
        let h=group.holdings.find(v=>v.currency===holding.currency)
        if(!h) {h={...holding,qty:0,valueEur:0};group.holdings.push(h)}
        h.qty+=holding.qty;h.valueEur+=holding.valueEur
        if(h.qty) h.lastPrice=h.valueEur/h.qty
      }
    }
    return [...merged.values()]
  }
  const diagnostics=view==='anomalies'?payload:view==='dashboard'?payload.anomalies:null
  if(diagnostics) {
    diagnostics.walletBalances=mergeBalances(diagnostics.walletBalances)
    diagnostics.suspectWallets=mergeBalances(diagnostics.suspectWallets)
    for(const [field,valueField,nameField] of [['poolSpend','totalSpent','walletName'],['unknownPriceHoldings','qty','wallet']]) {
      const merged=new Map()
      for(const row of diagnostics[field]??[]) {
        const wallet=byId.get(Number(row.walletId))
        if(!wallet) continue
        const key=JSON.stringify([logicalWalletKey(wallet,userId),row.currency])
        let group=merged.get(key)
        if(!group) {group={...row,[nameField]:logicalWalletName(wallet),[valueField]:0,memberIds:[]};merged.set(key,group)}
        group[valueField]+=row[valueField];group.memberIds.push(row.walletId)
        group.walletId=Math.min(...group.memberIds)
      }
      diagnostics[field]=[...merged.values()]
    }
  }
  const names=new Set(['walletName','walletSrc','walletDst','walletSourceName','walletDestName','sendWallet','recvWallet','wallet'])
  function clean(value) {
    if(!value||typeof value!=='object') return
    for(const [key,item] of Object.entries(value)) {
      if(names.has(key)&&typeof item==='string'&&byName.has(item)) value[key]=byName.get(item)
      else clean(item)
    }
  }
  clean(payload)
  return new Response(JSON.stringify(payload),{status:response.status,headers:response.headers})
}
