import { db, client } from './db'
import { users } from './schema'
import { eq } from 'drizzle-orm'

export async function checkTrialLimits(userId: number) {
  const userRows = await db.select().from(users).where(eq(users.id, userId))
  if (!userRows.length) return { allowed: false, txCount: 0, txLimit: 0, expiresAt: '', isExpired: true, isPremium: false }
  const user = userRows[0]
  if (user.isPremium) return { allowed: true, txCount: 0, txLimit: user.trialTxLimit, expiresAt: user.trialExpiresAt, isExpired: false, isPremium: true }

  const isExpired = new Date(user.trialExpiresAt) < new Date()
  const countResult = await client.execute({
    sql: 'SELECT COUNT(*) as count FROM transactions WHERE user_id = ?',
    args: [userId],
  })
  const txCount = Number(countResult.rows[0]?.[0] ?? 0)

  return {
    allowed: !isExpired && txCount < user.trialTxLimit,
    txCount,
    txLimit: user.trialTxLimit,
    expiresAt: user.trialExpiresAt,
    isExpired,
    isPremium: false,
  }
}

// Alias per compatibilità con chiama getTrialStatus
export function getTrialStatus(user: { isPremium: number | boolean; trialTxLimit: number; trialExpiresAt: string }) {
  if (user.isPremium) {
    return { allowed: true, txCount: 0, txLimit: user.trialTxLimit, expiresAt: user.trialExpiresAt, isExpired: false, isPremium: true }
  }
  const isExpired = new Date(user.trialExpiresAt) < new Date()
  return { allowed: !isExpired, txCount: 0, txLimit: user.trialTxLimit, expiresAt: user.trialExpiresAt, isExpired, isPremium: false }
}
