import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { users } from '@/lib/schema'
import { hashPassword, createSession } from '@/lib/auth'
import { eq } from 'drizzle-orm'
import { cookies } from 'next/headers'

initDb()

export async function POST(req: NextRequest) {
  let payload: { email?: unknown; password?: unknown; name?: unknown }
  try { payload = await req.json() } catch { return NextResponse.json({ error: 'Body JSON non valido' }, { status: 400 }) }
  const password = payload?.password
  const name = payload?.name
  if (typeof payload?.email !== 'string' || typeof password !== 'string' || typeof name !== 'string' || !payload.email.trim() || !password || !name) {
    return NextResponse.json({ error: 'email, password, name required' }, { status: 400 })
  }
  // Email sempre minuscola e senza spazi: "Foo@x.it" e "foo@x.it" erano due utenti diversi.
  const email = payload.email.trim().toLowerCase()
  if (password.length < 8) {
    return NextResponse.json({ error: 'La password deve essere di almeno 8 caratteri' }, { status: 400 })
  }

  const whitelist = (process.env.REGISTER_WHITELIST ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  if (whitelist.length && !whitelist.includes(email)) {
    return NextResponse.json({ error: 'Registrazione non consentita per questo indirizzo email' }, { status: 403 })
  }

  // Check existing
  const existing = await db.select().from(users).where(eq(users.email, email))
  if (existing.length) {
    return NextResponse.json({ error: 'Email already registered' }, { status: 409 })
  }

  const passwordHash = await hashPassword(password)
  const trialExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()

  const [user] = await db.insert(users).values({
    email,
    passwordHash,
    name,
    role: 'owner',
    trialTxLimit: 100,
    trialExpiresAt,
    isPremium: 0,
  }).returning()

  const token = await createSession(user.id)

  const cookieStore = await cookies()
  cookieStore.set('session', token, {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 14 * 24 * 60 * 60,
  })

  return NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  }, { status: 201 })
}
