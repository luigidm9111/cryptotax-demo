import crypto from 'crypto'
import { db, client } from './db'
import { users, sessions } from './schema'
import { eq } from 'drizzle-orm'
import { cookies } from 'next/headers'

const SESSION_DURATION = 14 * 24 * 60 * 60 * 1000 // 14 days

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `$scrypt$${salt}$${hash}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$').filter(Boolean)
  if (parts.length < 3 || parts[0] !== 'scrypt') return false
  const [, salt, hash] = parts
  const testHash = crypto.scryptSync(password, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return expected.length === testHash.length && crypto.timingSafeEqual(testHash, expected)
}

export async function createSession(userId: number): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + SESSION_DURATION).toISOString()
  await db.insert(sessions).values({ id: token, userId, expiresAt })
  return token
}

export async function validateSession(token: string): Promise<{ userId: number; role: string } | null> {
  const rows = await db.select().from(sessions).where(eq(sessions.id, token))
  if (!rows.length) return null
  const session = rows[0]
  if (new Date(session.expiresAt) < new Date()) {
    await client.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [token] })
    return null
  }
  const userRows = await db.select().from(users).where(eq(users.id, session.userId))
  if (!userRows.length) return null
  return { userId: userRows[0].id, role: userRows[0].role }
}

export async function getSessionUser(): Promise<typeof users.$inferSelect | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get('session')?.value
  if (!token) return null
  const session = await validateSession(token)
  if (!session) return null
  const userRows = await db.select().from(users).where(eq(users.id, session.userId))
  return userRows[0] || null
}

export async function requireAuth(): Promise<typeof users.$inferSelect> {
  const user = await getSessionUser()
  if (!user) throw new Error('UNAUTHORIZED')
  return user
}

export async function requireAdmin(): Promise<typeof users.$inferSelect> {
  const user = await requireAuth()
  if (user.role !== 'admin') throw new Error('FORBIDDEN')
  return user
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies()
  const token = cookieStore.get('session')?.value
  if (token) {
    await client.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [token] })
  }
}
