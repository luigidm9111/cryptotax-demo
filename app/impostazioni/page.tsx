'use client'
import { useState } from 'react'
import Link from 'next/link'
import PushSettings from '@/app/components/PushSettings'

export default function ImpostazioniPage() {
  const [resetStatus, setResetStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [resetResult, setResetResult] = useState<{ transactions: number; wallets: number } | null>(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [pwCurrent, setPwCurrent] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwConfirm, setPwConfirm] = useState('')
  const [pwStatus, setPwStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [pwMsg, setPwMsg] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')

  async function handleExportDb() {
    setExporting(true)
    setExportError('')
    try {
      const queued=await fetch('/api/settings/export-db',{method:'POST'})
      if(!queued.ok) throw new Error('Esportazione database non riuscita')
      const {taskId}=await queued.json()
      let response=await fetch(`/api/settings/export-db?taskId=${taskId}`)
      while(response.status===202) {
        await new Promise(resolve=>setTimeout(resolve,5000))
        response=await fetch(`/api/settings/export-db?taskId=${taskId}`)
      }
      if (!response.ok) throw new Error('Esportazione database non riuscita')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `crypto-tax-${new Date().toISOString().slice(0, 10)}.db`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error: unknown) {
      setExportError(error instanceof Error ? error.message : 'Errore di esportazione')
    } finally {
      setExporting(false)
    }
  }

  async function handleReset() {
    const ok = window.confirm(
      'ATTENZIONE: questa operazione cancella TUTTE le transazioni e TUTTI i wallet dal database locale.\n\nProcedere?'
    )
    if (!ok) return

    setResetStatus('loading')
    setResetResult(null)
    setErrorMsg('')

    try {
      const res = await fetch('/api/settings/reset', {
        method: 'POST',
        headers: { 'x-confirm': 'reset' },
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Errore sconosciuto')
      setResetResult(data.deleted)
      setResetStatus('done')
    } catch (e: unknown) {
      setErrorMsg(e instanceof Error ? e.message : 'Errore')
      setResetStatus('error')
    }
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-white">Impostazioni</h1>
      <PushSettings />

      {/* ── RESET DATI ─────────────────────────────────────── */}
      <section className="bg-[#161b27] border border-red-900/50 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <span className="text-red-400 text-xl">⚠</span>
          <h2 className="text-lg font-semibold text-white">Reset Dati</h2>
        </div>
        <p className="text-sm text-[#94a3b8]">
          Cancella <strong className="text-white">tutte le transazioni</strong> e{' '}
          <strong className="text-white">tutti i wallet</strong> dal database locale.
          Le regole, gli asset spam e i prezzi manuali vengono preservati.
          Dopo il reset dovrai reimportare i dati da Koinly CSV.
        </p>

        <button
          onClick={handleReset}
          disabled={resetStatus === 'loading'}
          className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 disabled:opacity-50 text-white text-sm font-medium transition-colors"
        >
          {resetStatus === 'loading' ? 'Reset in corso…' : '🗑 Reset completo'}
        </button>

        {resetStatus === 'done' && resetResult && (
          <div className="text-sm bg-green-900/30 border border-green-700/40 rounded-lg px-4 py-3 text-green-300">
            ✓ Reset completato — {resetResult.transactions.toLocaleString()} transazioni e{' '}
            {resetResult.wallets} wallet eliminati.
          </div>
        )}
        {resetStatus === 'error' && (
          <div className="text-sm bg-red-900/30 border border-red-700/40 rounded-lg px-4 py-3 text-red-300">
            ✗ {errorMsg}
          </div>
        )}
      </section>

      {/* ── IMPORT KOINLY ──────────────────────────────────── */}
      <section className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 space-y-3">
        <h2 className="text-lg font-semibold text-white">Import Koinly CSV</h2>
        <p className="text-sm text-[#94a3b8]">
          Dopo il reset, esegui lo script di import da terminale oppure vai alla pagina Import.
        </p>
        <div className="bg-[#0f1117] rounded-lg px-4 py-3 text-xs font-mono text-[#64748b]">
          node koinly-import.mjs
        </div>
        <Link
          href="/import"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1e3a8a] hover:bg-blue-700 text-white text-sm font-medium transition-colors"
        >
          ↑ Vai a Import CSV
        </Link>
      </section>

      {/* ── CAMBIA PASSWORD ────────────────────────────────── */}
      <section className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 space-y-4">
        <h2 className="text-lg font-semibold text-white">Cambia Password</h2>
        <p className="text-sm text-[#94a3b8]">
          La password viene salvata con hash scrypt. Massimo 5 tentativi ogni 15 minuti.
        </p>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-[#64748b] mb-1 block">Password attuale</label>
            <input
              type="password"
              value={pwCurrent}
              onChange={e => setPwCurrent(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
            />
          </div>
          <div>
            <label className="text-xs text-[#64748b] mb-1 block">Nuova password (min 8 caratteri)</label>
            <input
              type="password"
              value={pwNew}
              onChange={e => setPwNew(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
            />
          </div>
          <div>
            <label className="text-xs text-[#64748b] mb-1 block">Conferma nuova password</label>
            <input
              type="password"
              value={pwConfirm}
              onChange={e => setPwConfirm(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
            />
          </div>
        </div>
        <button
          onClick={async () => {
            if (!pwCurrent || !pwNew) { setPwMsg('Compila tutti i campi'); setPwStatus('error'); return }
            if (pwNew.length < 8) { setPwMsg('Minimo 8 caratteri'); setPwStatus('error'); return }
            if (pwNew !== pwConfirm) { setPwMsg('Le password non coincidono'); setPwStatus('error'); return }
            setPwStatus('loading'); setPwMsg('')
            try {
              const res = await fetch('/api/auth/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ currentPassword: pwCurrent, newPassword: pwNew }),
              })
              const data = await res.json()
              if (!res.ok) throw new Error(data.error ?? 'Errore')
              setPwStatus('done'); setPwMsg('Password aggiornata!')
              setPwCurrent(''); setPwNew(''); setPwConfirm('')
            } catch (e: unknown) {
              setPwStatus('error'); setPwMsg(e instanceof Error ? e.message : 'Errore')
            }
          }}
          disabled={pwStatus === 'loading'}
          className="px-4 py-2 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white text-sm font-medium transition-colors"
        >
          {pwStatus === 'loading' ? 'Salvataggio…' : '🔒 Salva password'}
        </button>
        {pwStatus === 'done' && (
          <div className="text-sm bg-green-900/30 border border-green-700/40 rounded-lg px-4 py-3 text-green-300">✓ {pwMsg}</div>
        )}
        {pwStatus === 'error' && (
          <div className="text-sm bg-red-900/30 border border-red-700/40 rounded-lg px-4 py-3 text-red-300">✗ {pwMsg}</div>
        )}
      </section>

      {/* ── EXPORT DATABASE ───────────────────────────────── */}
      <section className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 space-y-3">
        <h2 className="text-lg font-semibold text-white">Backup database</h2>
        <p className="text-sm text-[#94a3b8]">Scarica una copia SQLite coerente di tutti i dati dell&apos;app.</p>
        <button
          onClick={handleExportDb}
          disabled={exporting}
          aria-busy={exporting}
          className="px-4 py-2 rounded-lg bg-[#1e3a8a] hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
        >
          {exporting ? 'Preparazione backup…' : '↓ Scarica database'}
        </button>
        {exportError && <div className="text-sm bg-red-900/30 border border-red-700/40 rounded-lg px-4 py-3 text-red-300">✗ {exportError}</div>}
      </section>

      {/* ── INFO DB ────────────────────────────────────────── */}
      <section className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 space-y-2">
        <h2 className="text-lg font-semibold text-white">Info</h2>
        <p className="text-sm text-[#94a3b8]">Database locale: <span className="text-white font-mono">crypto-tax.db</span></p>
        <p className="text-sm text-[#94a3b8]">Le regole di tag, gli asset spam e i prezzi manuali NON vengono toccati dal reset.</p>
      </section>
    </div>
  )
}
