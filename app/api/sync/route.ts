import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { wallets } from '@/lib/schema'
import { eq } from 'drizzle-orm'
import { spawn } from 'child_process'
import path from 'path'
import { requireUserOrControlOr401 } from '@/lib/api-auth'

initDb()

export async function POST(req: NextRequest) {
  const guard = await requireUserOrControlOr401(req)
  if (guard instanceof NextResponse) return guard

  const { walletId, full } = await req.json().catch(() => ({}))

  const args = [path.join(process.cwd(), 'src/sync.js')]
  if (full) args.push('--full')
  if (walletId) {
    const wallet = await db.select().from(wallets).where(eq(wallets.id, walletId)).limit(1)
    if (wallet[0]?.address) args.push('--address', wallet[0].address)
  }

  return new Promise<NextResponse>((resolve) => {
    const child = spawn('node', args, {
      cwd: process.cwd(),
      env: process.env,
    })

    const logs: string[] = []
    child.stdout.on('data', (d) => logs.push(d.toString()))
    child.stderr.on('data', (d) => logs.push('[ERR] ' + d.toString()))

    child.on('close', async (code) => {
      if (walletId) {
        await db.update(wallets)
          .set({ lastSyncedAt: new Date().toISOString() })
          .where(eq(wallets.id, walletId))
      }
      resolve(NextResponse.json({ ok: code === 0, logs: logs.join(''), code }))
    })

    child.on('error', (err) => {
      resolve(NextResponse.json({ ok: false, error: err.message }, { status: 500 }))
    })
  })
}
