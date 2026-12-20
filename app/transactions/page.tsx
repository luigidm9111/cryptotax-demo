'use client'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useSnapshot } from '@/lib/use-snapshot'

const LABELS = ['swap', 'cashback', 'reward', 'lending_interest', 'cost', 'lost', 'loan_fee', 'from_pool', 'to_pool', 'fix_balance', 'assimilation', 'transfer', 'unrealized_minus']
const TYPES = ['buy', 'exchange', 'reward', 'cashback', 'transfer', 'crypto_deposit', 'crypto_withdrawal', 'fiat_deposit', 'fiat_withdrawal', 'loan', 'loan_repayment', 'loan_fee', 'lost']

const LABEL_COLORS: Record<string, string> = {
  cashback: 'bg-emerald-900 text-emerald-300',
  reward: 'bg-blue-900 text-blue-300',
  lending_interest: 'bg-purple-900 text-purple-300',
  cost: 'bg-red-900 text-red-300',
  lost: 'bg-red-950 text-red-400',
  loan_fee: 'bg-yellow-900 text-yellow-300',
  from_pool: 'bg-cyan-900 text-cyan-300',
  to_pool: 'bg-cyan-950 text-cyan-400',
  fix_balance: 'bg-gray-800 text-gray-400',
  assimilation: 'bg-violet-900 text-violet-300',
  transfer: 'bg-slate-800 text-slate-400',
  swap: 'bg-orange-900 text-orange-300',
}

interface Tx {
  id: number; date: string; type: string; label: string | null; description: string | null
  sentAmount: number | null; sentCurrency: string | null; sentValueEur: number | null
  walletSourceName: string | null; walletDestName: string | null
  receivedAmount: number | null; receivedCurrency: string | null; receivedValueEur: number | null
  pnlRealized: number | null; netValue: number | null; txHash: string | null
  runningPnl: number | null; runningPnlYear: number | null; isAnomaly: boolean
}

type TxSortCol = 'date' | 'pnl' | 'net' | 'sent' | 'received'

function shortWallet(name: string): string {
  return name.split(' - ')[0].split(' (')[0].trim()
}
function fmt(n: number | null): string {
  if (n === null || n === undefined) return '—'
  return `€${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
// Formatta quantità crypto senza notazione scientifica
function fmtAmt(n: number): string {
  if (n >= 1000) return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
  if (n >= 1)    return n.toLocaleString('it-IT', { maximumFractionDigits: 4 })
  return n.toLocaleString('it-IT', { maximumSignificantDigits: 4 })
}

// ── Multi-select dropdown ────────────────────────────────────────────────────
function MultiSelect({
  label, options, selected, onChange,
}: {
  label: string; options: { value: string; label: string }[]
  selected: string[]; onChange: (v: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v])
  const displayLabel = selected.length === 0 ? label : selected.length === 1 ? selected[0] : `${selected.length} ${label.toLowerCase()}`
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        className={`bg-[#0f1117] border rounded-lg px-2 py-1.5 text-sm focus:outline-none flex items-center gap-1.5 whitespace-nowrap ${selected.length > 0 ? 'border-[#3b82f6] text-white' : 'border-[#252d3d] text-[#94a3b8]'}`}
      >
        {displayLabel}
        {selected.length > 0 && (
          <span onClick={e => { e.stopPropagation(); onChange([]) }} className="text-[#64748b] hover:text-white text-xs ml-0.5">×</span>
        )}
        <span className="text-[#475569] text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="absolute z-50 top-full mt-1 left-0 bg-[#1e2535] border border-[#252d3d] rounded-lg shadow-xl min-w-[160px] max-h-60 overflow-y-auto">
          {options.map(opt => (
            <label key={opt.value} className="flex items-center gap-2 px-3 py-1.5 hover:bg-[#252d3d] cursor-pointer text-sm">
              <input type="checkbox" checked={selected.includes(opt.value)} onChange={() => toggle(opt.value)} className="accent-[#3b82f6]" />
              <span className={selected.includes(opt.value) ? 'text-white' : 'text-[#94a3b8]'}>{opt.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

interface RuleCondition { field: string; op: string; value: string }
interface RuleSuggestion { name: string; label: string; conditions: RuleCondition[] }

function commonValue(values: Array<string | null>): string | null {
  const present = values.filter((value): value is string => Boolean(value))
  return present.length === values.length && new Set(present.map(value => value.toLowerCase())).size === 1 ? present[0] : null
}

function senderFromDescription(description: string | null): string | null {
  return description?.match(/\bfrom\s+(0x[a-fA-F0-9]{40})\b/i)?.[1] ?? null
}

function suggestRule(txs: Tx[], label: string): RuleSuggestion | null {
  if (txs.length < 2) return null
  const conditions: RuleCondition[] = []
  const addCommon = (field: string, values: Array<string | null>) => {
    const value = commonValue(values)
    if (value) conditions.push({ field, op: 'eq', value })
  }
  addCommon('type', txs.map(tx => tx.type))
  addCommon('receivedCurrency', txs.map(tx => tx.receivedCurrency))
  addCommon('sentCurrency', txs.map(tx => tx.sentCurrency))
  addCommon('walletSourceName', txs.map(tx => tx.walletSourceName))
  addCommon('walletDestName', txs.map(tx => tx.walletDestName))
  addCommon('onchainSender', txs.map(tx => senderFromDescription(tx.description)))
  if (conditions.length < 2) return null
  const token = conditions.find(condition => condition.field === 'receivedCurrency' || condition.field === 'sentCurrency')?.value
  return { name: `${label}: ${token ?? conditions[0].value}`, label, conditions }
}

interface WalletOption { id: number; name: string }
interface NexoFixCandidate {
  id: number; version: string; date: string
  sentAmount: number | null; sentCurrency: string | null; receivedAmount: number | null; receivedCurrency: string | null
  current: { type: string; label: string | null; source: string | null; dest: string | null }
  proposed: { type: string; label: string; source: string | null; dest: string | null }
}

export default function Transactions() {
  const [txs, setTxs] = useState<Tx[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [bulkLabel, setBulkLabel] = useState('')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [ruleSuggestion, setRuleSuggestion] = useState<RuleSuggestion | null>(null)
  const [applySuggestedRule, setApplySuggestedRule] = useState(true)
  const [overrideLabelsRetroactively, setOverrideLabelsRetroactively] = useState(false)
  const [savingSuggestedRule, setSavingSuggestedRule] = useState(false)
  const [ruleResult, setRuleResult] = useState<string | null>(null)
  const [walletOptions, setWalletOptions] = useState<WalletOption[]>([])
  const [merging, setMerging] = useState(false)
  const [nexoProCount, setNexoProCount] = useState(0)
  const [nexoProFixing, setNexoProFixing] = useState(false)
  const [nexoProPreview, setNexoProPreview] = useState<NexoFixCandidate[] | null>(null)
  const [nexoProError, setNexoProError] = useState<string | null>(null)
  const [autoMatching, setAutoMatching] = useState(false)
  const [autoMatchResult, setAutoMatchResult] = useState<{ applied: number; candidates: number } | null>(null)

  const dateFromRef = useRef<HTMLInputElement>(null)
  const dateToRef = useRef<HTMLInputElement>(null)
  const [sortCol, setSortCol] = useState<TxSortCol>('date')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const toggleSort = (col: TxSortCol) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortCol(col); setSortDir('desc') }
    setPage(1)
  }
  const sortArrow = (col: TxSortCol) => sortCol === col ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ' ⇅'

  const [filters, setFilters] = useState({
    types: [] as string[], labels: [] as string[], walletIds: [] as string[],
    currency: '', from: '', to: '', q: '', unlabeled: false,
  })

  const walletSnapshot = useSnapshot<WalletOption[]>('/api/wallets')
  useEffect(() => {
    if (Array.isArray(walletSnapshot.data)) setWalletOptions(walletSnapshot.data)
  }, [walletSnapshot.data])

  // Check for Nexo <-> Nexo Pro unlabeled transfers
  useEffect(() => {
    fetch('/api/transactions/fix-nexo-pro')
      .then(r => r.json())
      .then(d => setNexoProCount(d.total ?? 0))
      .catch(() => {})
  }, [])

  const runAutoMatch = async () => {
    setAutoMatching(true)
    setAutoMatchResult(null)
    try {
      const res = await fetch('/api/transfer-match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_auto_match' }),
      })
      const d = await res.json()
      setAutoMatchResult({ applied: d.applied, candidates: d.candidates })
      load()
    } finally {
      setAutoMatching(false)
    }
  }

  const fixNexoPro = async () => {
    setNexoProFixing(true)
    setNexoProError(null)
    try {
      const response = await fetch('/api/transactions/fix-nexo-pro', { cache: 'no-store' })
      const preview = await response.json()
      if (!response.ok) throw new Error(preview.error ?? 'Anteprima non disponibile')
      if (preview.truncated) throw new Error('Troppi candidati: verifica un gruppo più piccolo prima di applicare.')
      setNexoProPreview(preview.candidates)
    } catch (error) {
      setNexoProError((error as Error).message)
    } finally {
      setNexoProFixing(false)
    }
  }

  const approveNexoPro = async () => {
    if (!nexoProPreview?.length) return
    setNexoProFixing(true)
    setNexoProError(null)
    try {
      const response = await fetch('/api/transactions/fix-nexo-pro', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: true, candidates: nexoProPreview.map(({ id, version }) => ({ id, version })) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Fix non applicato')
      setNexoProPreview(null)
      setNexoProCount(0)
      load()
    } catch (error) {
      setNexoProPreview(null)
      setNexoProError((error as Error).message)
    } finally {
      setNexoProFixing(false)
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    const p = new URLSearchParams({ page: String(page), limit: '200', sortBy: sortCol, sortDir })
    if (filters.types.length) p.set('type', filters.types.join(','))
    if (filters.labels.length) p.set('label', filters.labels.join(','))
    if (filters.walletIds.length) p.set('wallet_id', filters.walletIds.join(','))
    if (filters.currency) p.set('currency', filters.currency)
    if (filters.from) p.set('from', filters.from)
    if (filters.to) p.set('to', filters.to)
    if (filters.q) p.set('q', filters.q)
    if (filters.unlabeled) p.set('unlabeled', '1')
    const res = await fetch(`/api/transactions?${p}`)
    const data = await res.json()
    setTxs(data.data)
    setTotal(data.total)
    setPages(data.pages)
    setLoading(false)
  }, [page, filters, sortCol, sortDir])

  useEffect(() => { load() }, [load])

  const setLabel = async (id: number, label: string | null) => {
    await fetch(`/api/transactions/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    })
    load()
  }

  const applyBulkLabel = async () => {
    if (!bulkLabel || selected.size === 0) return
    const selectedTxs = txs.filter(t => selected.has(t.id))
    const response = await fetch('/api/transactions/bulk', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: Array.from(selected), label: bulkLabel }),
    })
    if (!response.ok) return
    setRuleSuggestion(suggestRule(selectedTxs, bulkLabel))
    setApplySuggestedRule(true)
    setOverrideLabelsRetroactively(false)
    setSelected(new Set())
    load()
  }

  const saveSuggestedRule = async () => {
    if (!ruleSuggestion) return
    setSavingSuggestedRule(true)
    try {
      const created = await fetch('/api/rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: ruleSuggestion.name,
          priority: 100,
          conditions: ruleSuggestion.conditions,
          actionLabel: ruleSuggestion.label,
        }),
      })
      if (!created.ok) throw new Error('save failed')
      const rule = await created.json()
      if (applySuggestedRule) {
        const applied = await fetch('/api/rules/apply', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ruleId: rule.id, onlyUnlabeled: !overrideLabelsRetroactively }),
        })
        const result = await applied.json()
        setRuleResult(`Regola salvata; ${result.applied ?? 0} tx aggiornate retroattivamente.`)
      } else {
        setRuleResult('Regola salvata. Sarà applicata alle prossime sync.')
      }
      setRuleSuggestion(null)
      load()
    } finally {
      setSavingSuggestedRule(false)
    }
  }

  const bulkDelete = async () => {
    await fetch('/api/transactions/bulk', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: Array.from(selected) }),
    })
    setSelected(new Set()); setShowDeleteConfirm(false); load()
  }

  // Merge exactly 2 selected tx into transfer
  const mergeAsTransfer = async () => {
    const ids = Array.from(selected)
    if (ids.length !== 2) return
    setMerging(true)
    const [a, b] = ids.map(id => txs.find(t => t.id === id)!)
    // Determine which is send and which is receive
    const sendId = a.sentAmount ? a.id : b.id
    const recvId = a.sentAmount ? b.id : a.id
    await fetch('/api/transfer-match', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mark_transfer', sendId, recvId }),
    })
    setMerging(false); setSelected(new Set()); load()
  }

  const toggleSelect = (id: number) => {
    setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  const toggleAll = () => {
    if (selected.size === txs.length) setSelected(new Set())
    else setSelected(new Set(txs.map(t => t.id)))
  }
  const markSpam = async (currency: string) => {
    await fetch('/api/spam-assets', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: currency, reason: 'marcato manualmente da transazioni' }),
    })
  }

  const walletOpts = walletOptions.map(w => ({ value: String(w.id), label: w.name }))
  const selectedTxsList = txs.filter(t => selected.has(t.id))
  const canMerge = selected.size === 2 &&
    selectedTxsList.some(t => t.sentAmount) && selectedTxsList.some(t => t.receivedAmount)

  return (
    <div className="space-y-4 max-w-full">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-white">Transazioni <span className="text-[#64748b] font-normal text-base">({total.toLocaleString()})</span></h1>
      </div>

      {/* Nexo Pro fix banner */}
      {nexoProCount > 0 && (
        <div className="bg-[#431407] border border-[#dc2626]/40 rounded-xl p-3 flex items-center gap-3 text-sm flex-wrap">
          <span className="text-xl">⚠️</span>
          <div className="flex-1 min-w-0">
            <span className="text-[#fca5a5] font-medium">{nexoProCount} transazioni Nexo</span>
            <span className="text-[#fca5a5]/80"> sembrano trasferimenti da/verso <strong>Nexo Pro</strong> importati come deposit/withdrawal — vanno convertiti in transfer.</span>
            <div className="text-[#f87171]/60 text-xs mt-0.5">ℹ️ Quando importerai Nexo Pro in futuro, queste saranno già segnate come transfer e non creeranno duplicati.</div>
          </div>
          <button
            onClick={fixNexoPro}
            disabled={nexoProFixing}
            className="bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-50 text-white text-sm px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap"
          >
            {nexoProFixing ? 'Fix...' : '🔧 Fix automatico'}
          </button>
          <button onClick={() => setNexoProCount(0)} className="text-[#64748b] hover:text-white shrink-0">✕</button>
        </div>
      )}

      {nexoProError && <div role="alert" className="text-sm text-red-300">{nexoProError}</div>}
      {nexoProPreview && (
        <section role="dialog" aria-label="Anteprima fix Nexo Pro" className="rounded-xl border border-[#252d3d] bg-[#161b27] p-4 space-y-3 text-sm text-slate-300">
          <h2 className="font-semibold text-white">Anteprima sola lettura — {nexoProPreview.length} candidati</h2>
          <p>Nessuna modifica applicata. Verifica importi, direzione e classificazione proposta.</p>
          <div className="max-h-96 overflow-auto space-y-2">
            {nexoProPreview.map(candidate => (
              <article key={candidate.id} className="rounded border border-[#252d3d] p-3 space-y-1">
                <div>#{candidate.id} · {candidate.date}</div>
                <div>Inviato: {candidate.sentAmount == null ? '—' : `${candidate.sentAmount} ${candidate.sentCurrency}`} · Ricevuto: {candidate.receivedAmount == null ? '—' : `${candidate.receivedAmount} ${candidate.receivedCurrency}`}</div>
                <div>Direzione attuale: {candidate.current.source ?? 'non indicata'} → {candidate.current.dest ?? 'non indicata'}</div>
                <div>Proposta: {candidate.proposed.source ?? 'non indicata'} → {candidate.proposed.dest ?? 'non indicata'}</div>
                <div>{candidate.current.type} / {candidate.current.label ?? 'senza label'} → {candidate.proposed.type} / {candidate.proposed.label}</div>
              </article>
            ))}
          </div>
          <div className="flex gap-3">
            <button onClick={approveNexoPro} disabled={nexoProFixing || !nexoProPreview.length} aria-busy={nexoProFixing} className="min-h-11 rounded-lg bg-[#dc2626] px-4 text-white disabled:opacity-50">{nexoProFixing ? 'Applicazione...' : 'Approva e applica'}</button>
            <button onClick={() => setNexoProPreview(null)} disabled={nexoProFixing} className="min-h-11 px-4">Annulla</button>
          </div>
        </section>
      )}

      {/* Filters */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-3 flex flex-wrap gap-2 items-center">
        <input
          placeholder="Cerca..."
          value={filters.q}
          onChange={e => setFilters(f => ({ ...f, q: e.target.value }))}
          className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-1.5 text-sm text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] w-full sm:w-40"
          onKeyDown={e => e.key === 'Enter' && load()}
        />
        <MultiSelect
          label="Tipi"
          options={TYPES.map(t => ({ value: t, label: t }))}
          selected={filters.types}
          onChange={v => { setFilters(f => ({ ...f, types: v })); setPage(1) }}
        />
        <MultiSelect
          label="Label"
          options={LABELS.map(l => ({ value: l, label: l }))}
          selected={filters.labels}
          onChange={v => { setFilters(f => ({ ...f, labels: v })); setPage(1) }}
        />
        <MultiSelect
          label="Wallet"
          options={walletOpts}
          selected={filters.walletIds}
          onChange={v => { setFilters(f => ({ ...f, walletIds: v })); setPage(1) }}
        />
        <input
          placeholder="Valuta (es. NEXO)"
          value={filters.currency}
          onChange={e => setFilters(f => ({ ...f, currency: e.target.value }))}
          className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-1.5 text-sm text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] w-full sm:w-32"
        />
        <div className="flex items-center gap-0.5">
          <input ref={dateFromRef} type="date" value={filters.from} onChange={e => setFilters(f => ({ ...f, from: e.target.value }))}
            className="bg-[#0f1117] border border-[#252d3d] rounded-l-lg px-2 py-1.5 text-sm text-white focus:outline-none focus:border-[#3b82f6]" />
          <button onClick={() => dateFromRef.current?.showPicker?.()} title="Apri calendario"
            className="bg-[#0f1117] border border-l-0 border-[#252d3d] rounded-r-lg px-2 py-1.5 text-[#475569] hover:text-white hover:bg-[#1e2535] transition-colors">📅</button>
        </div>
        <div className="flex items-center gap-0.5">
          <input ref={dateToRef} type="date" value={filters.to} onChange={e => setFilters(f => ({ ...f, to: e.target.value }))}
            className="bg-[#0f1117] border border-[#252d3d] rounded-l-lg px-2 py-1.5 text-sm text-white focus:outline-none focus:border-[#3b82f6]" />
          <button onClick={() => dateToRef.current?.showPicker?.()} title="Apri calendario"
            className="bg-[#0f1117] border border-l-0 border-[#252d3d] rounded-r-lg px-2 py-1.5 text-[#475569] hover:text-white hover:bg-[#1e2535] transition-colors">📅</button>
        </div>
        <label className="flex items-center gap-1.5 text-sm text-[#94a3b8] cursor-pointer">
          <input type="checkbox" checked={filters.unlabeled} onChange={e => setFilters(f => ({ ...f, unlabeled: e.target.checked }))} />
          Senza label
        </label>
        <button onClick={() => { setFilters({ types: [], labels: [], walletIds: [], currency: '', from: '', to: '', q: '', unlabeled: false }); setPage(1) }}
          className="text-xs text-[#475569] hover:text-white px-2 py-1.5 rounded transition-colors">
          Reset
        </button>
        <button onClick={load} className="ml-auto text-sm bg-[#3b82f6] hover:bg-[#2563eb] text-white px-3 py-1.5 rounded-lg transition-colors">
          Filtra
        </button>
        <button onClick={runAutoMatch} disabled={autoMatching}
          className="text-sm bg-[#0f766e] hover:bg-[#0d9488] disabled:opacity-50 text-white px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap">
          {autoMatching ? '⏳ Matching...' : '🔗 Auto-Match Transfer'}
        </button>
      </div>
      {autoMatchResult && (
        <div className="bg-[#0f2d2b] border border-[#0f766e] rounded-xl px-4 py-2 flex items-center gap-3 text-sm">
          <span className="text-[#2dd4bf]">✅ Auto-match completato: <strong>{autoMatchResult.applied}</strong> transfer applicati su {autoMatchResult.candidates} candidati trovati.</span>
          <button onClick={() => setAutoMatchResult(null)} className="text-[#64748b] hover:text-white ml-auto">✕</button>
        </div>
      )}

      {/* Bulk actions */}
      {selected.size > 0 && (
        <div className="bg-[#1e3a8a] border border-[#2563eb] rounded-xl p-3 flex flex-wrap items-center gap-3">
          <span className="text-sm text-white font-medium">{selected.size} selezionate</span>

          {/* Merge as transfer — only when exactly 2 with send+recv */}
          {canMerge && (
            <button onClick={mergeAsTransfer} disabled={merging}
              className="bg-[#7c3aed] hover:bg-[#6d28d9] disabled:opacity-50 text-white text-sm px-3 py-1 rounded-lg transition-colors">
              🔗 Unisci in Transfer
            </button>
          )}

          <select value={bulkLabel} onChange={e => setBulkLabel(e.target.value)}
            className="bg-[#161b27] border border-[#252d3d] rounded-lg px-2 py-1 text-sm text-white focus:outline-none">
            <option value="">Label...</option>
            {LABELS.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
          <button onClick={applyBulkLabel} disabled={!bulkLabel}
            className="bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white text-sm px-3 py-1 rounded-lg transition-colors">
            Applica label
          </button>
          <div className="h-4 w-px bg-[#3b82f6]/50" />
          {!showDeleteConfirm ? (
            <button onClick={() => setShowDeleteConfirm(true)}
              className="bg-[#dc2626] hover:bg-[#b91c1c] text-white text-sm px-3 py-1 rounded-lg transition-colors">
              🗑 Elimina
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-sm text-[#fca5a5]">Elimina {selected.size} tx?</span>
              <button onClick={bulkDelete} className="bg-[#dc2626] hover:bg-[#b91c1c] text-white text-xs px-2 py-1 rounded">Sì, elimina</button>
              <button onClick={() => setShowDeleteConfirm(false)} className="text-[#94a3b8] text-xs hover:text-white">Annulla</button>
            </div>
          )}
          <button onClick={() => setSelected(new Set())} className="text-[#94a3b8] hover:text-white text-sm ml-auto">✕</button>
        </div>
      )}

      {ruleResult && (
        <div className="bg-[#10b981]/10 border border-[#10b981]/30 rounded-xl px-4 py-2 flex items-center gap-3 text-sm text-[#a7f3d0]">
          {ruleResult}<button onClick={() => setRuleResult(null)} className="ml-auto text-[#64748b] hover:text-white">✕</button>
        </div>
      )}

      {/* Rule suggestion after manual bulk labeling */}
      {ruleSuggestion && (
        <div className="bg-[#0f1117] border border-[#3b82f6]/40 rounded-xl p-4 space-y-3 text-sm">
          <div className="flex items-start gap-3">
            <span className="text-[#3b82f6] text-lg">💡</span>
            <div className="flex-1">
              <div className="text-white font-medium">Salvare regola proposta?</div>
              <div className="text-[#94a3b8] mt-0.5">Derivata solo dai valori comuni alle tx selezionate.</div>
            </div>
            <button onClick={() => setRuleSuggestion(null)} className="text-[#475569] hover:text-white">✕</button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {ruleSuggestion.conditions.map(condition => (
              <span key={`${condition.field}-${condition.value}`} className="bg-[#1e2535] text-[#cbd5e1] px-2 py-1 rounded text-xs">
                {condition.field} {condition.op} <strong className="text-white">{condition.value}</strong>
              </span>
            ))}
            <span className="bg-[#1e3a8a] text-[#bfdbfe] px-2 py-1 rounded text-xs">→ {ruleSuggestion.label}</span>
          </div>
          <label className="flex items-center gap-2 text-[#cbd5e1] cursor-pointer">
            <input type="checkbox" checked={applySuggestedRule} onChange={e => setApplySuggestedRule(e.target.checked)} />
            Applica retroattivamente
          </label>
          {applySuggestedRule && (
            <label className="flex items-center gap-2 text-xs text-[#94a3b8] ml-6 cursor-pointer">
              <input type="checkbox" checked={overrideLabelsRetroactively} onChange={e => setOverrideLabelsRetroactively(e.target.checked)} />
              Sovrascrivi anche label esistenti (default: solo senza label)
            </label>
          )}
          <div className="flex gap-2">
            <button onClick={saveSuggestedRule} disabled={savingSuggestedRule}
              className="bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white px-3 py-1.5 rounded-lg transition-colors">
              {savingSuggestedRule ? 'Salvataggio...' : 'Salva regola'}
            </button>
            <a href="/rules" className="bg-[#1e2535] hover:bg-[#252d3d] text-[#cbd5e1] px-3 py-1.5 rounded-lg">Modifica in Regole</a>
          </div>
        </div>
      )}

      {/* Transactions: cards on mobile/tablet, table only on wide screens. */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
        <div className="2xl:hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[#252d3d] px-3 py-2">
            <label className="flex min-h-11 items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={txs.length > 0 && txs.every(tx => selected.has(tx.id))} onChange={toggleAll} />
              Seleziona pagina
            </label>
            <div className="flex items-center gap-2">
              <select
                aria-label="Ordina transazioni"
                value={sortCol}
                onChange={e => { setSortCol(e.target.value as TxSortCol); setPage(1) }}
                className="min-h-11 rounded-lg border border-[#252d3d] bg-[#0f1117] px-2 text-sm text-slate-300"
              >
                <option value="date">Data</option>
                <option value="sent">Inviato</option>
                <option value="received">Ricevuto</option>
                <option value="pnl">PnL</option>
                <option value="net">Net</option>
              </select>
              <button
                onClick={() => { setSortDir(dir => dir === 'asc' ? 'desc' : 'asc'); setPage(1) }}
                aria-label={sortDir === 'asc' ? 'Ordine crescente' : 'Ordine decrescente'}
                className="min-h-11 min-w-11 rounded-lg bg-[#1e2535] text-slate-300"
              >
                {sortDir === 'asc' ? '↑' : '↓'}
              </button>
            </div>
          </div>

          {loading ? (
            <div className="px-3 py-8 text-center text-[#64748b]">Caricamento...</div>
          ) : txs.length === 0 ? (
            <div className="px-3 py-8 text-center text-[#64748b]">Nessuna transazione</div>
          ) : (
            <div className="divide-y divide-[#252d3d]">
              {txs.map(tx => (
                <article key={tx.id} className={`p-3 ${selected.has(tx.id) ? 'bg-[#1e3a8a]/20' : ''} ${tx.isAnomaly ? 'border-l-2 border-l-[#ef4444]' : ''}`}>
                  <div className="flex items-start gap-3">
                    <label className="flex min-h-11 min-w-11 items-center justify-center" aria-label={`Seleziona transazione ${tx.id}`}>
                      <input type="checkbox" checked={selected.has(tx.id)} onChange={() => toggleSelect(tx.id)} />
                    </label>
                    <div className="min-w-0 flex-1 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-medium text-slate-200">{tx.date.slice(0, 16).replace('T', ' ')}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            <span className="rounded bg-[#1e2535] px-2 py-0.5 text-xs text-slate-300">{tx.type}</span>
                            {tx.label && <span className={`rounded px-2 py-0.5 text-xs ${LABEL_COLORS[tx.label] ?? 'bg-slate-800 text-slate-300'}`}>{tx.label}</span>}
                          </div>
                        </div>
                        <select
                          aria-label={`Label transazione ${tx.id}`}
                          value={tx.label ?? ''}
                          onChange={e => setLabel(tx.id, e.target.value || null)}
                          className="min-h-11 max-w-full rounded-lg border border-[#252d3d] bg-[#0f1117] px-2 text-xs text-slate-300"
                        >
                          <option value="">Senza label</option>
                          {LABELS.map(l => <option key={l} value={l}>{l}</option>)}
                        </select>
                      </div>

                      <div className="rounded-lg bg-[#0f1117]/70 p-3 text-sm">
                        <div className="break-words text-slate-300">
                          {tx.walletSourceName && tx.walletDestName
                            ? `${shortWallet(tx.walletSourceName)} → ${shortWallet(tx.walletDestName)}`
                            : tx.walletSourceName ? shortWallet(tx.walletSourceName)
                            : tx.walletDestName ? `→ ${shortWallet(tx.walletDestName)}`
                            : 'Wallet non disponibile'}
                        </div>
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <div className="text-[11px] uppercase tracking-wide text-slate-400">Inviato</div>
                            <div className="break-words text-slate-200">{tx.sentAmount != null ? `${fmtAmt(tx.sentAmount)} ${tx.sentCurrency ?? ''}` : '—'}</div>
                            {tx.sentValueEur != null ? <div className="text-xs text-slate-400">{fmt(tx.sentValueEur)}</div> : null}
                          </div>
                          <div>
                            <div className="text-[11px] uppercase tracking-wide text-slate-400">Ricevuto</div>
                            <div className="break-words text-slate-200">{tx.receivedAmount != null ? `${fmtAmt(tx.receivedAmount)} ${tx.receivedCurrency ?? ''}` : '—'}</div>
                            {tx.receivedValueEur != null ? <div className="text-xs text-slate-400">{fmt(tx.receivedValueEur)}</div> : null}
                          </div>
                        </div>
                      </div>

                      <details className="rounded-lg border border-[#252d3d] bg-[#0f1117]/40">
                        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 text-sm text-slate-300">
                          Dettagli fiscali e note <span aria-hidden="true">⌄</span>
                        </summary>
                        <div className="grid grid-cols-2 gap-3 border-t border-[#252d3d] p-3 text-sm">
                          <div><div className="text-xs text-slate-400">PnL</div><div className={(tx.pnlRealized ?? 0) >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}>{tx.pnlRealized !== null ? fmt(tx.pnlRealized) : '—'}</div></div>
                          <div><div className="text-xs text-slate-400">Net</div><div className={(tx.netValue ?? 0) >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}>{tx.netValue !== null ? fmt(tx.netValue) : '—'}</div></div>
                          <div><div className="text-xs text-slate-400">PnL anno</div><div className="text-slate-300">{tx.runningPnlYear !== null ? fmt(tx.runningPnlYear) : '—'}</div></div>
                          <div><div className="text-xs text-slate-400">PnL cumulativo</div><div className="text-slate-300">{tx.runningPnl !== null ? fmt(tx.runningPnl) : '—'}</div></div>
                          <div className="col-span-2 flex min-w-0 items-start gap-2 border-t border-[#252d3d] pt-3">
                            {(tx.receivedCurrency || tx.sentCurrency) && (
                              <button onClick={() => { const cur = tx.receivedCurrency ?? tx.sentCurrency ?? ''; if (cur && confirm(`Marca "${cur}" come spam?`)) markSpam(cur) }} title="Marca valuta come spam" className="min-h-11 min-w-11 rounded-lg bg-[#1e2535] text-[#f59e0b]">🚫</button>
                            )}
                            <p className="min-w-0 flex-1 break-words text-xs text-slate-400">{tx.description ?? tx.txHash ?? '—'}</p>
                          </div>
                        </div>
                      </details>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="hidden max-h-[calc(100vh-280px)] overflow-y-auto 2xl:block">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-[#161b27]">
              <tr className="border-b border-[#252d3d] text-[#64748b] text-xs uppercase tracking-wide">
                <th className="px-3 py-3 text-left w-8">
                  <input type="checkbox" checked={txs.length > 0 && txs.every(tx => selected.has(tx.id))} onChange={toggleAll} />
                </th>
                <th className="px-3 py-3 text-left cursor-pointer hover:text-white select-none" onClick={() => toggleSort('date')}>Data{sortArrow('date')}</th>
                <th className="px-3 py-3 text-left">Tipo</th>
                <th className="px-3 py-3 text-left">Label</th>
                <th className="px-3 py-3 text-left">Wallet</th>
                <th className="px-3 py-3 text-left cursor-pointer hover:text-white select-none" onClick={() => toggleSort('sent')}>Inviato{sortArrow('sent')}</th>
                <th className="px-3 py-3 text-left cursor-pointer hover:text-white select-none" onClick={() => toggleSort('received')}>Ricevuto{sortArrow('received')}</th>
                <th className="px-3 py-3 text-right cursor-pointer hover:text-white select-none" onClick={() => toggleSort('pnl')}>PnL{sortArrow('pnl')}</th>
                <th className="px-3 py-3 text-right cursor-pointer hover:text-white select-none" onClick={() => toggleSort('net')}>Net{sortArrow('net')}</th>
                <th className="px-3 py-3 text-right text-[#475569]" title="PnL cumulativo anno corrente">PnL Anno ⓘ</th>
                <th className="px-3 py-3 text-right text-[#334155]" title="PnL cumulativo storico totale">PnL Cum. ⓘ</th>
                <th className="px-3 py-3 text-left">Note</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={12} className="px-3 py-8 text-center text-[#64748b]">Caricamento...</td></tr>
              ) : txs.length === 0 ? (
                <tr><td colSpan={12} className="px-3 py-8 text-center text-[#64748b]">Nessuna transazione</td></tr>
              ) : txs.map(tx => (
                <tr key={tx.id} className={`border-b border-[#1e2535] hover:bg-[#1e2535] transition-colors ${selected.has(tx.id) ? 'bg-[#1e3a8a]/20' : ''} ${tx.isAnomaly ? 'border-l-2 border-l-[#ef4444]' : ''}`}>
                  <td className="px-3 py-2.5">
                    <input type="checkbox" checked={selected.has(tx.id)} onChange={() => toggleSelect(tx.id)} />
                  </td>
                  <td className="px-3 py-2.5 text-[#94a3b8] whitespace-nowrap">{tx.date.slice(0, 16).replace('T', ' ')}</td>
                  <td className="px-3 py-2.5">
                    <span className="bg-[#1e2535] text-[#94a3b8] px-2 py-0.5 rounded text-xs">{tx.type}</span>
                  </td>
                  <td className="px-3 py-2.5">
                    <select value={tx.label ?? ''} onChange={e => setLabel(tx.id, e.target.value || null)}
                      className="bg-transparent text-xs focus:outline-none cursor-pointer">
                      <option value="">—</option>
                      {LABELS.map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2.5 text-[#64748b] text-xs">
                    {tx.walletSourceName && tx.walletDestName
                      ? <span title={`${tx.walletSourceName} → ${tx.walletDestName}`}>{shortWallet(tx.walletSourceName)} → {shortWallet(tx.walletDestName)}</span>
                      : tx.walletSourceName ? <span title={tx.walletSourceName}>{shortWallet(tx.walletSourceName)}</span>
                      : tx.walletDestName ? <span title={tx.walletDestName}>→ {shortWallet(tx.walletDestName)}</span>
                      : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-[#94a3b8]">
                    {tx.sentAmount ? `${fmtAmt(tx.sentAmount)} ${tx.sentCurrency ?? ''}` : '—'}
                    {tx.sentValueEur ? <span className="text-[#475569] ml-1 text-xs">{fmt(tx.sentValueEur)}</span> : null}
                  </td>
                  <td className="px-3 py-2.5 text-[#94a3b8]">
                    {tx.receivedAmount ? `${fmtAmt(tx.receivedAmount)} ${tx.receivedCurrency ?? ''}` : '—'}
                    {tx.receivedValueEur ? <span className="text-[#475569] ml-1 text-xs">{fmt(tx.receivedValueEur)}</span> : null}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono tabular-nums ${(tx.pnlRealized ?? 0) >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                    {tx.pnlRealized !== null ? fmt(tx.pnlRealized) : '—'}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono tabular-nums ${(tx.netValue ?? 0) >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                    {tx.netValue !== null ? fmt(tx.netValue) : '—'}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono tabular-nums text-xs ${(tx.runningPnlYear ?? 0) >= 0 ? 'text-[#10b981]/70' : 'text-[#ef4444]/70'}`}>
                    {tx.runningPnlYear !== null ? fmt(tx.runningPnlYear) : '—'}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono tabular-nums text-xs ${(tx.runningPnl ?? 0) >= 0 ? 'text-[#10b981]/40' : 'text-[#ef4444]/40'}`}>
                    {tx.runningPnl !== null ? fmt(tx.runningPnl) : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-[#475569] text-xs max-w-[200px]">
                    <div className="flex items-center gap-1">
                      {(tx.receivedCurrency || tx.sentCurrency) && (
                        <button
                          onClick={() => { const cur = tx.receivedCurrency ?? tx.sentCurrency ?? ''; if (cur && confirm(`Marca "${cur}" come spam?`)) markSpam(cur) }}
                          title="Marca valuta come spam"
                          className="text-[#334155] hover:text-[#f59e0b] shrink-0 transition-colors text-xs">🚫</button>
                      )}
                      <span className="truncate" title={tx.description ?? ''}>{tx.description ?? tx.txHash?.slice(0, 12) ?? '—'}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="px-4 py-3 border-t border-[#252d3d] flex items-center justify-between text-sm text-[#64748b]">
            <span>Pagina {page} di {pages}</span>
            <div className="flex gap-1">
              <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
                className="px-3 py-1 rounded bg-[#1e2535] hover:bg-[#252d3d] disabled:opacity-40 transition-colors">←</button>
              <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page === pages}
                className="px-3 py-1 rounded bg-[#1e2535] hover:bg-[#252d3d] disabled:opacity-40 transition-colors">→</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
