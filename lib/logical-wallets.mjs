import { walletChainIdentity } from './wallet-chain-identity.mjs'
const CHAIN_NAMES = { eth:'Ethereum',ethereum:'Ethereum',xdai:'Gnosis',gnosis:'Gnosis',bsc:'BNB Chain',wirex_arc:'Arc',crypto_com:'Crypto.com' }
export function logicalWalletName(wallet) {
  let name = String(wallet.name ?? '')
  const chain = String(wallet.chain ?? '').trim()
  const labels = [...new Set([chain,CHAIN_NAMES[chain.toLowerCase()]].filter(Boolean))]
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
    name = name.replace(new RegExp(`(?:\\s*[·|/–—-]\\s*|\\s+|\\s*\\()${escaped}\\)?$`,'i'),'').trim()
  }
  if (/^ether\.?fi$/i.test(name)) return 'Etherfi'
  return name || String(wallet.name ?? '')
}
export function logicalWalletKey(wallet, tenant) {
  // Identity, NEVER a display name. Do not merge exchange accounts/no-address
  // wallets, or the same address belonging to different tenants/types.
  const identity=walletChainIdentity(wallet.chain,wallet.address)
  const type=String(wallet.type??'').toLowerCase()
  return JSON.stringify([wallet.user_id ?? wallet.userId ?? tenant,type,identity.address&&type==='onchain'?[identity.family,identity.address]:`id:${wallet.id}`])
}
export function groupWalletCards(wallets, tenant) {
  const groups = new Map()
  for (const w of wallets) {
    const key = logicalWalletKey(w,tenant)
    let g = groups.get(key)
    if (!g) {
      g = { ...w, logicalId:key, name:logicalWalletName(w), memberIds:[], chains:[], valueEur:0, txCount:0, cashbackYtdEur:0, rewardsYtdEur:0, earnEur:0, loansEur:0, verifiedLiquidRewardsYtdEur:0 }
      groups.set(key,g)
    }
    g.memberIds.push(w.id)
    if (!g.chains.includes(w.chain)) g.chains.push(w.chain)
    g.id = Math.min(g.id,w.id)
    for (const field of ['valueEur','txCount','cashbackYtdEur','rewardsYtdEur','earnEur','loansEur','verifiedLiquidRewardsYtdEur']) g[field] += Number(w[field] ?? 0)
    // A partial/unknown chain is not silently labelled fully verified.
    g.valuationIncomplete ||= w.valuationIncomplete
    g.earnAccrualUnknown ||= w.earnAccrualUnknown
    g.balanceUnavailable ||= w.balanceUnavailable && w.balanceIssue !== 'duplicate_wallet_address'
  }
  return [...groups.values()].sort((a,b)=>b.valueEur-a.valueEur)
}
export function groupWalletSeries(series, wallets, tenant) {
  const owned = new Map(wallets.map(w=>[Number(w.id),w]))
  const groups = new Map()
  for (const line of series) {
    const w = owned.get(Number(line.walletId))
    if (!w) continue // no cross-tenant/unowned persisted-source leakage
    const key = logicalWalletKey(w,tenant)
    let g = groups.get(key)
    if (!g) { g={...line,walletId:Number(w.id),name:logicalWalletName(w),logicalId:key,seriesKey:key,memberIds:[],monthly:[],total:0}; groups.set(key,g) }
    g.walletId=Math.min(g.walletId,Number(w.id)); g.memberIds.push(Number(w.id)); g.total+=Number(line.total)
    for (const point of line.monthly) {
      let m=g.monthly.find(p=>p.month===point.month)
      if (!m) { m={month:point.month,eur:0};g.monthly.push(m) }
      m.eur+=Number(point.eur)
    }
  }
  return [...groups.values()].sort((a,b)=>b.total-a.total)
}
export function timelineChartData(data) {
  const months=['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic']
  let total=0
  const accumulated=new Map()
  return Array.from({length:data.currentMonth},(_,i)=>{
    const month=i+1, point={mese:months[i]}
    total+=data.monthly.find(p=>p.month===month)?.totalEur ?? 0
    point.Totale=Math.round(total*100)/100
    for (const w of data.perWallet) {
      const key=w.seriesKey
      const value=(accumulated.get(key)??0)+(w.monthly.find(p=>p.month===month)?.eur ?? 0)
      accumulated.set(key,value);point[key]=Math.round(value*100)/100
    }
    return point
  })
}
