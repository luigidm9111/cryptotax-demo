import { NextRequest, NextResponse } from 'next/server'
import { db, initDb, client } from '@/lib/db'
import { transactions } from '@/lib/schema'
import { and, eq } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'
import { upsertKoinlyAuthoritativeAnchors, applyKoinlyAuthoritativeLabels } from '@/lib/koinly-authoritative-labels.mjs'

initDb()

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  const body = await req.json()
  if (body.label === 'fix_balance' || body.source === 'manual_reconciliation' || body.source === 'onchain_snapshot') {
    return NextResponse.json(
      { error: 'Rettifiche sintetiche bloccate: usa una transazione verificabile.' },
      { status: 422 },
    )
  }
  const numericId = parseInt(id)
  const existing = await client.execute({
    sql: `SELECT id,user_id,wallet_id,external_id,tx_hash,sent_amount,sent_currency,
                 received_amount,received_currency
          FROM transactions WHERE id=? AND user_id=?`,
    args: [numericId, guard.id],
  })
  if (!existing.rows.length) return NextResponse.json({ error: 'Transazione non trovata' }, { status: 404 })
  const updateBody = { ...body }
  delete updateBody.id
  delete updateBody.userId
  const result = await db.update(transactions)
    .set(updateBody)
    .where(and(eq(transactions.id, numericId), eq(transactions.userId, guard.id)))
    .returning()
  const transaction = result[0]
  if (body.label && transaction?.walletId) {
    await upsertKoinlyAuthoritativeAnchors(client, {
      userId: guard.id,
      source: 'manual',
      reason: 'manual_label_update',
      rows: [{
        transactionId: transaction.id,
        walletId: transaction.walletId,
        label: transaction.label,
        koinlyId: transaction.externalId,
        txHash: transaction.txHash,
        sentAmount: transaction.sentAmount,
        sentCurrency: transaction.sentCurrency,
        receivedAmount: transaction.receivedAmount,
        receivedCurrency: transaction.receivedCurrency,
      }],
    })
    await applyKoinlyAuthoritativeLabels(client, { userId: guard.id, walletId: transaction.walletId })
  }
  return NextResponse.json(transaction)
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireUserOr401(_req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  await db.delete(transactions).where(and(eq(transactions.id, parseInt(id)), eq(transactions.userId, guard.id)))
  return NextResponse.json({ ok: true })
}
