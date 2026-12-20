import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { getSyncActor } from '@/lib/sync-auth'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'

initDb()

/** Durable tasks are executed exclusively by the independent compiled worker. */


const NON_SYNCABLE = new Set(['nexo', 'nexo_pro', 'crypto_com', 'crypto_wallet', 'manual', 'starknet'])

interface SyncTaskState {
  status: 'running' | 'done'
  total: number
  completed: number
  results: Record<number, { newTx: number; error?: string }>
  errors: string[]
  walletNames: string[]
  startedAt: string
  completedAt?: string
}

/** Based on the hardcoded port next start uses by default. */
function localUrl() {
  const port = process.env.PORT || '3000'
  return `http://127.0.0.1:${port}`
}

/** Start the background sync — concurrent, never awaited. */


// ─── GET — poll task status ───────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const actor = await getSyncActor(req)
  if (!actor) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const taskId = req.nextUrl.searchParams.get('taskId')
  if (!taskId) return NextResponse.json({ error: 'taskId required' }, { status: 400 })

  await initDb()
  const row = (await client.execute({sql:`SELECT status,total,completed,results,started_at,completed_at FROM precompute_sync_tasks WHERE task_id=? ${actor.kind === 'control' ? '' : 'AND user_id=?'}`,args:actor.kind === 'control' ? [taskId] : [taskId,actor.userId]})).rows[0]
  if (!row) return NextResponse.json({ error: 'task not found' }, { status: 404 })
  return NextResponse.json({taskId,status:row[0],total:Number(row[1]),completed:Number(row[2]),results:JSON.parse(String(row[3])),startedAt:row[4],completedAt:row[5]})
}

// ─── POST — start sync-all ───────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const actor = await getSyncActor(req)
  if (!actor) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()
  const body=await req.json().catch(()=>({}))
  if(['retry','cancel'].includes(body.action)) {
    if(typeof body.taskId!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(body.taskId)) return NextResponse.json({error:'Task non valido'},{status:400})
    const row=(await client.execute({sql:`SELECT status FROM precompute_sync_tasks WHERE task_id=? ${actor.kind==='control'?'':'AND user_id=?'}`,args:actor.kind==='control'?[body.taskId]:[body.taskId,actor.userId]})).rows[0]
    if(!row) return NextResponse.json({error:'Task non trovato'},{status:404})
    if(row[0]==='running') return NextResponse.json({error:'Attendi la fine della lease attiva'},{status:409})
    await client.execute({sql:'UPDATE precompute_sync_tasks SET status=?,attempts=0,retry_at=0 WHERE task_id=?',args:[body.action==='cancel'?'cancelled':'queued',body.taskId]})
    return NextResponse.json({status:body.action==='cancel'?'cancelled':'queued'})
  }
  let scopedIds:number[]|null=null
  if(body.wallet_id!=null) {
    if(actor.kind!=='user'||!/^\d+$/.test(String(body.wallet_id))) return NextResponse.json({error:'Wallet non valido'},{status:400})
    const group=await ownedLogicalMembers(client,actor.userId,Number(body.wallet_id))
    if(!group) return NextResponse.json({error:'Wallet non trovato'},{status:404})
    scopedIds=group.ids
  }
  const walletsRes = await client.execute({
    sql: actor.kind === 'control'
      ? 'SELECT id, name, address, chain FROM wallets WHERE address IS NOT NULL AND archived = 0 AND type = \'onchain\''
      : 'SELECT id, name, address, chain FROM wallets WHERE address IS NOT NULL AND archived = 0 AND type = \'onchain\' AND user_id = ?',
    args: actor.kind === 'control' ? [] : [actor.userId],
  })

  const syncable = walletsRes.rows
    .map(r => ({ id: Number(r[0]), name: String(r[1]), address: String(r[2]), chain: String(r[3]) }))
    .filter(w => !NON_SYNCABLE.has(w.chain)&&(!scopedIds||scopedIds.includes(w.id)))

  if (!syncable.length) {
    return NextResponse.json({ error: 'Nessun wallet sincronizzabile' }, { status: 422 })
  }

  const taskId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const task: SyncTaskState = {
    status: 'running',
    total: syncable.length,
    completed: 0,
    results: {},
    errors: [],
    walletNames: syncable.map(w => w.name),
    startedAt: new Date().toISOString(),
  }
  await initDb()
  await client.execute({sql:'INSERT INTO precompute_sync_tasks(task_id,user_id,total,wallet_ids) VALUES(?,?,?,?)',args:[taskId,actor.kind === 'control' ? null : actor.userId,syncable.length,scopedIds?JSON.stringify(scopedIds):null]})

  return NextResponse.json({
    taskId,
    total: syncable.length,
    wallets: syncable.map(w => ({ id: w.id, name: w.name })),
  })
}