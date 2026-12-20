/**
 * POST /api/import/preview
 * Upload CSV → returns detected format, wallet list, row count. No DB writes.
 */
import { NextRequest, NextResponse } from 'next/server'
import { parse } from 'csv-parse/sync'
import { isWalletsFormat, extractWalletNames, detectWalletMeta } from '@/lib/csv-parsers/koinly-wallets'
import { requireUserOr401 } from '@/lib/api-auth'

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  const formData = await req.formData()
  const file = formData.get('file') as File | null
  if (!file) return NextResponse.json({ error: 'No file' }, { status: 400 })

  const text = await file.text()
  let rows: Record<string, string>[]
  try {
    rows = parse(text, { columns: true, skip_empty_lines: true, trim: true })
  } catch {
    return NextResponse.json({ error: 'CSV non valido' }, { status: 400 })
  }

  if (!rows.length) return NextResponse.json({ error: 'CSV vuoto' }, { status: 400 })

  const headers = Object.keys(rows[0])
  const isWallets = isWalletsFormat(headers)

  // Format detection
  let format: 'koinly-wallets' | 'nexo' | 'nexo_pro' | 'koinly-excel' | 'unknown'
  if (isWallets) {
    format = 'koinly-wallets'
  } else if (headers.some(h => h.toLowerCase().includes('date and time') || h.toLowerCase().includes('date / time (utc)'))) {
    format = 'nexo'
  } else if (headers.some(h => h.toLowerCase().includes('simbolo asset'))) {
    format = 'nexo_pro'
  } else if (headers.some(h => h.toLowerCase().includes('inviato_amm'))) {
    format = 'koinly-excel'
  } else {
    format = 'unknown'
  }

  // Wallet preview (only for wallets format)
  const walletNames = isWallets ? extractWalletNames(rows) : []
  const walletPreview = walletNames.map(name => ({
    name,
    ...detectWalletMeta(name),
  }))

  // Type/label stats
  const typeStats: Record<string, number> = {}
  const labelStats: Record<string, number> = {}
  for (const row of rows) {
    const tipo = (row['Tipo'] ?? row['tipo'] ?? '').trim()
    const etichetta = (row['Etichetta'] ?? row['etichetta'] ?? '').trim()
    if (tipo) typeStats[tipo] = (typeStats[tipo] ?? 0) + 1
    if (etichetta) labelStats[etichetta] = (labelStats[etichetta] ?? 0) + 1
  }

  // Date range
  const dates = rows
    .map(r => r['Data'] ?? r['data'] ?? r['Date / Time (UTC)'] ?? r['date / time (utc)'] ?? '')
    .filter(Boolean)
    .sort()
  const dateFrom = dates[0]?.slice(0, 10) ?? null
  const dateTo = dates[dates.length - 1]?.slice(0, 10) ?? null

  return NextResponse.json({
    format,
    totalRows: rows.length,
    headers,
    wallets: walletPreview,
    typeStats,
    labelStats,
    dateFrom,
    dateTo,
  })
}
