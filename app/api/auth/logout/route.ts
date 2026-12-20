import { NextResponse } from 'next/server'
import { destroySession } from '@/lib/auth'
import { cookies } from 'next/headers'

export async function POST() {
  await destroySession()
  const cookieStore = await cookies()
  cookieStore.delete('session')
  return NextResponse.json({ ok: true })
}
