import { NextRequest, NextResponse } from 'next/server'
import PDFDocument from 'pdfkit'
import { computeTaxReport, f } from '../route'
import { requireUserOr401 } from '@/lib/api-auth'
import { parseFiscalYear } from '@/lib/tax-policy'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('tax-pdf', (req, userId) => calculate(req, { id: userId }))

/**
 * PDF fiscale — spiegazione dei due quadri da dichiarare (Quadro T + Quadro W).
 * Usa ESATTAMENTE gli stessi numeri calcolati da /api/tax-report (nessuna
 * interpretazione o calcolo divergente) e mostra UNA sola versione autorevole:
 * i valori dichiarati (se l'anno è chiuso/pinnato) oppure lo scenario
 * conservativo/netting attualmente selezionato in app — mai entrambi affiancati,
 * per evitare ambiguità.
 *
 * Layout: cursore Y gestito interamente a mano (mai doc.moveDown()/flow implicito),
 * ogni doc.text() ha sempre x/y espliciti — pdfkit "eredita" la posizione X
 * dell'ultima chiamata quando non specificata, causando sovrapposizioni a colonne
 * se si mischiano chiamate posizionate e non posizionate.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const year = parseFiscalYear(req.nextUrl.searchParams.get('year') ?? String(new Date().getFullYear()))
  if (year == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  const loss = req.nextUrl.searchParams.get('prevLoss')
  if (loss != null && (!Number.isFinite(Number(loss)) || Number(loss) < 0)) return NextResponse.json({ error: 'Minusvalenza pregressa non valida' }, { status: 400 })
  return readDerivedResponse('tax-pdf', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const year = parseFiscalYear(req.nextUrl.searchParams.get('year') ?? String(new Date().getFullYear()))
  if (year == null) {
    return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  }
  const prevLossParam = req.nextUrl.searchParams.get('prevLoss')
  let prevLoss: number | undefined
  if (prevLossParam != null) {
    const parsed = Number(prevLossParam)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return NextResponse.json({ error: 'Minusvalenza pregressa non valida' }, { status: 400 })
    }
    prevLoss = parsed
  }
  const netting = req.nextUrl.searchParams.get('netting') === 'true'
  const finalExport = req.nextUrl.searchParams.get('final') === '1'
  const r = await computeTaxReport(year, user.id, prevLoss)
  const draft = r.exportGate.status === 'blocked'
  if (finalExport && draft) {
    return NextResponse.json({ error: 'Export PDF dichiarativo bloccato', exportGate: r.exportGate }, { status: 409 })
  }

  const rate = Math.round(r.taxRate * 100)
  const d = r.dichiarato
  const s = (netting ? r.scenari.netting : r.scenari.conservativo) as typeof r.scenari.netting & typeof r.scenari.conservativo
  const w = r.quadroW

  const chunks: Buffer[] = []
  const doc = new PDFDocument({ size: 'A4', margin: 50 })
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))))

  const BLUE = '#1e3a8a'
  const GRAY = '#475569'
  const DARK = '#0f172a'
  const LEFT = 50
  const RIGHT_EDGE = 545
  const VAL_X = 400
  const VAL_W = RIGHT_EDGE - VAL_X

  let y = 50
  const PAGE_BOTTOM = 770

  function ensureRoom(height = 22) {
    if (y + height > PAGE_BOTTOM) {
      doc.addPage()
      y = 50
    }
  }

  function pageBanner() {
    if (!draft) return
    doc.save()
    doc.rect(LEFT, 18, RIGHT_EDGE - LEFT, 22).fillColor('#fef3c7').fill()
    doc.fontSize(9).fillColor('#92400e').font('Helvetica-Bold')
      .text('BOZZA / STIMA NON DICHIARATIVA — exportGate bloccato', LEFT + 8, 25, { width: RIGHT_EDGE - LEFT - 16, align: 'center' })
    doc.restore()
  }

  doc.on('pageAdded', () => pageBanner())
  pageBanner()

  function title(t: string) {
    ensureRoom(32)
    doc.fontSize(18).fillColor(DARK).font('Helvetica-Bold').text(t, LEFT, y, { width: RIGHT_EDGE - LEFT })
    y += 26
  }

  function subtitle(t: string) {
    ensureRoom(24)
    doc.fontSize(9).fillColor(GRAY).font('Helvetica').text(t, LEFT, y, { width: RIGHT_EDGE - LEFT })
    y += 20
  }

  function sectionTitle(t: string) {
    ensureRoom(52)
    y += 10
    doc.fontSize(13).fillColor(BLUE).font('Helvetica-Bold').text(t, LEFT, y, { width: RIGHT_EDGE - LEFT })
    y += 18
    doc.moveTo(LEFT, y).lineTo(RIGHT_EDGE, y).strokeColor('#cbd5e1').stroke()
    y += 10
  }

  function note(t: string) {
    ensureRoom(22)
    doc.fontSize(9).fillColor(GRAY).font('Helvetica').text(t, LEFT, y, { width: RIGHT_EDGE - LEFT })
    y += 16
  }

  function row(label: string, value: string, opts: { bold?: boolean; color?: string } = {}) {
    ensureRoom(22)
    doc.fontSize(10.5).fillColor(opts.color ?? DARK).font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
    doc.text(label, LEFT, y, { width: VAL_X - LEFT - 10 })
    doc.text(value, VAL_X, y, { width: VAL_W, align: 'right' })
    y += 18
  }

  function subheading(t: string) {
    ensureRoom(24)
    y += 6
    doc.fontSize(9).fillColor(GRAY).font('Helvetica-Bold').text(t, LEFT, y, { width: RIGHT_EDGE - LEFT })
    y += 16
  }

  const observed = (r.observed ?? {}) as Record<string, any>
  const metrics = ((r.integrity as Record<string, any> | undefined)?.metrics ?? {}) as Record<string, any>
  const observedRows = [
    { label: 'Cashback', observed: observed.cashback, metric: metrics.cashback },
    { label: 'Reward', observed: observed.reward, metric: metrics.reward },
    { label: 'Lending interest', observed: observed.lending, metric: metrics.lendingInterest },
  ]

  title(`Report Fiscale Crypto — Anno ${year}${draft ? ' — BOZZA / STIMA NON DICHIARATIVA' : ''}`)
  subtitle(`Generato il ${new Date().toLocaleString('it-IT')} · Aliquota ${rate}% · ${draft ? 'Dati osservati/importati; valori certificabili non disponibili se incompleti' : d ? 'Valori dichiarati (fonte ufficiale)' : `Modalità: ${netting ? 'Netting (Art. 67 c.1 c-ter — redditi diversi unificati)' : 'Conservativo (trading e redditi separati)'}`}`)

  function observedSection() {
    sectionTitle('Evidenza osservata e copertura')
    note('Importato/etichettato = evidenza utente osservata; validazione on-chain/audit è una metrica separata e non nasconde questi valori.')
    for (const item of observedRows) {
      const count = Number(item.metric?.count ?? 0) || 0
      const presentCount = Number(item.metric?.presentCount ?? 0) || 0
      const missingCount = Number(item.metric?.missingCount ?? Math.max(0, count - presentCount)) || 0
      row(`${item.label} osservato`, `€ ${f(item.observed)}`)
      row(`${item.label} certificabile`, `€ ${f(item.metric?.value)}`)
      note(`Copertura: presenti ${presentCount}/${count} · mancanti ${missingCount} · stato ${item.metric?.status ?? 'non disponibile'}`)
    }
    const reasons = Array.isArray(r.exportGate.reasons) && r.exportGate.reasons.length
      ? r.exportGate.reasons.join('; ')
      : 'nessuno'
    note(`Motivi blocco dichiarativo: ${reasons}`)
  }

  observedSection()

  // ── QUADRO T ─────────────────────────────────────────
  sectionTitle('Quadro T — Sezione II (Art. 67 c.1 c-ter TUIR)')
  note('Plusvalenze/minusvalenze da valute virtuali')

  if (d) {
    row('Corrispettivi / Plusvalenze (Col. 1)', `€ ${f(d.quadroT.col1)}`)
    row('Costo fiscalmente riconosciuto (Col. 2)', `€ ${f(d.quadroT.col2)}`)
    row('Differenza (plus/minus netta)', `€ ${f(d.quadroT.diff)}`, { bold: true })
    if (d.quadroT.diff == null) {
      row('Imposta dovuta', '€ non disponibile', { bold: true, color: '#b45309' })
    } else if (d.quadroT.diff > 0) {
      row(`Imposta dovuta (${rate}%)`, `€ ${f(d.quadroT.imposta)}`, { bold: true, color: '#b45309' })
    } else {
      row('Imposta dovuta', '€ 0,00', { bold: true, color: '#15803d' })
      row('Minusvalenza riportabile (4 anni)', `€ ${f(Math.abs(d.quadroT.diff))}`)
    }
  } else {
    row('Capital gains (exchange/sell)', `€ ${f(s.tradingNet)}`)
    if (r.priorCarryForward.available != null && r.priorCarryForward.available > 0) {
      row('Minus dichiarate anni precedenti disponibili', `€ ${f(r.priorCarryForward.available)}`)
      row('Minus pregresse compensate', `€ ${f(s.prevLossUsed)}`, { color: '#15803d' })
    }
    if (netting) {
      row('+ Redditi (cashback/reward/lending)', `€ ${f(s.incomeTotale)}`)
      row('Imponibile dopo minus pregresse', `€ ${f(s.nettoTotale)}`, { bold: true })
      const tax = s.impostaQuadroT as number | null
      if (tax == null) {
        row('Imposta dovuta', '€ non disponibile', { bold: true, color: '#b45309' })
      } else if (tax > 0) {
        row(`Imposta dovuta (${rate}%)`, `€ ${f(tax)}`, { bold: true, color: '#b45309' })
      } else {
        row('Imposta dovuta', '€ 0,00', { bold: true, color: '#15803d' })
        row('Minusvalenza riportabile', `€ ${f(s.carryForward)}`)
      }
    } else {
      const tax = s.impostaTrading as number | null
      if (tax == null) {
        row('Imposta dovuta', '€ non disponibile', { bold: true, color: '#b45309' })
      } else if (tax > 0) {
        row(`Imposta dovuta (${rate}%)`, `€ ${f(tax)}`, { bold: true, color: '#b45309' })
      } else {
        row('Imposta dovuta', '€ 0,00', { bold: true, color: '#15803d' })
        row('Minusvalenza riportabile', `€ ${f(s.carryForward)}`)
      }
      subheading('Redditi da cripto (dichiarati separatamente)')
      row('Cashback', `€ ${f(r.computed.cashback)}`)
      row('Reward / Staking', `€ ${f(r.computed.reward)}`)
      row('Lending Interest', `€ ${f(r.computed.lending)}`)
      row('Totale redditi', `€ ${f(r.computed.income)}`, { bold: true })
      row(`Imposta redditi (${rate}%)`, `€ ${f(s.impostaIncome)}`, { bold: true, color: '#b45309' })
    }
  }

  // ── QUADRO W ─────────────────────────────────────────
  sectionTitle('Quadro W — Monitoraggio patrimoniale (IVAFE 0,2%)')
  note('Art. 4 D.L. 167/1990')

  const wSrc = d?.quadroW ?? w
  if (wSrc) {
    row(`Valore al 01/01/${year}`, `€ ${f(wSrc.valoreIniziale)}`)
    row(`Valore al 31/12/${year}`, `€ ${f(wSrc.valoreFinale)}`)
    row('Valore medio', `€ ${f(wSrc.valoreMedia)}`)
    row('Imposta patrimoniale (0,2%)', `€ ${f(wSrc.impostaDovuta)}`, { bold: true, color: '#b45309' })
  } else {
    note('Non disponibile per questo anno.')
  }

  // ── RIEPILOGO ─────────────────────────────────────────
  sectionTitle(`Riepilogo imposte dovute ${year}`)
  const totaleImposte = d
    ? (d.quadroT.imposta == null || d.quadroW?.impostaDovuta == null
      ? null
      : d.quadroT.imposta + d.quadroW.impostaDovuta)
    : s.impostaTotale

  doc.rect(LEFT, y, RIGHT_EDGE - LEFT, 40).fillColor('#f1f5f9').fill()
  doc.fillColor(DARK).fontSize(13).font('Helvetica-Bold')
    .text('TOTALE IMPOSTE DOVUTE', LEFT + 10, y + 13, { width: 280 })
  doc.fontSize(15).fillColor('#b45309')
    .text(`€ ${f(totaleImposte)}`, VAL_X, y + 11, { width: VAL_W, align: 'right' })
  y += 55

  note(`${r.transactions} transazioni processate · Report generato automaticamente da dati on-chain e import exchange.`)
  doc.fontSize(8).fillColor('#94a3b8').text(
    '⚠ Valori da verificare con un commercialista specializzato in criptovalute prima della presentazione.',
    LEFT, y, { width: RIGHT_EDGE - LEFT },
  )

  doc.end()
  const buf = await done

  return new NextResponse(buf as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="report_fiscale_${year}.pdf"`,
    },
  })
}
