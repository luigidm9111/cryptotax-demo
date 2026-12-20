import { NextRequest, NextResponse } from 'next/server'
import { requireUserOr401 } from '@/lib/api-auth'
import { client, initDb } from '@/lib/db'
import { portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { ensureDashboardPhotoSchema, readDashboardPhoto } from '@/lib/dashboard-photo.mjs'
import { buildPortfolioResponse } from '@/lib/portfolio-response'
import { parseOptionalPositiveInteger } from '@/lib/request-params.mjs'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'

registerDerivedBuilder('portfolio', (req, userId) => buildPortfolioResponse(userId, req.nextUrl.searchParams))

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const walletId = parseOptionalPositiveInteger(req.nextUrl.searchParams.get('wallet_id'))
  if (walletId === undefined) return NextResponse.json({ error: 'wallet_id non valido' }, { status: 400 })
  if (walletId != null && !(await client.execute({sql:'SELECT id FROM wallets WHERE id=? AND user_id=?',args:[walletId,user.id]})).rows.length) return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
  return readDerivedResponse('portfolio', user.id, req.nextUrl.searchParams)
}
