// Public cache identities accept only calculator-supported options. Never execute
// arbitrary caller options as worker instructions or silently collapse variants.
export const VIEW_OPTIONS = Object.freeze({
  dashboard:['year','date'], portfolio:['date','wallet_id','includeSpam'], 'portfolio-by-wallet':['currency','date'],
  wallets:['all','archived'], 'wallet-detail':['id'], 'wallet-history':['id'], anomalies:[], 'transfer-match':['dismissed'],
  'chart-cashback':['year','wallet_id'], 'chart-rewards':['year','wallet_id'], 'chart-pnl':['year','wallet_id'],
  'pnl-history':['year','date','granularity','mode'], 'tax-report':['year','prevLoss','format','final','netting'],
  'tax-pdf':['year','prevLoss','final','netting'], 'tax-xlsx':['year'], prices:['symbols'], 'tx-columns':[], 'nexo-preview':[],
  'koinly-preview':[], 'admin-users':[], 'admin-stats':[], 'admin-rules':[],
})
export function validateOptions(view, params) {
  const allowed=VIEW_OPTIONS[view]
  if (!allowed) throw new TypeError('Vista non valida')
  if (params.toString().length>2048) throw new TypeError('Filtri troppo lunghi')
  const seen=new Set()
  for(const [key,value] of params) {
    if (!allowed.includes(key)||seen.has(key)) throw new TypeError('Filtro non supportato o duplicato')
    seen.add(key)
    if (['wallet_id','id'].includes(key)&&(!/^\d+$/.test(value)||Number(value)<1||Number(value)>2147483647)) throw new TypeError('ID wallet non valido')
    const yearMin=view==='dashboard'||view==='pnl-history'||view.startsWith('tax-')?2020:2000
    if (key==='year' && !(view==='pnl-history'&&value==='all') && (!/^\d{4}$/.test(value)||Number(value)<yearMin||Number(value)>2100)) throw new TypeError('Anno non valido')
    if(key==='date') {
      const full=/^\d{4}-\d{2}-\d{2}$/.test(value),month=view==='pnl-history'&&/^\d{4}-\d{2}$/.test(value)
      const date=full?value:`${value}-01`
      if ((!full&&!month)||Number(value.slice(0,4))<2000||Number(value.slice(0,4))>2100||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) throw new TypeError('Data non valida')
    }
    if(['includeSpam','all','archived','dismissed','final'].includes(key)&&!['0','1'].includes(value)) throw new TypeError('Opzione non valida')
    if(key==='netting'&&!['true','false'].includes(value)) throw new TypeError('Opzione non valida')
    if(key==='prevLoss'&&(!value.trim()||!Number.isFinite(Number(value))||Number(value)<0||Number(value)>1e12)) throw new TypeError('Minusvalenza non valida')
    if(key==='granularity'&&!['month','day','all'].includes(value)) throw new TypeError('Granularità non valida')
    if(key==='mode'&&!(view==='pnl-history'?['costbasis']:['dry-run','dryRun','preview']).includes(value)) throw new TypeError('Modalità non valida')
    if(key==='format'&&!['json','text','txt'].includes(value)) throw new TypeError('Formato non valido')
    if(key==='currency'&&(!value||value.length>128||/[\x00-\x1f]/.test(value))) throw new TypeError('Valuta non valida')
    if(key==='symbols'&&(value.length>1800||value.split(',').length>100||/[\x00-\x1f]/.test(value))) throw new TypeError('Simboli non validi')
    if(key==='cursor'&&(value.length>1600||!/^[a-zA-Z0-9_.=-]+$/.test(value))) throw new TypeError('Cursor non valido')
  }
  if(['wallet-detail','wallet-history','etherfi-preview'].includes(view)&&!params.has('id')) throw new TypeError('ID wallet richiesto')
  if(view==='portfolio-by-wallet'&&!params.has('currency')) throw new TypeError('Valuta richiesta')
}
