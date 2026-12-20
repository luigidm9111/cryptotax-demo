import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { rules } from '@/lib/schema'
import { desc, eq, isNull, or } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

function hasWalletScope(conditions: unknown): boolean {
  return Array.isArray(conditions) && conditions.some(condition =>
    condition && typeof condition === 'object'
      && ['walletSourceName', 'walletDestName'].includes(String((condition as { field?: unknown }).field ?? '')),
  )
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const rows = await db.select().from(rules)
    .where(or(eq(rules.userId, user.id), isNull(rules.userId)))
    .orderBy(desc(rules.priority))
  return NextResponse.json(rows)
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const body = await req.json()
  let parsedConditions: unknown
  try {
    parsedConditions = typeof body.conditions === 'string' ? JSON.parse(body.conditions) : body.conditions
  } catch {
    return NextResponse.json({ error: 'Condizioni non valide.' }, { status: 400 })
  }
  if (!hasWalletScope(parsedConditions)) {
    return NextResponse.json({ error: 'Seleziona wallet sorgente o destinazione.' }, { status: 422 })
  }
  const result = await db.insert(rules).values({
    name: body.name,
    priority: body.priority ?? 0,
    conditions: JSON.stringify(parsedConditions),
    actionLabel: body.actionLabel ?? body.action_label,
    actionType: body.actionType ?? 'set_label',
    isActive: body.isActive ?? 1,
    userId: guard.id,
  }).returning()
  return NextResponse.json(result[0], { status: 201 })
}
