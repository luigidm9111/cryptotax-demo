import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  if (req.headers.get('x-confirm') !== 'reset') {
    return NextResponse.json({ error: 'Missing x-confirm: reset header' }, { status: 400 })
  }
  // Solo i dati dell'utente che chiede il reset: prima di questa correzione cancellava quelli di tutti.
  const uid = guard.id
  const preT = await client.execute({ sql: 'SELECT COUNT(*) FROM transactions WHERE user_id = ?', args: [uid] })
  const preW = await client.execute({ sql: 'SELECT COUNT(*) FROM wallets WHERE user_id = ?', args: [uid] })
  await client.execute({ sql: 'DELETE FROM tax_lots WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)', args: [uid] })
  await client.execute({ sql: 'DELETE FROM transactions WHERE user_id = ?', args: [uid] })
  await client.execute({ sql: 'DELETE FROM wallets WHERE user_id = ?', args: [uid] })
  return NextResponse.json({
    ok: true,
    deleted: {
      transactions: Number(preT.rows[0][0]),
      wallets: Number(preW.rows[0][0]),
    },
  })
}
