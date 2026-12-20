'use client'
import { useState, useRef, useCallback } from 'react'

type Format = 'koinly-wallets' | 'nexo' | 'koinly-excel' | 'unknown' | null

interface WalletPreview { name: string; chain: string; type: string; address: string | null }
interface Preview {
  format: Format
  totalRows: number
  wallets: WalletPreview[]
  typeStats: Record<string, number>
  labelStats: Record<string, number>
  dateFrom: string | null
  dateTo: string | null
}

interface SeedResult {
  format: string
  walletsCreated: number
  inserted: number
  skipped: number
  skippedOld?: number
  errors: number
  rulesSeeded: number
  autoRulesExtracted: number
  wiped: boolean
}

const FORMAT_LABELS: Record<string, { label: string; color: string; desc: string }> = {
  'koinly-wallets': { label: 'Koinly CSV (con wallet)', color: 'text-[#3b82f6]', desc: 'Formato completo con Wallet_Sorgente / Wallet_Destinazione — raccomandato per migrazione completa' },
  'nexo':           { label: 'Nexo CSV', color: 'text-[#8b5cf6]', desc: 'Export transazioni da Nexo / Nexo Pro' },
  'koinly-excel':   { label: 'Koinly CSV (senza wallet)', color: 'text-[#f59e0b]', desc: 'Export base senza colonne wallet (dall\'Excel)' },
  'unknown':        { label: 'Formato sconosciuto', color: 'text-[#ef4444]', desc: 'Intestazioni non riconosciute' },
}

const CHAIN_ICONS: Record<string, string> = {
  nexo: 'N', ethereum: '⟠', starknet: '✦', gnosis: '🦉', base: '🔵',
  scroll: '📜', cronos: '🔷', polygon: '🟣', arbitrum: '🔷', optimism: '🔴',
  solana: '◎', bitcoin: '₿', manual: '✎',
}

interface ImportFlowProps {
  variant: 'koinly' | 'nexo'
}

export default function ImportFlow({ variant }: ImportFlowProps) {
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [wipe, setWipe] = useState(false)
  const [seedRules, setSeedRules] = useState(true)
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<SeedResult | null>(null)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFile = useCallback(async (f: File) => {
    setFile(f)
    setPreview(null)
    setResult(null)
    setError('')
    setPreviewing(true)

    const fd = new FormData()
    fd.append('file', f)
    try {
      const res = await fetch('/api/import/preview', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) setError(data.error ?? 'Errore preview')
      else setPreview(data)
    } catch { setError('Errore di rete') }
    setPreviewing(false)
  }, [])

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false)
    const f = e.dataTransfer.files[0]
    if (f) handleFile(f)
  }

  const doImport = async () => {
    if (!file) return
    setImporting(true); setError('')
    const fd = new FormData()
    fd.append('file', file)
    if (variant === 'nexo') {
      fd.append('format', 'nexo')
    }
    else {
      fd.append('wipe', String(wipe))
      fd.append('seedRules', String(seedRules))
    }
    try {
      const res = await fetch(variant === 'nexo' ? '/api/import' : '/api/import/seed', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) setError(data.error ?? 'Errore import')
      else {
        setResult(variant === 'nexo' ? {
          ...data,
          walletsCreated: 0,
          rulesSeeded: 0,
          autoRulesExtracted: 0,
          wiped: false,
        } : data)
        setFile(null)
        setPreview(null)
      }
    } catch { setError('Errore di rete') }
    setImporting(false)
  }

  const seedDefaultRules = async () => {
    const res = await fetch('/api/rules/seed-defaults', { method: 'POST' })
    const d = await res.json()
    alert(`Seeded ${d.inserted} regole Koinly default (di ${d.total} totali, le duplicate sono state saltate)`)
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-white">
          {variant === 'nexo' ? 'Importa CSV Nexo' : 'Importa / Migra da Koinly'}
        </h1>
        {variant === 'koinly' && (
          <button onClick={seedDefaultRules}
            className="text-sm bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] px-3 py-1.5 rounded-lg transition-colors">
            ⚡ Seed regole Koinly default
          </button>
        )}
      </div>

      {/* How-to */}
      {variant === 'nexo' ? (
        <div className="bg-[#1e3a8a]/20 border border-[#2563eb]/30 rounded-xl p-4 space-y-2 text-sm">
          <div className="font-medium text-white">Come esportare il CSV da Nexo</div>
          <ol className="text-[#94a3b8] space-y-1 list-decimal list-inside">
            <li>Vai su <strong className="text-white">nexo.com → Transactions</strong></li>
            <li>Clicca <strong className="text-white">Export</strong> → <strong className="text-white">CSV</strong></li>
            <li>Carica sempre il CSV completo: vengono aggiunte solo le nuove transazioni</li>
            <li>Storico già presente e duplicati vengono saltati automaticamente</li>
          </ol>
        </div>
      ) : (
        <div className="bg-[#1e3a8a]/20 border border-[#2563eb]/30 rounded-xl p-4 space-y-2 text-sm">
          <div className="font-medium text-white">Come esportare il CSV completo da Koinly</div>
          <ol className="text-[#94a3b8] space-y-1 list-decimal list-inside">
            <li>Vai su <strong className="text-white">Koinly → Transactions</strong></li>
            <li>Clicca <strong className="text-white">Export</strong> → <strong className="text-white">CSV</strong> (non Excel)</li>
            <li>Assicurati che il CSV includa le colonne <code className="bg-[#1e2535] px-1 rounded">Wallet_Sorgente</code> / <code className="bg-[#1e2535] px-1 rounded">Wallet_Destinazione</code></li>
            <li>Importa qui sotto → i wallet vengono creati automaticamente</li>
          </ol>
        </div>
      )}

      {/* Drop zone */}
      <div
        onDragOver={e => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
          dragging ? 'border-[#3b82f6] bg-[#1e3a8a]/20' : 'border-[#252d3d] hover:border-[#3b82f6]'
        }`}
      >
        <input ref={inputRef} type="file" accept=".csv" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = '' }} />
        <div className="text-3xl mb-2">↑</div>
        {file ? (
          <div>
            <div className="text-white font-medium">{file.name}</div>
            <div className="text-[#64748b] text-sm">{(file.size / 1024).toFixed(1)} KB</div>
          </div>
        ) : (
          <div className="text-[#64748b]">Trascina il CSV qui o clicca per selezionare</div>
        )}
        {previewing && <div className="mt-2 text-[#3b82f6] text-sm animate-pulse">Analizzando...</div>}
      </div>

      {/* Preview */}
      {preview && (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
          {/* Format badge */}
          <div className="px-4 py-3 border-b border-[#252d3d] flex items-center gap-3">
            <span className={`font-semibold ${FORMAT_LABELS[preview.format ?? 'unknown']?.color}`}>
              {FORMAT_LABELS[preview.format ?? 'unknown']?.label}
            </span>
            <span className="text-[#64748b] text-sm">{preview.totalRows.toLocaleString()} righe</span>
            {preview.dateFrom && (
              <span className="text-[#475569] text-xs ml-auto">
                {preview.dateFrom} → {preview.dateTo}
              </span>
            )}
          </div>
          <div className="text-xs text-[#64748b] px-4 py-2 border-b border-[#1e2535]">
            {FORMAT_LABELS[preview.format ?? 'unknown']?.desc}
          </div>

          {/* Wallets */}
          {preview.wallets.length > 0 && (
            <div className="px-4 py-3 border-b border-[#1e2535]">
              <div className="text-xs text-[#64748b] uppercase tracking-wide mb-2">
                Wallet rilevati ({preview.wallets.length})
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {preview.wallets.map(w => (
                  <div key={w.name} className="flex items-center gap-2 bg-[#0f1117] rounded-lg px-3 py-1.5 text-xs">
                    <span className="w-5 text-center text-sm">{CHAIN_ICONS[w.chain] ?? '?'}</span>
                    <div>
                      <div className="text-white font-medium truncate max-w-[140px]">{w.name}</div>
                      <div className="text-[#475569]">{w.chain} · {w.type}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Type stats */}
          <div className="px-4 py-3 border-b border-[#1e2535]">
            <div className="text-xs text-[#64748b] uppercase tracking-wide mb-2">Tipi transazione</div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(preview.typeStats).sort((a,b)=>b[1]-a[1]).map(([t, n]) => (
                <span key={t} className="bg-[#1e2535] text-[#94a3b8] text-xs px-2 py-0.5 rounded">
                  {t} <span className="text-white font-medium">{n}</span>
                </span>
              ))}
            </div>
          </div>

          {/* Label stats */}
          {Object.keys(preview.labelStats).length > 0 && (
            <div className="px-4 py-3 border-b border-[#1e2535]">
              <div className="text-xs text-[#64748b] uppercase tracking-wide mb-2">Label esistenti</div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(preview.labelStats).sort((a,b)=>b[1]-a[1]).map(([l, n]) => (
                  <span key={l} className="bg-[#1e3a8a]/40 text-[#93c5fd] text-xs px-2 py-0.5 rounded">
                    {l} <span className="text-white font-medium">{n}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Options: only full Koinly migrations need destructive controls */}
          {variant === 'koinly' && (
            <div className="px-4 py-3 space-y-3">
              <div className="text-xs text-[#64748b] uppercase tracking-wide">Opzioni import</div>
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" checked={wipe} onChange={e => setWipe(e.target.checked)}
                  className="mt-0.5 accent-[#ef4444]" />
                <div>
                  <div className="text-sm text-white font-medium">Azzera database prima di importare</div>
                  <div className="text-xs text-[#ef4444]">⚠ Elimina tutte le transazioni e wallet esistenti — operazione irreversibile</div>
                </div>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" checked={seedRules} onChange={e => setSeedRules(e.target.checked)}
                  className="mt-0.5 accent-[#3b82f6]" />
                <div>
                  <div className="text-sm text-white font-medium">Importa regole Koinly default</div>
                  <div className="text-xs text-[#64748b]">Crea le regole di classificazione automatica equivalenti a Koinly</div>
                </div>
              </label>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="bg-[#ef4444]/10 border border-[#ef4444]/30 rounded-lg p-3 text-sm text-[#ef4444]">
          {error}
        </div>
      )}

      {preview && (
        <button onClick={doImport} disabled={importing || preview.format === 'unknown'}
          className="w-full bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white font-medium py-3 rounded-xl transition-colors text-sm">
          {importing
            ? '⟳ Importando...'
            : variant === 'nexo'
            ? 'Aggiungi nuove transazioni'
            : wipe
            ? '⚠ Azzera DB e importa'
            : `Importa ${preview.totalRows.toLocaleString()} transazioni`}
        </button>
      )}

      {/* Result */}
      {result && (
        <div className="bg-[#10b981]/10 border border-[#10b981]/30 rounded-xl p-4 space-y-3">
          <div className="text-[#10b981] font-semibold">
            ✓ Import completato{result.wiped ? ' (con reset DB)' : ''}
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-sm">
            {(variant === 'nexo' ? [
              { v: result.inserted, l: 'Nuove aggiunte', c: 'text-white' },
              { v: result.skipped, l: 'Duplicati saltati', c: 'text-[#64748b]' },
              { v: result.skippedOld ?? 0, l: 'Già nello storico', c: 'text-[#64748b]' },
              { v: result.errors, l: 'Errori', c: 'text-[#ef4444]' },
            ] : [
              { v: result.inserted, l: 'Importate', c: 'text-white' },
              { v: result.skipped, l: 'Saltate (dup)', c: 'text-[#64748b]' },
              { v: result.skippedOld ?? 0, l: 'Già nello storico', c: 'text-[#64748b]' },
              { v: result.errors, l: 'Errori', c: 'text-[#ef4444]' },
              { v: result.walletsCreated, l: 'Wallet', c: 'text-[#3b82f6]' },
              { v: result.rulesSeeded, l: 'Regole default', c: 'text-[#8b5cf6]' },
              { v: result.autoRulesExtracted, l: 'Regole auto', c: 'text-[#f59e0b]' },
            ]).map(({ v, l, c }) => (
              <div key={l} className="bg-[#161b27] rounded-lg p-2">
                <div className={`text-xl font-bold ${c}`}>{v}</div>
                <div className="text-[#475569] text-xs">{l}</div>
              </div>
            ))}
          </div>
          <div className="text-xs text-[#475569]">Formato: <span className="text-white">{result.format}</span></div>
          <div className="flex gap-2 text-sm">
            <a href="/transactions" className="text-[#3b82f6] hover:underline">→ Vedi transazioni</a>
            <a href="/dashboard" className="text-[#3b82f6] hover:underline">→ Dashboard</a>
            <a href="/rules" className="text-[#3b82f6] hover:underline">→ Gestisci regole</a>
          </div>
        </div>
      )}

      {/* Quick import (legacy, Koinly only) */}
      {variant === 'koinly' && (
        <details className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
          <summary className="px-4 py-3 cursor-pointer text-sm text-[#64748b] hover:text-white transition-colors">
            Import rapido (append, senza reset DB)
          </summary>
          <QuickImport defaultFormat="auto" />
        </details>
      )}
    </div>
  )
}

function QuickImport({ defaultFormat }: { defaultFormat: string }) {
  const [file, setFile] = useState<File | null>(null)
  const [format, setFormat] = useState(defaultFormat)
  const [fullHistory, setFullHistory] = useState(false)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ inserted: number; skipped: number; skippedOld: number; errors: number; total: number; format: string } | null>(null)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const doImport = async () => {
    if (!file) return
    setLoading(true); setError('')
    const fd = new FormData()
    fd.append('file', file); fd.append('format', format)
    fd.append('fullHistory', String(fullHistory))
    try {
      const res = await fetch('/api/import', { method: 'POST', body: fd })
      if (!res.ok) setError((await res.json()).error ?? 'Errore')
      else { setResult(await res.json()); setFile(null) }
    } catch { setError('Errore di rete') }
    setLoading(false)
  }

  return (
    <div className="p-4 space-y-3">
      <div className="flex gap-2">
        <input type="file" ref={inputRef} accept=".csv" className="hidden"
          onChange={e => setFile(e.target.files?.[0] ?? null)} />
        <button onClick={() => inputRef.current?.click()}
          className="flex-1 bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] text-sm px-3 py-2 rounded-lg transition-colors text-left truncate">
          {file ? file.name : 'Scegli CSV...'}
        </button>
        <select value={format} onChange={e => setFormat(e.target.value)}
          className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-2 text-sm text-white focus:outline-none">
          <option value="auto">Auto</option>
          <option value="koinly">Koinly</option>
          <option value="nexo">Nexo</option>
        </select>
      </div>
      <label className="flex items-center gap-2 text-xs text-[#64748b] cursor-pointer">
        <input type="checkbox" checked={fullHistory} onChange={e => setFullHistory(e.target.checked)} />
        Importa storico completo (ignora filtro anti-duplicati sulla data)
      </label>
      {error && <div className="text-xs text-[#ef4444]">{error}</div>}
      {result && (
        <div className="text-xs text-[#10b981]">
          ✓ {result.inserted} importate, {result.skipped} duplicati saltati, {result.skippedOld} scartate perché precedenti allo storico già presente, {result.errors} errori ({result.format})
        </div>
      )}
      <button onClick={doImport} disabled={!file || loading}
        className="bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white text-sm px-4 py-2 rounded-lg transition-colors">
        {loading ? 'Importando...' : 'Importa'}
      </button>
    </div>
  )
}
