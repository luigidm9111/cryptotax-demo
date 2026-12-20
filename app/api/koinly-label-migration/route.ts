import { NextRequest, NextResponse } from 'next/server'
import { client, initDb } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { backfillKoinlyAuthoritativeLabels, restoreKoinlyLabels } from '@/lib/koinly-authoritative-labels.mjs'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('koinly-preview',async(_req,userId)=> {
  const report=await backfillKoinlyAuthoritativeLabels(client,{userId,dryRun:true})
  return NextResponse.json({ok:true,action:'backfill',userId,...report})
})

/**
 * Tenant-scoped Koinly label maintenance.
 *
 * POST defaults to dry-run. Applying the known cashback -> to_pool repair (or
 * the unambiguous anchor backfill) requires an explicit `mode: "apply"` and
 * always records an audit row. No production data is changed by a dry-run.
 */
export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()

  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = body.action === 'backfill' ? 'backfill' : 'restore'
  const apply = body.mode === 'apply' || body.dryRun === false

  if (action === 'backfill') {
    const report = await backfillKoinlyAuthoritativeLabels(client, {
      userId: guard.id,
      dryRun: !apply,
    })
    return NextResponse.json({ ok: true, action, userId: guard.id, ...report })
  }

  const rawIds = Array.isArray(body.transactionIds) ? body.transactionIds : []
  const transactionIds = rawIds
    .map(value => typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN)
    .filter(value => Number.isInteger(value) && value > 0)
  if (transactionIds.length === 0) {
    return NextResponse.json({ error: 'transactionIds obbligatori per restore' }, { status: 400 })
  }
  if (transactionIds.length > 1000) {
    return NextResponse.json({ error: 'Massimo 1000 transactionIds per operazione' }, { status: 400 })
  }

  const report = await restoreKoinlyLabels(client, {
    userId: guard.id,
    transactionIds,
    dryRun: !apply,
  })
  return NextResponse.json({ ok: true, action, userId: guard.id, ...report })
}

export async function GET(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()
  return readDerivedResponse('koinly-preview',guard.id,req.nextUrl.searchParams)
}
