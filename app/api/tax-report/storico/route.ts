import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { parseFiscalYear } from '@/lib/tax-policy'
import { loadHistorySummary } from '@/lib/history-report.mjs'

/**
 * Anni 2021-2024 per la pagina Report Fiscale: Quadro T/W dichiarati + Sintesi da report Koinly archiviato.
 * Sola lettura da hist_*; non entra in nessun calcolo (computeTaxReport non importa lib/history-report.mjs).
 */
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const year = parseFiscalYear(req.nextUrl.searchParams.get('year') ?? '')
  if (year == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  await initDb()
  return NextResponse.json({ storico: await loadHistorySummary(client, year, user.id) }, { headers: { 'Cache-Control': 'private, no-store' } })
}
