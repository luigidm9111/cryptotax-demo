import { NextResponse } from 'next/server'
import { getSessionUser } from './auth'
import { getSyncActor } from './sync-auth'
import type { NextRequest } from 'next/server'

export type Guard = { user: Awaited<ReturnType<typeof getSessionUser>> } | { admin: Awaited<ReturnType<typeof getSessionUser>> }

// Blocca richieste anonime alle API dati/azioni. Ritorna un errore 401 JSON.
export async function requireUserOr401(req: NextRequest): Promise<Awaited<ReturnType<typeof getSessionUser>> | NextResponse> {
  const user = await getSessionUser()
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return user
}

// Come sopra ma consente anche il control-plane token (cron/sync interni).
export async function requireUserOrControlOr401(req: NextRequest): Promise<{ user?: Awaited<ReturnType<typeof getSessionUser>>; control: boolean } | NextResponse> {
  const actor = await getSyncActor(req)
  if (!actor) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  if (actor.kind === 'user') return { control: false, user: actor.userId ? await getSessionUser() : undefined }
  return { control: true }
}

export function is401(resp: unknown): resp is NextResponse {
  return resp instanceof NextResponse
}