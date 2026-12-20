import { NextRequest, NextResponse } from 'next/server'
import { db, initDb, client } from '@/lib/db'
import { transactions } from '@/lib/schema'
import { inArray } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

export async function PATCH(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  const { ids, label } = await req.json() as { ids: number[]; label: string }
  if (!ids?.length) return NextResponse.json({ error: 'No ids provided' }, { status: 400 })
  const existing = await db.select({ id: transactions.id, label: transactions.label })
    .from(transactions).where(inArray(transactions.id, ids))
  const toUpdate = existing.filter(tx => tx.label !== label).map(tx => tx.id)
  if (toUpdate.length) {
    await db.update(transactions).set({ label }).where(inArray(transactions.id, toUpdate))
  }
  return NextResponse.json({ updated: toUpdate.length, requested: ids.length })
}

export async function DELETE(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  const { ids } = await req.json() as { ids: number[] }
  if (!Array.isArray(ids) || ids.length === 0)
    return NextResponse.json({ error: 'ids required' }, { status: 400 })
  const placeholders = ids.map(() => '?').join(',')
  await client.execute({ sql: `DELETE FROM transactions WHERE id IN (${placeholders})`, args: ids })
  return NextResponse.json({ deleted: ids.length })
}
