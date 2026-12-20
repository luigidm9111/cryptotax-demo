import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth'
import { getUserTransactionCount } from '@/lib/user-utils'
import { getTrialStatus } from '@/lib/trial'

export async function GET() {
  const user = await getSessionUser()
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })

  const txCount = await getUserTransactionCount(user.id)
  const trialStatus = getTrialStatus(user)

  return NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    txCount,
    trialStatus,
  })
}
