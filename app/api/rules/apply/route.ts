import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { transactions, rules, ruleApplications } from '@/lib/schema'
import { applyRules } from '@/lib/rules-engine'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const onlyUnlabeled = body.onlyUnlabeled !== false
  const ruleId = Number(body.ruleId)
  const authoritative = sql`NOT EXISTS (
    SELECT 1 FROM koinly_authoritative_label_anchors a
    WHERE a.user_id = ${guard.id} AND a.transaction_id = ${transactions.id}
  )`
  const transactionScope = onlyUnlabeled
    ? and(eq(transactions.userId, guard.id), isNull(transactions.label), authoritative)
    : and(eq(transactions.userId, guard.id), authoritative)
  const ruleScope = or(eq(rules.userId, guard.id), isNull(rules.userId))

  if (Number.isInteger(ruleId) && ruleId > 0) {
    const [rule] = await db.select().from(rules).where(and(eq(rules.id, ruleId), ruleScope))
    if (!rule) return NextResponse.json({ error: 'Rule not found' }, { status: 404 })

    const txs = await db.select().from(transactions).where(transactionScope)
    const labelMap = applyRules(txs, [rule])
    let applied = 0
    for (const [transactionId, label] of labelMap) {
      await db.update(transactions).set({ label }).where(and(eq(transactions.id, transactionId), eq(transactions.userId, guard.id), authoritative))
      await db.insert(ruleApplications).values({ ruleId, transactionId })
      applied++
    }
    return NextResponse.json({ applied, total: txs.length, ruleId, onlyUnlabeled })
  }

  const [txs, ruleRows] = await Promise.all([
    db.select().from(transactions).where(transactionScope),
    db.select().from(rules).where(ruleScope),
  ])

  const labelMap = applyRules(txs, ruleRows)
  let applied = 0
  for (const [txId, label] of labelMap.entries()) {
    await db.update(transactions).set({ label }).where(and(eq(transactions.id, txId), eq(transactions.userId, guard.id), authoritative))
    applied++
  }

  return NextResponse.json({ applied, total: txs.length })
}
