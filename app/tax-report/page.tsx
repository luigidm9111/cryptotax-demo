'use client'
import { useEffect, useState } from 'react'
import { useNetting } from '@/lib/useNetting'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'

function fmt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  const s = abs.toLocaleString('it-IT', {
    useGrouping: 'always',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  } as Intl.NumberFormatOptions)
  return n < 0 ? `- € ${s}` : `€ ${s}`
}

function fmtDateIt(iso: string | null | undefined): string {
  if (!iso || iso.length < 10) return ''
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
}

function Row({
  label,
  value,
  sub,
  highlight,
  warn,
  positive,
}: {
  label: string
  value: string
  sub?: string
  highlight?: boolean
  warn?: boolean
  positive?: boolean
}) {
  return (
    <div className={`flex items-start justify-between gap-3 py-2.5 border-b border-[#1e2535] last:border-b-0 text-sm ${highlight ? 'font-bold' : ''}`}>
      <div className="min-w-0">
        <span className={warn ? 'text-[#f59e0b]' : 'text-slate-300'}>{label}</span>
        {sub && <div className="text-xs text-slate-400 mt-0.5">{sub}</div>}
      </div>
      <span className={`shrink-0 tabular-nums ${highlight ? 'text-white text-base' : positive ? 'text-[#10b981]' : warn ? 'text-[#f59e0b]' : 'text-white'}`}>
        {value}
      </span>
    </div>
  )
}

function Section({ title, badge, children }: { title: string; badge?: string; children: React.ReactNode }) {
  return (
    <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="text-sm font-semibold text-white">{title}</div>
        {badge && <span className="text-xs bg-[#1e2535] text-slate-300 px-2 py-0.5 rounded shrink-0">{badge}</span>}
      </div>
      {children}
    </div>
  )
}

interface Sintesi {
  realizzato: { plusvalenze: number; minusvalenze: number; futures: number; totale: number }
  nonRealizzato: { totale: number | null; stato: string; data: string | null; mancanti: string[] }
  cashback: number
  rewards: number
}

// Anni 2021-2024: Quadro T/W dichiarati + Sintesi dal report Koinly archiviato (/api/tax-report/storico).
interface Storico {
  year: number
  available: boolean
  fonte: string
  quadroT?: { col1: number | null; col2: number | null; diff: number | null }
  quadroW?: { valoreIniziale: number | null; valoreFinale: number | null; nota: string | null }
  sintesi?: { realizzato: number | null; realizzatoNota: string | null; nonRealizzato: null; cashback: number | null; rewards: number | null }
}
const HISTORY_MAX_YEAR = 2024
const ND = 'NON DISPONIBILE'
const fmtOrND = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? ND : fmt(n))

function SintesiBox({ year, badge, children }: { year: string; badge?: string; children: React.ReactNode }) {
  return <Section title={`Sintesi ${year}`} badge={badge}>{children}</Section>
}

interface ReportMetric {
  value: number | null
  observed: number | null
  count: number
  presentCount: number
  missingCount: number
  status: string
}

interface TaxReport {
  year: string
  taxRate: number
  transactions: number
  priorCarryForward: {
    available: number | null
    sources: { year: number; amount: number; expiresAfterYear: number }[]
    incomplete: boolean
  }
  dichiarato?: {
    quadroT?: { col1: number; col2: number; diff: number; imposta: number | null }
    quadroW?: { valoreIniziale: number; valoreFinale: number; valoreMedia: number; impostaDovuta: number | null } | null
  } | null
  observed?: Record<string, unknown>
  integrity?: {
    metrics?: Record<string, ReportMetric>
  }
  exportGate?: {
    allowed: boolean
    status: string
    reasons: string[]
  }
  quadroW: {
    valoreIniziale: number
    valoreFinale: number
    valoreMedia: number
    aliquota: number
    impostaDovuta: number | null
  } | null
  sintesi?: Sintesi
  stima?: {
    aggiornatoAl: string
    finoAl: string
    parziale: boolean
    ipotesiMinusPregresse: boolean
    quadroT: {
      col1: number
      col2: number
      netto: number
      minusPregresseDisponibili: number
      minusPregresseUsate: number
      imponibile: number
      imposta: number
      minusDaRiportare: number
    }
    quadroW: {
      valoreIniziale: number
      valoreFinale: number
      valoreMedia: number
      impostaDovuta: number | null
    } | null
  }
}

function SintesiLive({ year, sintesi, parziale }: { year: string; sintesi?: Sintesi; parziale: boolean }) {
  const r = sintesi?.realizzato
  const u = sintesi?.nonRealizzato
  const uSub = !u ? undefined
    : u.totale != null
      ? (parziale ? 'prezzo live − costo medio × quantità, posizioni aperte' : `ultimo prezzo registrato al ${fmtDateIt(u.data)} − costo medio × quantità, posizioni aperte`)
      : u.stato === 'incomplete' ? `Prezzi mancanti: ${u.mancanti.join(', ')}` : undefined
  return (
    <SintesiBox year={year}>
      <Row label="PnL realizzato" value={fmtOrND(r?.totale)} highlight
        sub={r ? `plusvalenze ${fmt(r.plusvalenze)} · minusvalenze ${fmt(r.minusvalenze)} · futures ${fmt(r.futures)}` : undefined} />
      <Row label="PnL non realizzato" value={fmtOrND(u?.totale)} sub={uSub} />
      <Row label="Cashback" value={fmtOrND(sintesi?.cashback)} />
      <Row label="Rewards" value={fmtOrND(sintesi?.rewards)} />
    </SintesiBox>
  )
}

function HistoryYear({ year, storico, error }: { year: string; storico: Storico | null; error: boolean }) {
  if (error || !storico) {
    return <div className="text-sm text-slate-400">Dati non caricati. Riprova più tardi.</div>
  }
  if (!storico.available) {
    return <div className="text-sm text-slate-400 bg-[#161b27] border border-[#252d3d] rounded-xl p-4">Nessun dato per il {year}</div>
  }
  const t = storico.quadroT
  const w = storico.quadroW
  const s = storico.sintesi
  return (
    <div className="space-y-4">
      {(year === '2021' || year === '2022') && (
        <div className="text-sm px-4 py-2 rounded-lg border bg-[#f59e0b]/10 border-[#f59e0b]/30 text-[#fcd34d]">
          Nota {year}: la normativa di allora assimilava le valute virtuali alle valute estere. Le cessioni a pronti erano tassabili solo se la giacenza media superava € 51.645,69 per almeno 7 giorni lavorativi continui nell'anno; sotto soglia non c'era obbligo di compilare il quadro RT. Resta l'obbligo del quadro RW. Da verificare con il commercialista.
        </div>
      )}
      {(year === '2023' || year === '2024') && (
        <div className="text-sm px-4 py-2 rounded-lg border bg-[#f59e0b]/10 border-[#f59e0b]/30 text-[#fcd34d]">
          Nota {year}: dal 2023 (L. 197/2022, art. 1 c. 126) la soglia di giacenza non esiste più, ma per i redditi {year} valeva una franchigia di € 2.000 sulle plusvalenze crypto dell'anno: sotto soglia nessuna imposta e nessun obbligo di compilare il quadro RT. Abrogata dal 2025 (L. 207/2024). Resta l'obbligo del quadro RW. Da verificare con il commercialista.
        </div>
      )}
      <SintesiBox year={year} badge={storico.fonte}>
        <Row label="PnL realizzato" value={fmtOrND(s?.realizzato)} highlight sub={s?.realizzatoNota ?? undefined} />
        <Row label="PnL non realizzato" value={ND} />
        <Row label="Cashback" value={fmtOrND(s?.cashback)} />
        <Row label="Rewards" value={fmtOrND(s?.rewards)} />
      </SintesiBox>
      <Section title="Quadro T — 730 (Rigo T41)" badge="Dichiarato">
        <Row label="Col. 1 — Corrispettivi" value={fmtOrND(t?.col1)} />
        <Row label="Col. 2 — Costo d'acquisto" value={fmtOrND(t?.col2)} />
        <Row label="Differenza (Col. 1 − Col. 2)" value={fmtOrND(t?.diff)} highlight />
      </Section>
      <Section title="Quadro W — 730 (IVAFE 0,2%)" badge="Dichiarato">
        <Row label={`Col. 6 — Valore al 01/01/${year}`} value={fmtOrND(w?.valoreIniziale)} sub={w?.nota ?? undefined} />
        <Row label={`Col. 7 — Valore al 31/12/${year}`} value={fmtOrND(w?.valoreFinale)} />
      </Section>
    </div>
  )
}

export default function TaxReport() {
  const currentYear = String(new Date().getFullYear())
  const yearOptions = Array.from(new Set([currentYear, '2026', '2025', '2024', '2023', '2022', '2021'])).sort((a, b) => Number(b) - Number(a))
  const [year, setYear] = useState(currentYear)
  const isHistory = Number(year) <= HISTORY_MAX_YEAR
  const report = useSnapshot<TaxReport>(isHistory ? null : `/api/tax-report?year=${year}`)
  const data = report.data
  const [storico, setStorico] = useState<{ year: string; value: Storico | null; error: boolean } | null>(null)
  useEffect(() => {
    if (!isHistory) return
    const abort = new AbortController()
    fetch(`/api/tax-report/storico?year=${year}`, { signal: abort.signal, cache: 'no-store' })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ storico: Storico | null }> })
      .then(d => { if (!abort.signal.aborted) setStorico({ year, value: d.storico, error: false }) })
      .catch(() => { if (!abort.signal.aborted) setStorico({ year, value: null, error: true }) })
    return () => abort.abort()
  }, [year, isHistory])
  const hist = isHistory && storico?.year === year ? storico : null
  const loading = isHistory ? !hist : !data
  const { netting } = useNetting()
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const downloadFile = async (url: string, filename: string) => {
    setDownloading(true)
    setDownloadError(null)
    try {
      const res = await fetch(url)
      if (!res.ok) {
        const body = await res.text()
        let message = body || `Download fallito (HTTP ${res.status})`
        try {
          const parsed = JSON.parse(body) as { error?: string; exportGate?: { reasons?: string[] } }
          if (parsed?.error) {
            const reasons = parsed.exportGate?.reasons ?? []
            message = reasons.length
              ? `${parsed.error}:\n- ${reasons.join('\n- ')}`
              : parsed.error
          }
        } catch {
          // body non era JSON: resta il testo grezzo
        }
        throw new Error(message)
      }
      const blob = await res.blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = filename
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  // Bozza: sempre disponibile, usata per uso quotidiano/monitoraggio (stessa
  // formula di sempre, nessuna modifica al calcolo). Non richiede dati completi.
  const downloadPdf = () => downloadFile(
    `/api/tax-report/pdf?year=${year}&netting=${netting}&final=0`,
    `report_fiscale_${year}${netting ? '_netting' : ''}_bozza.pdf`,
  )

  // Definitivo: da usare per compilare davvero il 730. L'API blocca (409) se
  // mancano dati e non è un anno con snapshot dichiarato già completo — in tal
  // caso downloadFile mostra i motivi esatti del blocco.
  const downloadPdfFinal = () => downloadFile(
    `/api/tax-report/pdf?year=${year}&netting=${netting}&final=1`,
    `report_fiscale_${year}${netting ? '_netting' : ''}_definitivo.pdf`,
  )

  const downloadXlsx = () => downloadFile(
    `/api/tax-report/xlsx?year=${year}`,
    `transazioni_${year}.xlsx`,
  )

  const rate = data ? Math.round(data.taxRate * 100) : (Number(year) >= 2026 ? 33 : 26)
  const decl = data?.dichiarato
  const qt = data?.stima?.quadroT
  const qw = decl?.quadroW ?? data?.stima?.quadroW ?? data?.quadroW ?? null
  const priorSources = data?.priorCarryForward?.sources ?? []
  const priorSub = priorSources.length > 0
    ? priorSources.map(s => `${s.year}: ${fmt(s.amount)} · fino al ${s.expiresAfterYear}`).join(' · ')
    : undefined

  const missingTotal = Object.values(data?.integrity?.metrics ?? {}).reduce(
    (sum, m) => sum + (m?.missingCount ?? 0),
    0,
  )
  const hasObservedWarning = !decl?.quadroT && (missingTotal > 0 || data?.exportGate?.status === 'blocked')
  const observedHint = data?.observed ? 'osservati' : 'disponibili'

  const impostaT = decl?.quadroT
    ? (decl.quadroT.imposta ?? (decl.quadroT.diff <= 0 ? 0 : null))
    : (qt?.imposta ?? null)
  const impostaW = qw?.impostaDovuta ?? null
  const totaleImposte = impostaT != null && impostaW != null ? impostaT + impostaW : null

  const endDateLabel = decl?.quadroW
    ? `al 31/12/${year}`
    : data?.stima?.parziale
      ? `ad oggi (${fmtDateIt(data.stima.finoAl)})`
      : `al 31/12/${year}`

  return (
    <div className="space-y-4 max-w-2xl">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="text-xl font-bold text-white">Report Fiscale</h1>
        <div className="flex gap-2 flex-wrap">
          <select
            aria-label="Anno fiscale"
            value={year}
            onChange={e => setYear(e.target.value)}
            className="bg-[#1e2535] border border-[#252d3d] text-white text-sm rounded-lg px-3 py-1.5 focus:outline-none"
          >
            {yearOptions.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          {!isHistory && (
            <>
            <button
              onClick={downloadPdf}
              disabled={!data || downloading}
              className="text-sm bg-[#1e2535] hover:bg-[#252d3d] border border-[#252d3d] disabled:opacity-40 text-white px-3 py-1.5 rounded-lg"
            >
              {downloading ? 'Generando...' : '↓ PDF bozza'}
            </button>
            <button
              onClick={downloadPdfFinal}
              disabled={!data || downloading}
              title="Scarica la versione da usare per il 730: se mancano dati, l'app blocca il download e mostra cosa completare"
              className="text-sm bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white px-3 py-1.5 rounded-lg"
            >
              {downloading ? 'Generando...' : '📄 Esporta definitivo'}
            </button>
            <button
              onClick={downloadXlsx}
              disabled={!data || downloading}
              className="text-sm bg-[#1e2535] hover:bg-[#252d3d] border border-[#252d3d] disabled:opacity-40 text-white px-3 py-1.5 rounded-lg"
            >
              {downloading ? 'Generando...' : '↓ Excel'}
            </button>
            </>
          )}
        </div>
      </div>

      {downloadError && (
        <div role="alert" className="rounded-lg border border-[#ef4444]/40 bg-[#ef4444]/10 px-4 py-3 text-xs text-[#fca5a5] whitespace-pre-wrap">
          Errore download: {downloadError}
        </div>
      )}

      {data?.exportGate?.status === 'blocked' && (
        <div role="alert" className="rounded-lg border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-4 py-3 text-xs text-[#fbbf24] whitespace-pre-wrap">
          Export definitivo non disponibile per {year}: dati incompleti.
          {data.exportGate.reasons?.length > 0 && (
            <ul className="list-disc list-inside mt-1">
              {data.exportGate.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          )}
        </div>
      )}

      {/* Aliquota e stato anno */}
      {!isHistory && <div className={`text-sm px-4 py-2 rounded-lg border ${Number(year) >= 2026 ? 'bg-[#dc2626]/10 border-[#dc2626]/30 text-[#fca5a5]' : 'bg-[#10b981]/10 border-[#10b981]/30 text-[#34d399]'}`}>
        Aliquota {year}: <strong>{rate}%</strong>
        {decl?.quadroT
          ? ' · Anno dichiarato'
          : data?.stima?.finoAl
            ? ` · Stima al ${fmtDateIt(data.stima.finoAl)}`
            : ''}
      </div>}

      {loading && isHistory ? (
        <div className="text-sm text-slate-400">Caricamento…</div>
      ) : isHistory && hist ? (
        <HistoryYear year={year} storico={hist.value} error={hist.error} />
      ) : loading ? (
        <SnapshotNotice error={report.error} />
      ) : (
        <div className="space-y-4">
          {(report.updating || report.syncIncomplete) && (
            <SnapshotNotice updating={report.updating} syncIncomplete={report.syncIncomplete} />
          )}

          {hasObservedWarning && (
            <div className="rounded-lg border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-3 py-2 text-xs text-[#fbbf24]">
              Stima provvisoria su dati {observedHint}{missingTotal > 0 ? ` (${missingTotal} voci senza controvalore)` : ''}.
            </div>
          )}

          {/* Sintesi: PnL realizzato / non realizzato, cashback, rewards */}
          <SintesiLive year={year} sintesi={data?.sintesi} parziale={!!data?.stima?.parziale} />

          {/* Quadro T */}
          <Section
            title="Quadro T — 730 (Rigo T41)"
            badge={decl?.quadroT ? 'Dichiarato' : `${rate}%`}
          >
            {decl?.quadroT ? (
              <>
                <Row label="Col. 1 — Corrispettivi" value={fmt(decl.quadroT.col1)} />
                <Row label="Col. 2 — Costo d'acquisto" value={fmt(decl.quadroT.col2)} />
                <Row
                  label="Differenza (Col. 1 − Col. 2)"
                  value={fmt(decl.quadroT.diff)}
                  highlight
                  sub={decl.quadroT.diff < 0 ? 'Minusvalenza riportabile 4 anni (Rigo T44)' : undefined}
                />
                <Row
                  label="Imposta Quadro T"
                  value={fmt(impostaT)}
                  highlight
                  positive={impostaT === 0}
                  warn={(impostaT ?? 0) > 0}
                />
              </>
            ) : qt ? (
              <>
                <Row label="Col. 1 — Corrispettivi" value={fmt(qt.col1)} sub="Tutti i guadagni crypto: plusvalenze, futures, cashback, reward e rendimenti" />
                <Row label="Col. 2 — Costo d'acquisto" value={fmt(qt.col2)} />
                <Row label="Differenza anno (Col. 1 − Col. 2)" value={fmt(qt.netto)} highlight />
                <Row
                  label="Minus anni precedenti (Rigo T44)"
                  value={fmt(qt.minusPregresseDisponibili)}
                  positive={qt.minusPregresseDisponibili > 0}
                  warn={data?.stima?.ipotesiMinusPregresse}
                  sub={data?.stima?.ipotesiMinusPregresse
                    ? 'Storico dichiarazioni incompleto: considerate € 0,00'
                    : priorSub}
                />
                <Row label="Compensate nell'anno" value={fmt(qt.minusPregresseUsate)} />
                <Row label="Imponibile" value={fmt(qt.imponibile)} />
                <Row
                  label={`Imposta Quadro T (${rate}%)`}
                  value={fmt(qt.imposta)}
                  highlight
                  positive={qt.imposta === 0}
                  warn={qt.imposta > 0}
                />
                <Row
                  label="Minus residua da riportare"
                  value={fmt(qt.minusDaRiportare)}
                  positive={qt.minusDaRiportare > 0}
                  sub={qt.minusDaRiportare > 0 ? 'Riportabile nel Rigo T44 nei prossimi anni' : undefined}
                />
              </>
            ) : (
              <div className="text-sm text-slate-400 py-2">Dati Quadro T non disponibili.</div>
            )}
          </Section>

          {/* Quadro W */}
          {qw && (
            <Section
              title="Quadro W — 730 (IVAFE 0,2%)"
              badge={decl?.quadroW ? 'Dichiarato' : '0,2%'}
            >
              <Row label={`Col. 6 — Valore al 01/01/${year}`} value={fmt(qw.valoreIniziale)} />
              <Row label={`Col. 7 — Valore ${endDateLabel}`} value={fmt(qw.valoreFinale)} />
              <Row label="Valore medio" value={fmt(qw.valoreMedia)} />
              <Row
                label="IVAFE dovuta (0,2%)"
                value={fmt(qw.impostaDovuta)}
                highlight
                warn={(qw.impostaDovuta ?? 0) > 0}
              />
              <div className="pt-2.5 text-xs text-slate-400">
                730 Quadro W: Codice investimento 14 · Paese XX (esteri/DEX) o IT · Quota 100%
              </div>
            </Section>
          )}

          {/* Totale imposte */}
          {totaleImposte != null && (
            <div className="bg-[#0f1117] border border-[#3b82f6]/30 rounded-xl p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">Totale imposte {year}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    Quadro T ({fmt(impostaT)}) + Quadro W ({fmt(impostaW)})
                  </div>
                </div>
                <div className={`text-lg font-bold tabular-nums ${totaleImposte > 0 ? 'text-[#f59e0b]' : 'text-[#10b981]'}`}>
                  {fmt(totaleImposte)}
                </div>
              </div>
              {totaleImposte > 0 && (
                <div className="mt-2 pt-2 border-t border-[#1e2535] text-xs text-slate-400">
                  F24: cod. 1100 (Quadro T) · cod. 4043 (Quadro W) · entro il 30/06/{Number(year) + 1}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
