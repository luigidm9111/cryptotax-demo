'use client'

import { useEffect, useState } from 'react'

type SyncEvent = {
  id: number
  phase: 'sync' | 'balance' | 'calcolo'
  status: 'started' | 'succeeded' | 'partial' | 'failed'
  interrupted: boolean
  source: 'daily' | 'manual' | 'system'
  scope: 'wallet' | 'cycle' | 'generation'
  walletId: number | null
  walletName: string | null
  chain: string | null
  view: string | null
  startedAt: string | null
  durationMs: number | null
  error: string | null
  summary: { inserted?: number; skipped?: number; transfersLinked?: number } | null
  createdAt: string
}
type Payload = {
  events: SyncEvent[]
  nextCursor: string | null
  historyStartedAt: string | null
  freshness: { lastSuccessfulSync: string | null; lastSuccessfulCalculation: string | null }
  wallets: { id: number; name: string; chain: string }[]
}

const phaseLabels = { sync: 'Sync', balance: 'Bilanci', calcolo: 'Calcolo' }
const statusLabels = { started: 'Avviato', succeeded: 'Completato', partial: 'Parziale', failed: 'Fallito' }
const sourceLabels = { daily: 'Giornaliero', manual: 'Manuale', system: 'Sistema' }
const dateTime = (value: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Rome' }).format(new Date(value))
  : 'Mai registrato'
const duration = (value: number | null) => value == null ? null : value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`

export default function SyncEventsPage() {
  const [status, setStatus] = useState('')
  const [phase, setPhase] = useState('')
  const [walletId, setWalletId] = useState('')
  const [showCalculations, setShowCalculations] = useState(false)
  const [payload, setPayload] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ limit: '50' })
    if (status) params.set('status', status)
    if (phase) params.set('phase', phase)
    if (showCalculations) params.set('includeCalculations', 'true')
    if (walletId) params.set('walletId', walletId)
    setLoading(true)
    setError('')
    fetch(`/api/sync-events?${params}`, { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.json() as Payload
      })
      .then(data => { if (active) setPayload(data) })
      .catch(() => { if (active) setError('Impossibile caricare gli eventi. Riprova.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [status, phase, walletId, showCalculations, reload])

  const loadMore = async () => {
    if (!payload?.nextCursor || loadingMore) return
    const params = new URLSearchParams({ limit: '50', before: payload.nextCursor })
    if (status) params.set('status', status)
    if (phase) params.set('phase', phase)
    if (showCalculations) params.set('includeCalculations', 'true')
    if (walletId) params.set('walletId', walletId)
    setLoadingMore(true)
    try {
      const response = await fetch(`/api/sync-events?${params}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('request failed')
      const data = await response.json() as Payload
      setPayload(current => current ? { ...data, events: [...current.events, ...data.events] } : data)
    } catch {
      setError('Impossibile caricare altri eventi. Riprova.')
    } finally { setLoadingMore(false) }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-5 text-white">
      <header>
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-blue-300">Monitoraggio in sola lettura</p>
        <h1 className="mt-1 text-2xl font-bold">Eventi sync</h1>
        <p className="mt-1 text-sm text-slate-400">Sincronizzazioni, acquisizione bilanci e pubblicazione dei calcoli.</p>
      </header>

      <section aria-label="Ultimi aggiornamenti" className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-[#252d3d] bg-[#161b27] p-4">
          <p className="text-xs text-slate-400">Ultima sync riuscita</p>
          <p className="mt-1 font-medium">{dateTime(payload?.freshness.lastSuccessfulSync ?? null)}</p>
        </div>
        <div className="rounded-xl border border-[#252d3d] bg-[#161b27] p-4">
          <p className="text-xs text-slate-400">Ultimo calcolo pubblicato</p>
          <p className="mt-1 font-medium">{dateTime(payload?.freshness.lastSuccessfulCalculation ?? null)}</p>
        </div>
      </section>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-[#252d3d] bg-[#161b27] p-3">
        <label className="grid gap-1 text-xs text-slate-300">Stato
          <select value={status} onChange={event => setStatus(event.target.value)} className="min-h-10 rounded-lg border border-[#334155] bg-[#0f172a] px-3 text-sm text-white">
            <option value="">Tutti</option><option value="failed">Falliti</option><option value="partial">Parziali</option><option value="succeeded">Completati</option><option value="started">Avviati</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs text-slate-300">Fase
          <select value={phase} onChange={event => setPhase(event.target.value)} className="min-h-10 rounded-lg border border-[#334155] bg-[#0f172a] px-3 text-sm text-white">
            <option value="">Tutte</option><option value="sync">Sync</option><option value="balance">Bilanci</option><option value="calcolo">Calcolo</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs text-slate-300">Wallet
          <select value={walletId} onChange={event => setWalletId(event.target.value)} className="min-h-10 min-w-48 rounded-lg border border-[#334155] bg-[#0f172a] px-3 text-sm text-white">
            <option value="">Tutti i wallet</option>
            {payload?.wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name} · {wallet.chain}</option>)}
          </select>
        </label>
        <label className="flex min-h-10 items-center gap-2 rounded-lg border border-[#334155] px-3 text-xs text-slate-300">
          <input type="checkbox" checked={showCalculations} onChange={event => setShowCalculations(event.target.checked)} className="h-4 w-4" />
          Mostra anche i calcoli in background
        </label>
        <button type="button" onClick={() => setReload(value => value + 1)} className="min-h-10 rounded-lg border border-[#334155] px-3 text-sm text-slate-200 hover:bg-[#1e2535]">Aggiorna</button>
      </div>

      <p className="text-xs text-slate-400">
        {payload?.historyStartedAt ? `Cronologia eventi disponibile dal ${dateTime(payload.historyStartedAt)} (Europe/Rome).` : 'La cronologia inizia con la registrazione di questa versione; non sono disponibili eventi storici precedenti.'}
      </p>
      {error && <div role="alert" className="rounded-lg border border-red-900/70 bg-red-950/30 p-3 text-sm text-red-200">{error}</div>}

      <section aria-label="Cronologia eventi" className="space-y-3">
        {loading ? <p className="py-8 text-center text-sm text-slate-400">Caricamento eventi…</p> : null}
        {!loading && !error && payload?.events.length === 0 && (
          <p className="rounded-xl border border-[#252d3d] bg-[#161b27] p-8 text-center text-sm text-slate-400">
            {payload.historyStartedAt ? 'Nessun evento corrisponde ai filtri selezionati.' : 'Nessun evento registrato finora.'}
          </p>
        )}
        {payload?.events.map(event => (
          <article key={event.id} className="rounded-xl border border-[#252d3d] bg-[#161b27] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-blue-950/70 px-2.5 py-1 text-xs font-medium text-blue-200">{phaseLabels[event.phase]}</span>
              <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${event.interrupted || event.status === 'failed' ? 'bg-red-950/70 text-red-200' : event.status === 'succeeded' ? 'bg-emerald-950/70 text-emerald-200' : 'bg-amber-950/70 text-amber-200'}`}>{event.interrupted ? 'Interrotto' : statusLabels[event.status]}</span>
              <span className="text-xs text-slate-400">{sourceLabels[event.source]}</span>
              <time className="ml-auto text-xs text-slate-400" dateTime={event.createdAt}>{dateTime(event.createdAt)} · Europe/Rome</time>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-200">
              {event.walletName && <span>{event.walletName}{event.walletId ? ` (#${event.walletId})` : ''}</span>}
              {event.chain && <span>Chain: {event.chain}</span>}
              {event.scope === 'cycle' && <span>{event.status === 'succeeded' && !event.interrupted ? 'Ciclo completo' : 'Ciclo'}</span>}
              {event.view && <span>Vista: {event.view}</span>}
              {duration(event.durationMs) && <span>Durata: {duration(event.durationMs)}</span>}
              {event.summary?.inserted != null && <span>Nuove transazioni: {event.summary.inserted}</span>}
            </div>
            {event.error && <p className="mt-3 break-words rounded-lg border border-red-900/60 bg-red-950/20 p-3 text-sm text-red-200">{event.error}</p>}
          </article>
        ))}
        {payload?.nextCursor && !loading && <div className="text-center"><button type="button" disabled={loadingMore} onClick={loadMore} className="min-h-11 rounded-lg border border-[#334155] px-4 text-sm text-slate-200 hover:bg-[#1e2535] disabled:opacity-50">{loadingMore ? 'Caricamento…' : 'Carica altri eventi'}</button></div>}
      </section>
    </main>
  )
}
