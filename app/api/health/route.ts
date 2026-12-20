import { NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'

initDb()

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    await client.execute('SELECT 1')
    return NextResponse.json({ status: 'ok' })
  } catch {
    return NextResponse.json({ status: 'error' }, { status: 503 })
  }
}
