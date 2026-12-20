import { db } from './db'
import { wallets, transactions, rules, users } from './schema'
import { eq, sql } from 'drizzle-orm'

export async function ensureUserWallet(user: { id: number }) {
  const existing = await db.select().from(wallets).where(eq(wallets.userId, user.id)).limit(1)
  if (existing.length > 0) return existing[0].id

  const inserted = await db.insert(wallets).values({
    name: 'Manuale',
    chain: 'manual',
    type: 'manual',
    userId: user.id,
  }).returning()
  return inserted[0].id
}

export async function ensureUserWallets(user: { id: number }) {
  const existing = await db.select().from(wallets).where(eq(wallets.userId, user.id))
  if (existing.length > 0) return existing

  const inserted = await db.insert(wallets).values({
    name: 'Manuale',
    chain: 'manual',
    type: 'manual',
    userId: user.id,
  }).returning()
  return inserted
}

export function userWhere(userId: number) {
  return eq(transactions.userId, userId)
}

export function walletUserWhere(userId: number) {
  return eq(wallets.userId, userId)
}

export function ruleUserWhere(userId: number) {
  return eq(rules.userId, userId)
}

export function userSelect(userId: number) {
  return db.select().from(users).where(eq(users.id, userId))
}

export async function getUserTransactionCount(userId: number): Promise<number> {
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(transactions)
    .where(eq(transactions.userId, userId))
  return result[0]?.count ?? 0
}
