import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { users } from '@/lib/schema'
import { verifyPassword, createSession } from '@/lib/auth'
import { eq } from 'drizzle-orm'
import { cookies } from 'next/headers'

initDb()

// Brute force protection: max 5 failed attempts per IP per 15 min
const loginAttempts = new Map<string, { count: number; resetAt: number }>()
const MAX_ATTEMPTS = 5
const WINDOW_MS = 15 * 60 * 1000

function checkRateLimit(ip: string): boolean {
  const now = Date.now()
  const entry = loginAttempts.get(ip)
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS })
    return true
  }
  if (entry.count >= MAX_ATTEMPTS) return false
  entry.count++
  return true
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? req.headers.get('x-real-ip') ?? 'unknown'

  if (!checkRateLimit(ip)) {
    return NextResponse.json(
      { error: 'Troppi tentativi di login. Riprova tra 15 minuti.' },
      { status: 429 }
    )
  }

  const { email, password } = await req.json()
  if (!password) {
    return NextResponse.json({ error: 'password required' }, { status: 400 })
  }

  // Single-user install: without an email, log into the only account. With 2+ users the email is required again.
  const userRows = email
    ? await db.select().from(users).where(eq(users.email, String(email).trim().toLowerCase()))
    : await db.select().from(users).limit(2).then(rows => (rows.length === 1 ? rows : []))
  if (!userRows.length) {
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
  }

  const user = userRows[0]
  const valid = await verifyPassword(password, user.passwordHash)
  if (!valid) {
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
  }

  // Reset attempts on success
  loginAttempts.delete(ip)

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
  })
}
