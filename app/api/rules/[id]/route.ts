import { NextRequest, NextResponse } from 'next/server'
import { db, initDb } from '@/lib/db'
import { rules } from '@/lib/schema'
import { and, eq } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  let raw: Record<string, unknown>
  try { raw = await req.json() } catch { return NextResponse.json({ error: 'Body JSON non valido' }, { status: 400 }) }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NextResponse.json({ error: 'Body JSON non valido' }, { status: 400 })
  // Solo i campi modificabili: userId e id non si cambiano dal client.
  const body: Record<string, unknown> = {}
  for (const k of ['name', 'priority', 'conditions', 'actionLabel', 'actionType', 'isActive']) if (raw[k] !== undefined) body[k] = raw[k]
  if (body.conditions && typeof body.conditions !== 'string') {
    body.conditions = JSON.stringify(body.conditions)
  }
  if (!Object.keys(body).length) return NextResponse.json({ error: 'Nessun campo modificabile' }, { status: 400 })
  const ruleScope = eq(rules.userId, guard.id)
  const result = await db.update(rules).set(body)
    .where(and(eq(rules.id, parseInt(id)), ruleScope)).returning()
  if (!result[0]) return NextResponse.json({ error: 'Regola non trovata' }, { status: 404 })
  return NextResponse.json(result[0])
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  const ruleScope = eq(rules.userId, guard.id)
  const deleted = await db.delete(rules).where(and(eq(rules.id, parseInt(id)), ruleScope)).returning()
  if (!deleted[0]) return NextResponse.json({ error: 'Regola non trovata' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
