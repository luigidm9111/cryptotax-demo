import { NextRequest,NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { client,initDb } from '@/lib/db'
import { queueBackup,backupPath } from '@/lib/precompute-backup.mjs'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'

export const runtime = 'nodejs'

async function owner() {
  try {
    const user = await requireAuth()
    if (user.role !== 'owner') return NextResponse.json({ error: 'Permesso negato' }, { status: 403 })
    return user.id
  } catch (error: unknown) {
    const status = error instanceof Error && error.message === 'UNAUTHORIZED' ? 401 : 403
    return NextResponse.json({ error: status === 401 ? 'Non autenticato' : 'Permesso negato' }, { status })
  }

}
export async function POST() {
  const userId=await owner()
  if(userId instanceof NextResponse) return userId
  await initDb()
  return NextResponse.json({taskId:await queueBackup(client,userId),status:'queued'},{status:202})
}
export async function GET(req:NextRequest) {
  const userId=await owner()
  if(userId instanceof NextResponse) return userId
  const taskId=req.nextUrl.searchParams.get('taskId')
  if(!taskId||!/^[a-f0-9-]{36}$/.test(taskId)) return NextResponse.json({error:'Avvia il backup in background con POST'},{status:400})
  await initDb()
  const row=(await client.execute({sql:'SELECT status FROM precompute_backup_tasks WHERE task_id=? AND user_id=? AND expires_at>unixepoch()',args:[taskId,userId]})).rows[0]
  if(!row) return NextResponse.json({error:'Backup non trovato o scaduto'},{status:404})
  if(row[0]!=='done') return NextResponse.json({status:row[0]},{status:row[0]==='failed'?500:202,headers:{'Retry-After':'5'}})
  // Only stream the finished worker artifact; no backup/calculation on GET.
  return new NextResponse(Readable.toWeb(createReadStream(backupPath(taskId))) as ReadableStream<Uint8Array>,{headers:{
    'Content-Type':'application/vnd.sqlite3','Content-Disposition':`attachment; filename="crypto-tax-${new Date().toISOString().slice(0,10)}.db"`,'Cache-Control':'no-store'}})
}
