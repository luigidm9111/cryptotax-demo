import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { client, initDb } from './precompute-worker-db'
import { derivedBuilders } from './derived-response'
import { derivedIdentity } from './precompute-identity.mjs'
import { claimJob, failJob, publishGeneration, requestVariant, acquireSyncBarrier, renewSyncBarrier, releaseSyncBarrier, recoverStaleSyncBarriers, quarantineVariant, clearDirtyIfReady, retainFailedCycle, pruneVariants, stageOutput, JOB_LEASE_SECONDS, renewJobLease } from './precompute-store.mjs'
import { ownedLogicalMembers } from './logical-members.mjs'
import { runBackupTask } from './precompute-backup.mjs'
import { logicalPresentation } from './logical-presentation.mjs'
import { recordSyncEvent, sanitizeSyncError } from './sync-events.mjs'
// Import real calculator modules to register explicit tenant adapters. Public GET
// guards are never called, and no fake auth/session or runtime TS loader exists.
import '../app/api/dashboard/route'
import '../app/api/portfolio/route'
import '../app/api/portfolio/by-wallet/route'
import '../app/api/wallets/route'
import '../app/api/wallets/[id]/route'
import '../app/api/wallets/[id]/history/route'
import '../app/api/anomalies/route'
import '../app/api/transfer-match/route'
import '../app/api/pnl-history/route'
import '../app/api/charts/cashback-timeline/route'
import '../app/api/charts/rewards-timeline/route'
import '../app/api/charts/pnl-timeline/route'
import '../app/api/tax-report/route'
import '../app/api/tax-report/pdf/route'
import '../app/api/tax-report/xlsx/route'
import '../app/api/prices/route'
import '../app/api/transactions/route'
import '../app/api/transactions/fix-nexo-pro/route'
import '../app/api/admin/users/route'
import '../app/api/admin/stats/route'
import '../app/api/admin/install-rules/route'
import '../app/api/koinly-label-migration/route'

export async function seedVariants(userId: number, now = new Date()) {
  const year = now.toISOString().slice(0, 10).slice(0,4)
  const add = async(view: string, options: Record<string,string> = {}) => {
    try {await requestVariant(client,userId,derivedIdentity(view,new URLSearchParams(options),now),{bootstrap:true})}
    catch(error) {if(!(error instanceof TypeError)&&!(error instanceof Error&&error.message==='Variant quota')) throw error}
  }
  for (const view of ['dashboard','portfolio','wallets','anomalies','transfer-match','nexo-preview','tx-columns','prices']) await add(view)
  await add('wallets',{all:'1'})
  await add('wallets',{archived:'1'})
  await add('koinly-preview')
  const role=(await client.execute({sql:'SELECT role FROM users WHERE id=?',args:[userId]})).rows[0]?.[0]
  if(role==='admin') for(const view of ['admin-users','admin-stats','admin-rules']) await add(view)
  await add('transfer-match',{dismissed:'1'})
  for (const view of ['chart-cashback','chart-rewards','chart-pnl','tax-report','pnl-history']) await add(view,{year})
  const rawWallets = (await client.execute({sql:'SELECT id FROM wallets WHERE user_id=? AND (archived IS NULL OR archived=0)',args:[userId]})).rows
  const grouped=new Set<number>()
  for(const w of rawWallets) {
    const group=await ownedLogicalMembers(client,userId,Number(w[0]))
    if(group) grouped.add(group.id)
  }
  const wallets=[...grouped].map(id=>[id])
  for (const w of wallets) {
    const id = String(w[0])
    await add('wallet-detail',{id})
    await add('wallet-history',{id})
    await add('portfolio',{wallet_id:id,includeSpam:'1'})
    await add('portfolio',{wallet_id:id})
    for (const view of ['chart-cashback','chart-rewards','chart-pnl']) await add(view,{year,wallet_id:id})
  }
  // Finite annual entry views (not unlimited combinations of dates/options).
  const years = (await client.execute({sql:'SELECT DISTINCT substr(date,1,4) FROM transactions WHERE user_id=?',args:[userId]})).rows.map(r=>String(r[0])).filter(y=>/^20\d{2}$/.test(y)&&Number(y)>=2020)
  for (const y of [...new Set([...years,year])].sort().slice(-8)) {
    await add('dashboard',{year:y})
    await add('dashboard',{year:y,date:`${y}-01-01`})
    await add('dashboard',{year:y,date:`${y}-12-31`})
    await add('portfolio',{date:`${y}-01-01`})
    await add('portfolio',{date:`${y}-12-31`})
    await add('tax-report',{year:y})
    await add('pnl-history',{year:y})
    await add('pnl-history',{year:y,granularity:'month'})
    await add('pnl-history',{year:y,granularity:'day'})
    await add('pnl-history',{year:y,mode:'costbasis'})
    await add('tax-pdf',{year:y,netting:'false',final:'0'})
    await add('tax-pdf',{year:y,netting:'true',final:'0'})
    await add('tax-xlsx',{year:y})
    for(const view of ['chart-cashback','chart-rewards','chart-pnl']) {
      await add(view,{year:y})
      // Typical current/prior-year dashboard filters are bootstrapped; other
      // exact historical combinations remain demand-queued, not substituted.
      if(Number(y)>=Number(year)-1) for(const w of wallets) await add(view,{year:y,wallet_id:String(w[0])})
    }
  }
  const currencies=(await client.execute({sql:`SELECT currency FROM (
    SELECT t.received_currency AS currency FROM transactions t JOIN wallets w ON w.id=t.wallet_id WHERE w.user_id=? AND COALESCE(t.user_id,w.user_id)=?
    UNION SELECT t.sent_currency FROM transactions t JOIN wallets w ON w.id=t.wallet_id WHERE w.user_id=? AND COALESCE(t.user_id,w.user_id)=?
  ) WHERE currency IS NOT NULL AND length(currency)<=128 ORDER BY currency LIMIT 32`,args:[userId,userId,userId,userId]})).rows.map(r=>String(r[0]))
  for(const currency of currencies) await add('portfolio-by-wallet',{currency})
  if(currencies.length) await add('prices',{symbols:currencies.join(',')})
}

// Wirex Arc falls back to the slow public RPC when the indexer is down (~7 min measured): 120 s made every nightly cycle partial.
const WALLET_SYNC_TIMEOUT_MS = 900_000
const CORE_VIEWS = ['dashboard','tx-columns','portfolio','wallets']
function coreRank(view: string,key: string) {
  const rank=CORE_VIEWS.indexOf(view)
  return rank>=0&&key===derivedIdentity(view).key?rank:CORE_VIEWS.length
}

export async function buildTenant(userId: number, { debounce = 20, coreOnly = false, maxVariants = Infinity }: { debounce?: number; coreOnly?: boolean; maxVariants?: number } = {}) {
  const variantLimit=Number.isFinite(maxVariants)?Math.max(1,Math.floor(maxVariants)):Infinity
  let published=false,first=true,processed=0
  for (;;) {
    const token=randomUUID()
    if(!await claimJob(client,userId,token,{debounce:first?debounce:0})) return published
    first=false
    const leaseHeartbeat = setInterval(() => { void renewJobLease(client,userId,token).catch(()=>{}) },JOB_LEASE_SECONDS*250)
    leaseHeartbeat.unref()
    try {
      const revision=Number((await client.execute({sql:'SELECT revision FROM precompute_epochs WHERE user_id=?',args:[userId]})).rows[0][0])
      const requests=(await client.execute({sql:`SELECT r.cache_key,r.family,r.view,r.options FROM precompute_requests r
        LEFT JOIN precompute_outputs o ON o.user_id=r.user_id AND o.cache_key=r.cache_key
        WHERE r.user_id=? AND r.retry_at<=unixepoch() AND (o.revision IS NULL OR o.revision!=?) ORDER BY r.view,r.cache_key`,args:[userId,revision]})).rows
      // tax-report subito dopo le core: il ricalcolo completo dura quanto l'intervallo dell'autosync e l'ordine alfabetico non lo raggiungeva mai.
      const taxFirst=(v:unknown)=>String(v)==='tax-report'?0:1
      requests.sort((a,b)=>coreRank(String(a[2]),String(a[0]))-coreRank(String(b[2]),String(b[0]))||taxFirst(a[2])-taxFirst(b[2])||String(a[2]).localeCompare(String(b[2]))||String(a[0]).localeCompare(String(b[0])))
      const row=requests.find(r=>!coreOnly||coreRank(String(r[2]),String(r[0]))<CORE_VIEWS.length)
      if(!row) {
        await client.execute({sql:'UPDATE precompute_jobs SET lease_token=NULL,lease_until=0 WHERE user_id=? AND lease_token=?',args:[userId,token]})
        return published
      }
      const view=String(row[2])
      let inputValid=false,started=Date.now()
      const startedAt=new Date().toISOString()
      // Background generation noise is not surfaced as per-variant "started"
      // events; only outcomes (succeeded/failed) are recorded so the sync-events
      // page stays readable without the internal re-computation churn.
      console.log(JSON.stringify({event:'variant-start',view}))
      try {
        const options=JSON.parse(String(row[3]))
        const identity=derivedIdentity(view,new URLSearchParams(options))
        if(identity.key!==String(row[0])) throw new TypeError('Invalid queued identity')
        inputValid=true
        const response=await calculateVariant(view,userId,identity.options)
        if(response.status>=500) throw new Error(await walletSyncFailure(response))
        if(!await renewJobLease(client,userId,token)) throw new Error('Lost worker lease')
        await stageOutput(client,userId,token,{view,key:String(row[0]),family:String(row[1]),status:response.status,
          headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer()).toString('base64')})
        await client.execute({sql:'UPDATE precompute_requests SET failures=0,error_code=NULL WHERE user_id=? AND cache_key=?',args:[userId,String(row[0])]})
        const committed=await publishGeneration(client,userId,token,revision,[])
        if(!committed) {
          await recordSyncEvent(client,{userId,phase:'calcolo',status:'failed',source:'system',scope:'generation',view,startedAt,durationMs:Date.now()-started,error:'Pubblicazione annullata perché il lease o la revisione sono cambiati.'})
          await failJob(client,userId,token)
          return published
        }
        published=true
        await recordSyncEvent(client,{userId,phase:'calcolo',status:'succeeded',source:'system',scope:'generation',view,startedAt,durationMs:Date.now()-started})
        console.log(JSON.stringify({event:'variant-published',view,durationMs:Date.now()-started}))
      } catch (error) {
        await recordSyncEvent(client,{userId,phase:'calcolo',status:'failed',source:'system',scope:'generation',view,startedAt,durationMs:Date.now()-started,error:safeSyncFailure(error)})
        if(!await renewJobLease(client,userId,token)) {await failJob(client,userId,token);return published}
        await quarantineVariant(client,userId,String(row[0]),{permanent:!inputValid})
        await clearDirtyIfReady(client,userId,revision)
        await client.execute({sql:'UPDATE precompute_jobs SET lease_token=NULL,lease_until=0 WHERE user_id=? AND lease_token=?',args:[userId,token]})
        console.log(JSON.stringify({event:'variant-quarantined',view,durationMs:Date.now()-started}))
      }
    } catch {
      await failJob(client,userId,token)
      console.error('[precompute] generation failed; previous complete output retained')
      return published
    } finally {
      clearInterval(leaseHeartbeat)
    }
    processed++
    if(processed>=variantLimit) {
      await client.execute({sql:'UPDATE precompute_jobs SET lease_token=NULL,lease_until=0 WHERE user_id=? AND lease_token=?',args:[userId,token]})
      return published
    }
  }
}

function safeSyncFailure(value: unknown) {
  return sanitizeSyncError(value)
}
async function walletSyncFailure(response: Response) {
  let detail=''
  try {
    const body=await response.clone().json()
    const message=typeof body?.error==='string'?body.error:typeof body?.message==='string'?body.message:''
    if(message) detail=`: ${safeSyncFailure(message)}`
  } catch {}
  return `HTTP ${response.status}${detail}`
}

const NON_SYNCABLE = new Set(['nexo','nexo_pro','crypto_com','crypto_wallet','manual','starknet'])
export async function calculateVariant(view: string, userId: number, options: Record<string,string>) {
  derivedIdentity(view,new URLSearchParams(options))
  const builder = derivedBuilders.get(view)
  if (!builder) throw new Error('Unknown calculator view')
  return logicalPresentation(client,userId,view,await builder(new NextRequest(`http://localhost/worker?${new URLSearchParams(options)}`),userId))
}
export function closeWorker() { client.close() }

export async function dailyCycle({ now = new Date(), fetchImpl = fetch, balanceCapture = captureBalances } = {}) {
  const day = now.toISOString().slice(0, 13) // chiave del ciclo a 6 ore
  const state=(await client.execute({sql:'SELECT status,retry_at,attempts,failed_wallets FROM precompute_daily WHERE day=?',args:[day]})).rows[0]
  if(state && (['completed','cancelled'].includes(String(state[0]))||Number(state[1])>Date.now()/1000||Number(state[2])>=3)) return false
  let retryWalletIds:number[]=[]
  try { retryWalletIds=JSON.parse(String(state?.[3]??'[]')).filter((id:unknown)=>Number.isSafeInteger(Number(id))&&Number(id)>0).map(Number) } catch {}
  const retryingPartial=String(state?.[0]??'')==='partial'
  const token = randomUUID()
  if (!await acquireSyncBarrier(client,'full-sync',token)) return false
  const cycleStarted=Date.now()
  const cycleStartedAt=new Date().toISOString()
  let affectedUserIds:number[]=[]
  let currentPhase:'sync'|'balance'='sync'
  let syncStarted=cycleStarted
  let syncStartedAt=cycleStartedAt
  let balanceStarted=0
  let balanceStartedAt=''
  console.log(JSON.stringify({event:'precompute-progress',view:'daily-cycle',state:'start'}))
  let barrierLost=false
  const heartbeat = setInterval(() => { void renewSyncBarrier(client,'full-sync',token).then(owned=>{if(!owned)barrierLost=true}).catch(()=>{barrierLost=true}) },30_000)
  let failedWallet: {id:number;userId:number;name:string;chain:string}|null=null
  const walletFailures: {id:number;userId:number;name:string;chain:string;error:string}[] = []
  try {
    await client.execute({sql:`INSERT INTO precompute_daily(day,status,token,attempts) VALUES(?,'running',?,1) ON CONFLICT(day) DO UPDATE SET status='running',token=excluded.token,attempts=attempts+1`,args:[day,token]})
    const allWallets=(await client.execute("SELECT id,chain,user_id,name FROM wallets WHERE user_id IS NOT NULL AND address IS NOT NULL AND type='onchain' AND (archived IS NULL OR archived=0) ORDER BY user_id,id")).rows.filter(r=>!NON_SYNCABLE.has(String(r[1])))
    const wallets=retryWalletIds.length&&['partial','failed'].includes(String(state?.[0]))
      ? allWallets.filter(row=>retryWalletIds.includes(Number(row[0]))) : allWallets
    affectedUserIds=[...new Set(wallets.map(r=>Number(r[2])))]
    for(const userId of affectedUserIds) await recordSyncEvent(client,{userId,phase:'sync',status:'started',source:'daily',scope:'cycle',startedAt:syncStartedAt,runId:token})
    if (!process.env.CONTROL_PLANE_TOKEN) throw new Error('Missing control-plane configuration')
    const port = process.env.PORT ?? '3000'
    // Resilient per-wallet sync: a single failing wallet must not abort the
    // whole daily cycle. Failures are recorded as per-wallet events and the
    // cycle continues; the final status reflects any failures (partial).
    for (let i=0;i<wallets.length;i++) {
      const w=wallets[i],started=Date.now()
      failedWallet={id:Number(w[0]),chain:String(w[1]),userId:Number(w[2]),name:String(w[3])}
      console.log(JSON.stringify({event:'precompute-progress',view:'wallet-sync',state:'start',index:i+1,total:wallets.length}))
      try {
        const response = await fetchImpl(`http://127.0.0.1:${port}/api/wallets/${w[0]}/sync`,{
          method:'POST', headers:{'x-control-plane-token':process.env.CONTROL_PLANE_TOKEN,'x-precompute-cycle':token,'x-precompute-source':'daily'},signal:AbortSignal.timeout(WALLET_SYNC_TIMEOUT_MS)})
        if (!response.ok) throw new Error(await walletSyncFailure(response))
        console.log(JSON.stringify({event:'precompute-progress',view:'wallet-sync',state:'complete',index:i+1,total:wallets.length,durationMs:Date.now()-started}))
        failedWallet=null
      } catch (error) {
        const detail = safeSyncFailure(error)
        walletFailures.push({id:Number(w[0]),chain:String(w[1]),userId:Number(w[2]),name:String(w[3]),error:detail})
        await recordSyncEvent(client,{userId:Number(w[2]),phase:'sync',status:'failed',source:'daily',scope:'wallet',
          walletId:Number(w[0]),walletName:String(w[3]),chain:String(w[1]),startedAt:syncStartedAt,durationMs:Date.now()-started,error:detail})
        console.error(JSON.stringify({event:'precompute-progress',view:'wallet-sync',state:'failed',index:i+1,total:wallets.length,error:detail}))
      }
    }
    const allFailed=walletFailures.length>0&&walletFailures.length===wallets.length&&!retryingPartial
    const syncCycleStatus=allFailed?'failed':walletFailures.length?'partial':'succeeded'
    for(const userId of affectedUserIds) await recordSyncEvent(client,{userId,phase:'sync',status:syncCycleStatus,source:'daily',scope:'cycle',startedAt:syncStartedAt,runId:token,durationMs:Date.now()-syncStarted})
    if(barrierLost||!await renewSyncBarrier(client,'full-sync',token)) throw new Error('Lost full-cycle lease')
    currentPhase='balance'
    balanceStarted=Date.now()
    balanceStartedAt=new Date().toISOString()
    for(const userId of affectedUserIds) await recordSyncEvent(client,{userId,phase:'balance',status:'started',source:'daily',scope:'cycle',startedAt:balanceStartedAt,runId:token})
    console.log(JSON.stringify({event:'precompute-progress',view:'balance-capture',state:'start'}))
    await balanceCapture(token,null,'daily')
    for(const userId of affectedUserIds) await recordSyncEvent(client,{userId,phase:'balance',status:'succeeded',source:'daily',scope:'cycle',startedAt:balanceStartedAt,runId:token,durationMs:Date.now()-balanceStarted})
    console.log(JSON.stringify({event:'precompute-progress',view:'balance-capture',state:'complete'}))
    if(barrierLost||!await renewSyncBarrier(client,'full-sync',token)) throw new Error('Lost full-cycle lease')
    const dailyStatus = allFailed ? 'failed' : walletFailures.length ? 'partial' : 'completed'
    const failedWalletIds=walletFailures.map(wallet=>wallet.id)
    const failedUserIds=[...new Set(walletFailures.map(wallet=>wallet.userId))]
    const retryDelaySeconds=walletFailures.length?Math.min(3600,900*2**Number(state?.[2]??0)):0
    await client.batch([
      {sql:`UPDATE precompute_daily SET status=?,completed_at=?,retry_at=unixepoch()+?,failed_wallets=?,failed_user_ids=? WHERE day=? AND token=?`,args:[dailyStatus,new Date().toISOString(),retryDelaySeconds,JSON.stringify(failedWalletIds),JSON.stringify(failedUserIds),day,token]},
      {sql:'DELETE FROM precompute_failure_holds',args:[]},
      {sql:'UPDATE precompute_epochs SET dirty_at=1',args:[]},
      {sql:"DELETE FROM precompute_sync_barriers WHERE name='full-sync' AND token=?",args:[token]},
    ],'write')
    console.log(JSON.stringify({event:'precompute-progress',view:'daily-cycle',state:walletFailures.length?'partial':'complete',durationMs:Date.now()-cycleStarted,failedWallets:walletFailures.length}))
    return !allFailed
  } catch (error) {
    console.error(JSON.stringify({event:'precompute-progress',view:'daily-cycle',state:'failed',durationMs:Date.now()-cycleStarted,
      ...(failedWallet?{walletId:failedWallet.id,chain:failedWallet.chain}:{}),error:safeSyncFailure(error)}))
    const failedAt=currentPhase==='balance'?balanceStartedAt:syncStartedAt
    const phaseStarted=currentPhase==='balance'?balanceStarted:syncStarted
    const phaseStatus=currentPhase==='balance'&&(error as any)?.partial===true?'partial':'failed'
    for(const userId of affectedUserIds) await recordSyncEvent(client,{
      userId,phase:currentPhase,status:phaseStatus,source:'daily',scope:'cycle',startedAt:failedAt,runId:token,durationMs:Date.now()-phaseStarted,
      ...(failedWallet?.userId===userId?{walletId:failedWallet.id,walletName:failedWallet.name,chain:failedWallet.chain}:{}),
      error:safeSyncFailure(error),
    })
    const retryDelaySeconds=Math.min(3600,900*2**Number(state?.[2]??0))
    await client.execute({sql:"UPDATE precompute_daily SET status='failed',retry_at=unixepoch()+?,failed_wallets=?,failed_user_ids=? WHERE day=? AND token=?",args:[retryDelaySeconds,JSON.stringify(walletFailures.map(wallet=>wallet.id)),JSON.stringify([...new Set(walletFailures.map(wallet=>wallet.userId))]),day,token]})
    await retainFailedCycle(client)
    return false
  } finally {
    clearInterval(heartbeat)
    await releaseSyncBarrier(client,'full-sync',token)
  }
}

async function captureBalances(token: string, userId: number | null = null, source: 'daily' | 'manual' | 'system' = 'system') {
  const file = path.join(__dirname,'precompute-balances.mjs')
  await new Promise<void>((resolve,reject)=>{
    const child = spawn(process.execPath,['--max-old-space-size=96',file],{cwd:process.cwd(),env:{...process.env,PRECOMPUTE_CYCLE_TOKEN:token,PRECOMPUTE_PROCESS:'1',PRECOMPUTE_SKIP_OPS:'1',PRECOMPUTE_SYNC_SOURCE:source,...(userId == null ? {} : {PRECOMPUTE_BALANCE_USER_ID:String(userId)})},stdio:['ignore','inherit','inherit']})
    const timeout=setTimeout(()=>child.kill('SIGKILL'),1200_000)
    child.once('exit',()=>clearTimeout(timeout))
    child.once('error',reject)
    child.once('exit',code=>{
      if(code===0) resolve()
      else if(code===2) reject(Object.assign(new Error('Balance capture partial; see per-wallet sync events'),{partial:true}))
      else reject(new Error('Balance capture failed'))
    })
  })
}

export async function runSyncTask({ fetchImpl = fetch, balanceCapture = captureBalances } = {}) {
  const task = (await client.execute("SELECT task_id,user_id,wallet_ids,results FROM precompute_sync_tasks WHERE status IN ('queued','running','failed') AND attempts<3 AND retry_at<=unixepoch() ORDER BY started_at LIMIT 1")).rows[0]
  if (!task) return false
  const taskId = String(task[0]), userId = task[1] == null ? null : Number(task[1]), token = randomUUID()
  if (!await acquireSyncBarrier(client,'full-sync',token)) return false
  const taskStarted=Date.now()
  const cycleStartedAt=new Date().toISOString()
  let affectedUserIds:number[]=[]
  let currentPhase:'sync'|'balance'='sync'
  let syncStarted=taskStarted
  let syncStartedAt=cycleStartedAt
  let balanceStarted=0
  let balanceStartedAt=''
  let failedWallet:{id:number;userId:number;name:string;chain:string}|null=null
  console.log(JSON.stringify({event:'precompute-progress',view:'manual-sync',state:'start'}))
  let barrierLost=false
  const heartbeat=setInterval(()=>{void renewSyncBarrier(client,'full-sync',token).then(owned=>{if(!owned)barrierLost=true}).catch(()=>{barrierLost=true})},30_000)
  try {
    await client.execute({sql:"UPDATE precompute_sync_tasks SET status='running',lease_token=?,attempts=attempts+1 WHERE task_id=?",args:[token,taskId]})
    const selectedIds=task[2]==null?null:JSON.parse(String(task[2])) as number[]
    const wallets:any[] = (await client.execute({sql:`SELECT id,chain,name,user_id FROM wallets WHERE user_id IS NOT NULL AND address IS NOT NULL AND type='onchain' AND (archived IS NULL OR archived=0) ${userId == null ? '' : 'AND user_id=?'} ORDER BY id`,args:userId == null ? [] : [userId]})).rows.filter(r=>!NON_SYNCABLE.has(String(r[1]))&&(!selectedIds||selectedIds.includes(Number(r[0]))))
    affectedUserIds=[...new Set(wallets.map(r=>Number(r[3])))]
    for(const tenantId of affectedUserIds) await recordSyncEvent(client,{userId:tenantId,phase:'sync',status:'started',source:'manual',scope:'cycle',startedAt:syncStartedAt,runId:token})
    if (!process.env.CONTROL_PLANE_TOKEN) throw new Error('Missing control-plane configuration')
    let prior: Record<string,{newTx:number;error?:string}> = {}
    try { prior=JSON.parse(String(task[3]||'{}')) } catch {}
    const results: Record<string,{newTx:number;error?:string}> = Object.fromEntries(Object.entries(prior).filter(([id,result])=>!result.error&&wallets.some(w=>String(w[0])===id)))
    let walletFailures=0
    for (let i=0;i<wallets.length;i++) {
      const w=wallets[i],started=Date.now()
      if (results[String(w[0])]&&!results[String(w[0])].error) continue
      failedWallet={id:Number(w[0]),chain:String(w[1]),name:String(w[2]),userId:Number(w[3])}
      console.log(JSON.stringify({event:'precompute-progress',view:'manual-sync',state:'wallet-start',index:i+1,total:wallets.length}))
      try {
        const response = await fetchImpl(`http://127.0.0.1:${process.env.PORT ?? '3000'}/api/wallets/${w[0]}/sync`,{method:'POST',headers:{'x-control-plane-token':process.env.CONTROL_PLANE_TOKEN,'x-precompute-cycle':token,'x-precompute-source':'manual'},signal:AbortSignal.timeout(WALLET_SYNC_TIMEOUT_MS)})
        if (!response.ok) throw new Error(await walletSyncFailure(response))
        const value = await response.json()
        results[String(w[0])]={newTx:Number(value.inserted ?? value.newTx ?? 0)}
      } catch(error) {
        walletFailures++
        results[String(w[0])]={newTx:0,error:safeSyncFailure(error)}
        await recordSyncEvent(client,{userId:Number(w[3]),walletId:Number(w[0]),walletName:String(w[2]),chain:String(w[1]),phase:'sync',status:'failed',source:'manual',scope:'wallet',runId:token,error:safeSyncFailure(error),durationMs:Date.now()-started})
      }
      if(barrierLost||!await renewSyncBarrier(client,'full-sync',token)) throw new Error('Lost full-cycle lease')
      await client.execute({sql:'UPDATE precompute_sync_tasks SET completed=?,results=? WHERE task_id=? AND lease_token=?',args:[Object.keys(results).length,JSON.stringify(results),taskId,token]})
      console.log(JSON.stringify({event:'precompute-progress',view:'manual-sync',state:'wallet-complete',index:i+1,total:wallets.length,durationMs:Date.now()-started}))
      failedWallet=null
    }
    if (walletFailures) throw new Error(`${walletFailures} wallet sync failures; remaining wallets processed`)
    for(const tenantId of affectedUserIds) await recordSyncEvent(client,{userId:tenantId,phase:'sync',status:'succeeded',source:'manual',scope:'cycle',startedAt:syncStartedAt,runId:token,durationMs:Date.now()-syncStarted,summary:{inserted:Object.values(results).reduce((sum,result)=>sum+result.newTx,0)}})
    currentPhase='balance'
    balanceStarted=Date.now()
    balanceStartedAt=new Date().toISOString()
    for(const tenantId of affectedUserIds) await recordSyncEvent(client,{userId:tenantId,phase:'balance',status:'started',source:'manual',scope:'cycle',startedAt:balanceStartedAt,runId:token})
    await balanceCapture(token,userId,'manual')
    for(const tenantId of affectedUserIds) await recordSyncEvent(client,{userId:tenantId,phase:'balance',status:'succeeded',source:'manual',scope:'cycle',startedAt:balanceStartedAt,runId:token,durationMs:Date.now()-balanceStarted})
    if(barrierLost||!await renewSyncBarrier(client,'full-sync',token)) throw new Error('Lost full-cycle lease')
    await client.execute({sql:"UPDATE precompute_sync_tasks SET status='done',completed_at=? WHERE task_id=? AND lease_token=?",args:[new Date().toISOString(),taskId,token]})
    if(!selectedIds) await client.execute({sql:`DELETE FROM precompute_failure_holds ${userId==null?'':'WHERE user_id=?'}`,args:userId==null?[]:[userId]})
    await client.execute({sql:`UPDATE precompute_epochs SET dirty_at=1 ${userId == null ? '' : 'WHERE user_id=?'}`,args:userId == null ? [] : [userId]})
    console.log(JSON.stringify({event:'precompute-progress',view:'manual-sync',state:'complete',durationMs:Date.now()-taskStarted}))
    return true
  } catch (error) {
    console.error(JSON.stringify({event:'precompute-progress',view:'manual-sync',state:'failed',durationMs:Date.now()-taskStarted,error:safeSyncFailure(error)}))
    const failedAt=currentPhase==='balance'?balanceStartedAt:syncStartedAt
    const phaseStarted=currentPhase==='balance'?balanceStarted:syncStarted
    const phaseStatus=currentPhase==='balance'&&(error as any)?.partial===true?'partial':'failed'
    for(const tenantId of affectedUserIds) await recordSyncEvent(client,{
      userId:tenantId,phase:currentPhase,status:phaseStatus,source:'manual',scope:'cycle',startedAt:failedAt,runId:token,durationMs:Date.now()-phaseStarted,
      ...(failedWallet?.userId===tenantId?{walletId:failedWallet.id,walletName:failedWallet.name,chain:failedWallet.chain}:{}),
      error:safeSyncFailure(error),
    })
    // Partial balances (missing prices) are not cured by re-running the whole ledger sync: no automatic retry.
    // Real failures back off 15 min, 30 min instead of hammering every minute.
    await client.execute({sql:"UPDATE precompute_sync_tasks SET status='failed',attempts=CASE WHEN ? THEN 3 ELSE attempts END,retry_at=unixepoch()+min(3600,900*(1<<(attempts-1))) WHERE task_id=? AND lease_token=?",args:[(error as any)?.partial===true?1:0,taskId,token]})
    await retainFailedCycle(client,userId)
    return false
  } finally { clearInterval(heartbeat);await releaseSyncBarrier(client,'full-sync',token) }
}

export async function runOnce({ seed = true, debounce = 20, coreOnly = false, maxVariants = Infinity } = {}) {
  await initDb()
  if(await recoverStaleSyncBarriers(client)) console.warn(JSON.stringify({event:'precompute-progress',view:'sync-lease',state:'recovered'}))
  const abandoned=await client.execute(`UPDATE precompute_daily SET status='failed',attempts=1,retry_at=unixepoch()+60 WHERE status='running'
    AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers b WHERE b.token=precompute_daily.token AND b.expires_at>unixepoch())`)
  const abandonedTasks=await client.execute(`UPDATE precompute_sync_tasks SET status='failed',retry_at=unixepoch()+60 WHERE status='running'
    AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers b WHERE b.token=precompute_sync_tasks.lease_token AND b.expires_at>unixepoch())`)
  if(abandoned.rowsAffected||abandonedTasks.rowsAffected) await retainFailedCycle(client)
  if(!coreOnly) await runBackupTask(client,process.env.PRECOMPUTE_DB_URL??process.env.DATABASE_URL??'file:./crypto-tax.db')
  const users = (await client.execute('SELECT id FROM users ORDER BY id')).rows
  let published = 0
  for (const u of users) {
    const userId = Number(u[0])
    await pruneVariants(client,userId)
    await client.execute({sql:'UPDATE precompute_epochs SET dirty_at=1 WHERE user_id=? AND dirty_at=0 AND EXISTS(SELECT 1 FROM precompute_requests WHERE user_id=? AND error_code IS NOT NULL AND retry_at<=unixepoch())',args:[userId,userId]})
    if (seed) await seedVariants(userId)
    if (await buildTenant(userId,{debounce,coreOnly,maxVariants})) published++
  }
  return { published }
}

async function coreBootstrapReady() {
  const users=(await client.execute('SELECT id FROM users')).rows
  for(const user of users) for(const view of CORE_VIEWS) {
    const identity=derivedIdentity(view)
    if((await client.execute({sql:`SELECT 1 FROM precompute_requests r JOIN precompute_epochs e ON e.user_id=r.user_id
      LEFT JOIN precompute_outputs o ON o.user_id=r.user_id AND o.cache_key=r.cache_key
      WHERE r.user_id=? AND r.cache_key=? AND r.retry_at<=unixepoch() AND (o.revision IS NULL OR o.revision!=e.revision) LIMIT 1`,args:[Number(user[0]),identity.key]})).rows.length) return false
  }
  return true
}

async function main() {
  await initDb()
  if (process.argv.includes('--once')) {
    console.log(JSON.stringify(await runOnce({seed:!process.argv.includes('--requested-only'),debounce:process.argv.includes('--immediate')?0:10,coreOnly:process.argv.includes('--core-only')})))
    client.close()
    return
  }
  let stopping = false
  process.on('SIGTERM',()=>{stopping=true})
  process.on('SIGINT',()=>{stopping=true})
  let retryDailyAt = 0,bootstrapped = false
  while (!stopping) {
    if(!bootstrapped) {
      await runOnce({debounce:0,coreOnly:true})
      bootstrapped=await coreBootstrapReady()
      console.log(JSON.stringify({event:'precompute-bootstrap',state:bootstrapped?'ready':'waiting'}))
    }
    if (Date.now()>=retryDailyAt) { // ogni 6 ore: la chiave a slot deduplica il ciclo
      if (!await dailyCycle()) retryDailyAt=Date.now()+15*60_000
      else await runOnce({debounce:0,coreOnly:true,maxVariants:1})
    }
    await runSyncTask()
    console.log(JSON.stringify(await runOnce({maxVariants:1})))
    await new Promise(resolve=>setTimeout(resolve,5000))
  }
  client.close()
}
if (require.main === module) main().catch(error=>{console.error('[precompute] startup failed; verify native SQLite/runtime configuration',safeSyncFailure(error));process.exitCode=1})
