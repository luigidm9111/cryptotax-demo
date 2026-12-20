import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { previewNexoProFix, applyNexoProFix } from '@/lib/nexo-pro-fix.mjs'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('nexo-preview', async (_req, userId) => {
  const { snapshots, ...preview } = await previewNexoProFix(client, userId)
  return NextResponse.json(preview, { headers: { 'Cache-Control': 'private, no-store' } })
})

initDb()

// GET: read-only preview. No classifications are changed here.
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('nexo-preview', user.id, req.nextUrl.searchParams)
}

// POST accepts only the explicitly approved, versioned preview selection.
export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  try {
    const body = await req.json()
    return NextResponse.json(await applyNexoProFix(client, guard.id, body))
  } catch (error) {
    const failure = error as Error & { status?: number }
    return NextResponse.json({ error: failure.status ? failure.message : 'Richiesta non valida o fix non disponibile.' }, { status: failure.status ?? 400 })
  }
}
