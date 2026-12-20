import { NextRequest, NextResponse } from 'next/server'
import { requireUserOr401 } from '@/lib/api-auth'
import { buildAnomaliesResponse } from '@/lib/anomalies-response'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('anomalies', (_req, userId) => buildAnomaliesResponse(userId))
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('anomalies', user.id, req.nextUrl.searchParams)
}
