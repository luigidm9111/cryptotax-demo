import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { NOTIFICATION_SCOPE_SQL } from '@/lib/notifications-scope.mjs'

initDb()

// Segna come lette: { all: true } = "Leggi tutto", { id } = una sola.
// Tocca solo le notifiche dell'utente (e quelle di sistema se admin).
export async function POST(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  const scopeArgs = [user!.id, user!.role === 'admin' ? 1 : 0]
  const body = await req.json().catch(() => ({}))

  if (body.all) {
    await client.execute({
      sql: `UPDATE notifications SET read = 1 WHERE read = 0 AND type != 'sync_event' AND ${NOTIFICATION_SCOPE_SQL}`,
      args: scopeArgs,
    })
  } else if (body.id) {
    await client.execute({
      sql: `UPDATE notifications SET read = 1 WHERE id = ? AND type != 'sync_event' AND ${NOTIFICATION_SCOPE_SQL}`,
      args: [Number(body.id), ...scopeArgs],
    })
  } else {
    return NextResponse.json({ error: 'id o all richiesti' }, { status: 400 })
  }

  return NextResponse.json({ ok: true })
}
