import { NextRequest, NextResponse } from 'next/server'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { derivedAdmin, adminCalculator } from '@/lib/precompute-admin'

import { db } from '@/lib/db'
import { users, transactions, wallets } from '@/lib/schema'
import { eq, sql, desc } from 'drizzle-orm'

export const dynamic = 'force-dynamic'
registerDerivedBuilder('admin-users',adminCalculator(async()=>calculate()))

export async function GET(req:NextRequest) {
  const admin=await derivedAdmin()
  if(admin instanceof NextResponse) return admin
  return readDerivedResponse('admin-users',admin.id,req.nextUrl.searchParams)
}
async function calculate() {
  const allUsers = await db.select({
    id: users.id,
    email: users.email,
    name: users.name,
    role: users.role,
    isPremium: users.isPremium,
    createdAt: users.createdAt,
    trialExpiresAt: users.trialExpiresAt,
    trialTxLimit: users.trialTxLimit,
  }).from(users).orderBy(desc(users.createdAt))

  const stats = await Promise.all(
    allUsers.map(async (u) => {
      const [txCount, walletCount] = await Promise.all([
        db.select({ count: sql<number>`count(*)` }).from(transactions).where(eq(transactions.userId, u.id)),
        db.select({ count: sql<number>`count(*)` }).from(wallets).where(eq(wallets.userId, u.id)),
      ])
      return {
        ...u,
        txCount: txCount[0]?.count ?? 0,
        walletCount: walletCount[0]?.count ?? 0,
      }
    })
  )

  return NextResponse.json({ users: stats })
}
