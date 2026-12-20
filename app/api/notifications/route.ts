import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { scopedNotificationsCte } from '@/lib/notifications-scope.mjs'

initDb()

// Notifiche dell'utente (quelle di sistema senza utente solo all'admin).
// ?unread=1  solo da leggere (elenco della campanella)
// ?id=N      una sola notifica, letta o no (apertura dal tocco sulla push)
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  const scopeArgs = [user!.id, user!.role === 'admin' ? 1 : 0]
  const params = req.nextUrl.searchParams

  const idParam = params.get('id')
  if (idParam !== null) {
    const id = Number(idParam)
    if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ error: 'id non valido' }, { status: 400 })
    const one = await client.execute({
      sql: `${scopedNotificationsCte()}
            SELECT id, type, message, read, created_at FROM ranked_notifications
            WHERE id = ? AND type != 'sync_event'`,
      args: [...scopeArgs, id],
    })
    const r = one.rows[0] as any
    if (!r) return NextResponse.json({ error: 'Notifica non trovata' }, { status: 404 })
    return NextResponse.json({ notification: { id: r[0], type: r[1], message: r[2], read: Boolean(r[3]), createdAt: r[4] } })
  }

  const requestedLimit = Number(params.get('limit') ?? '20')
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 20
  const unreadOnly = params.get('unread') === '1'

  const [list, unread] = await Promise.all([
    client.execute({
      sql: `${scopedNotificationsCte()}
            SELECT id, type, message, read, created_at
            FROM ranked_notifications
            WHERE rank_in_group = 1 AND type != 'sync_event' ${unreadOnly ? 'AND read = 0' : ''}
            ORDER BY created_at DESC, id DESC LIMIT ?`,
      args: [...scopeArgs, limit],
    }),
    client.execute({
      sql: `${scopedNotificationsCte()}
            SELECT COUNT(*) c FROM ranked_notifications
            WHERE rank_in_group = 1 AND read = 0 AND type != 'sync_event'`,
      args: scopeArgs,
    }),
  ])

  return NextResponse.json({
    notifications: list.rows.map(r => ({
      id: r[0], type: r[1], message: r[2], read: Boolean(r[3]), createdAt: r[4],
    })),
    unreadCount: Number((unread.rows[0] as any).c),
  })
}
