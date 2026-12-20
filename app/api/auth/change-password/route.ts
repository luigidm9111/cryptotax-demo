import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { cookies } from 'next/headers'
import { hashPassword, verifyPassword, getSessionUser } from '@/lib/auth'

initDb()

// In-memory rate limiter: max 5 attempts per IP per 15 min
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
      { error: 'Troppi tentativi. Riprova tra 15 minuti.' },
      { status: 429 }
    )
  }

  const user = await getSessionUser()
  if (!user) {
    return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  }

  const { currentPassword, newPassword } = await req.json()
  if (!currentPassword || !newPassword) {
    return NextResponse.json({ error: 'Password attuale e nuova password richieste' }, { status: 400 })
  }

  if (newPassword.length < 8) {
    return NextResponse.json({ error: 'La nuova password deve essere di almeno 8 caratteri' }, { status: 400 })
  }

  // Get current password hash
  const rows = await client.execute({
    sql: 'SELECT password_hash FROM users WHERE id = ?',
    args: [user.id],
  })
  if (!rows.rows.length) {
    return NextResponse.json({ error: 'Utente non trovato' }, { status: 404 })
  }

  const storedHash = String(rows.rows[0][0])
  const valid = await verifyPassword(currentPassword, storedHash)
  if (!valid) {
    return NextResponse.json({ error: 'Password attuale errata' }, { status: 403 })
  }

  const newHash = await hashPassword(newPassword)
  await client.execute({
    sql: 'UPDATE users SET password_hash = ? WHERE id = ?',
    args: [newHash, user.id],
  })
  // Le altre sessioni (browser/telefoni) non restano valide dopo il cambio password; quella corrente continua.
  const currentToken = (await cookies()).get('session')?.value ?? ''
  await client.execute({ sql: 'DELETE FROM sessions WHERE user_id = ? AND id <> ?', args: [user.id, currentToken] })

  return NextResponse.json({ ok: true, message: 'Password aggiornata' })
}
