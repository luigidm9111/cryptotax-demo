import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('tax-xlsx', (req,userId)=>calculate(req,{id:userId}))

initDb()

/**
 * Export .xlsx — tabella completa transazioni dell'anno, un dettaglio per riga.
 * Per il commercialista/impiegato ADE: nessuna aggregazione, tutti i campi grezzi.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('tax-xlsx',user.id,req.nextUrl.searchParams)
}
async function calculate(req: NextRequest,user: {id:number}) {
  const year = req.nextUrl.searchParams.get('year') ?? String(new Date().getFullYear())

  const res = await client.execute({
    sql: `SELECT t.date, t.type, t.label, t.description,
                 t.sent_amount, t.sent_currency, t.sent_value_eur,
                 t.received_amount, t.received_currency, t.received_value_eur,
                 t.pnl_realized, t.net_value,
                 COALESCE(w.name, t.wallet_source_name) AS wallet_name,
                 t.wallet_dest_name, t.tx_hash, t.source
          FROM transactions t
          LEFT JOIN wallets w ON w.id = t.wallet_id
          WHERE strftime('%Y', t.date) = ? AND t.user_id = ?
          ORDER BY t.date ASC`,
    args: [year, user.id],
  })

  const header = [
    'Data', 'Tipo', 'Etichetta', 'Descrizione',
    'Inviato Importo', 'Inviato Valuta', 'Inviato Valore EUR',
    'Ricevuto Importo', 'Ricevuto Valuta', 'Ricevuto Valore EUR',
    'PnL Realizzato EUR', 'Valore Netto EUR',
    'Wallet', 'Wallet Destinazione', 'Tx Hash', 'Fonte',
  ]

  const rows = res.rows.map(r => [
    r[0] ? String(r[0]).slice(0, 19).replace('T', ' ') : '',
    r[1] ?? '',
    r[2] ?? '',
    r[3] ?? '',
    r[4] != null ? Number(r[4]) : '',
    r[5] ?? '',
    r[6] != null ? Number(r[6]) : '',
    r[7] != null ? Number(r[7]) : '',
    r[8] ?? '',
    r[9] != null ? Number(r[9]) : '',
    r[10] != null ? Number(r[10]) : '',
    r[11] != null ? Number(r[11]) : '',
    r[12] ?? '',
    r[13] ?? '',
    r[14] ?? '',
    r[15] ?? '',
  ])

  const wsData = [header, ...rows]
  const ws = XLSX.utils.aoa_to_sheet(wsData)
  ws['!cols'] = [
    { wch: 19 }, { wch: 16 }, { wch: 16 }, { wch: 30 },
    { wch: 14 }, { wch: 10 }, { wch: 14 },
    { wch: 14 }, { wch: 10 }, { wch: 14 },
    { wch: 14 }, { wch: 14 },
    { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 14 },
  ]
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) }

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, `Transazioni ${year}`)

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

  return new NextResponse(buf as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="transazioni_${year}.xlsx"`,
    },
  })
}
