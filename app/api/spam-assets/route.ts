import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()


export async function GET() {
  await initDb()

  const rows = (await client.execute({
    sql: `SELECT symbol, reason, created_at FROM spam_assets ORDER BY symbol`,
    args: [],
  })).rows

  return NextResponse.json(rows.map(r => ({
    symbol: r[0] as string,
    reason: r[1] as string | null,
    createdAt: r[2] as string,
  })))
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  await initDb()
  const { symbol, reason } = await req.json() as { symbol: string; reason?: string }
  if (!symbol) return NextResponse.json({ error: 'symbol required' }, { status: 400 })
  await client.execute({
    sql: `INSERT OR REPLACE INTO spam_assets (symbol, reason, created_at) VALUES (?, ?, datetime('now'))`,
    args: [symbol.toUpperCase(), reason ?? null],
  })
  return NextResponse.json({ ok: true, symbol: symbol.toUpperCase() })
}

export async function DELETE(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  await initDb()
  const symbol = req.nextUrl.searchParams.get('symbol')?.toUpperCase()
  if (!symbol) return NextResponse.json({ error: 'symbol required' }, { status: 400 })
  await client.execute({ sql: `DELETE FROM spam_assets WHERE symbol = ?`, args: [symbol] })
  return NextResponse.json({ ok: true, symbol })
}
