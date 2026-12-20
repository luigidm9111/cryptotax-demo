import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { getSessionUser } from './auth'

export type SyncActor = { kind: 'user'; userId: number } | { kind: 'control' }

function sameSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function getSyncActor(req: NextRequest): Promise<SyncActor | null> {
  if (sameSecret(req.headers.get('x-control-plane-token'), process.env.CONTROL_PLANE_TOKEN)) {
    return { kind: 'control' }
  }
  const user = await getSessionUser()
  return user ? { kind: 'user', userId: user.id } : null
}

export function internalControlHeaders(): HeadersInit {
  const token = process.env.CONTROL_PLANE_TOKEN
  if (!token) throw new Error('CONTROL_PLANE_TOKEN non configurato')
  return { 'x-control-plane-token': token }
}
