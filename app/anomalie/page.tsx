'use client'
import { useEffect, useState } from 'react'
import PnlHistoryPanel from './PnlHistoryPanel'
import CostBasisPanel from './CostBasisPanel'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'

interface Holding { currency: string; qty: number; lastPrice: number; valueEur: number }
interface WalletBalance {
  wallet_id: number; name: string; chain: string; type: string
  holdings: Holding[]; totalEur: number
}
interface NegativeBalance {
  walletId: number; walletName: string; currency: string
  date: string; amount: number; type: string; description: string
  runningBalance: number
}
interface PoolSpend {
  walletId: number; walletName: string; currency: string; totalSpent: number
}
interface AnomalyData {
  walletBalances: WalletBalance[]
  suspectWallets: WalletBalance[]
  negativeBalances: NegativeBalance[]
  poolSpend: PoolSpend[]
  unknownPriceHoldings: { wallet: string; currency: string; qty: number }[]
}
interface TransferMatch {
  sendId: number; recvId: number; currency: string; recvCurrency: string
  sendDate: string; sendAmount: number; sendWallet: string; sendType: string; sendEur: number | null
  recvDate: string; recvAmount: number; recvWallet: string; recvType: string; recvEur: number | null
  deltaSecs: number; diffPct: number; confidence: 'high' | 'medium' | 'low' | 'bridge'
  suggestedType: 'transfer' | 'exchange'; autoConfirm: boolean; crossCurrency: boolean; delayedSettlement: boolean
}

const CHAIN_LABELS: Record<string, string> = {
  eth: 'Ethereum', base: 'Base', scroll: 'Scroll', arbitrum: 'Arbitrum',
  cronos: 'Cronos', xdai: 'Gnosis', plasma: 'Plasma', starknet: 'Starknet',
  nexo: 'Nexo', nexo_pro: 'Nexo Pro', crypto_com: 'Crypto.com Exchange',
  crypto_wallet: 'CDC App', manual: 'Manuale', solana: 'Solana', bitcoin: 'Bitcoin',
}

function fmt(n: number) {
  return `€${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function fmtQty(n: number) {
  if (n >= 1000) return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
  if (n >= 1) return n.toLocaleString('it-IT', { maximumFractionDigits: 4 })
  return n.toLocaleString('it-IT', { maximumFractionDigits: 8 })
}

function fmtDelta(secs: number) {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.round(secs / 60)}min`
  return `${(secs / 3600).toFixed(1)}h`
}

export default function Anomalie() {
  const resource=useSnapshot<AnomalyData>('/api/anomalies')
  const data=resource.data
  const loading=!data
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [matches, setMatches] = useState<TransferMatch[]>([])
  const matchesResource=useSnapshot<{matches:TransferMatch[]}>('/api/transfer-match')
  const matchesLoading=!matchesResource.data
  const [matchApplying, setMatchApplying] = useState<number | null>(null)
  const [autoApplying, setAutoApplying] = useState(false)
  const [matchError, setMatchError] = useState<string | null>(null)
  const [showDismissed, setShowDismissed] = useState(false)
  const [dismissedMatches, setDismissedMatches] = useState<TransferMatch[]>([])
  const [unresolvedLegacyCount, setUnresolvedLegacyCount] = useState(0)
  const [dismissedLoading, setDismissedLoading] = useState(false)
  const dismissedResource=useSnapshot<{matches:TransferMatch[];unresolvedLegacyCount:number}>(showDismissed?'/api/transfer-match?dismissed=1':null)
  useEffect(()=> {
    if(dismissedResource.data) {
      setDismissedMatches(dismissedResource.data.matches)
      setUnresolvedLegacyCount(dismissedResource.data.unresolvedLegacyCount??0)
      setDismissedLoading(false)
    } else if(showDismissed) setDismissedLoading(true)
  },[dismissedResource.data,showDismissed])

  useEffect(() => {
    if(matchesResource.data) setMatches(matchesResource.data.matches)
  }, [matchesResource.data])

  async function loadDismissed() {
    setShowDismissed(value=>!value)
  }

  async function restoreDismissed(m: TransferMatch) {
    await fetch('/api/transfer-match', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sendId: m.sendId, recvId: m.recvId, action: 'restore_dismissed' }),
    })
    setDismissedMatches(prev => prev.filter(x => x.sendId !== m.sendId))
    // Add back to active matches
    setMatches(prev => [...prev, m])
  }

  async function restoreLegacyDismissed() {
    setDismissedLoading(true)
    const res = await fetch('/api/transfer-match', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restore_legacy_dismissed' }),
    })
    if (res.ok) {
      setUnresolvedLegacyCount(0)
      const active = await fetch('/api/transfer-match').then(r => r.json())
      setMatches(active.matches ?? [])
    }
    setDismissedLoading(false)
  }

  async function autoApplyAll() {
    setAutoApplying(true)
    setMatchError(null)
    try {
      const res = await fetch('/api/transfer-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_auto_match' }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
      const reload = await fetch('/api/transfer-match')
      if (!reload.ok) throw new Error(`Ricaricamento fallito: HTTP ${reload.status}`)
      const d = await reload.json()
      setMatches(d.matches ?? [])
    } catch (error) {
      setMatchError(error instanceof Error ? error.message : 'Applicazione automatica fallita')
    } finally {
      setAutoApplying(false)
    }
  }

  async function applyMatch(m: TransferMatch, action: 'mark_transfer' | 'mark_exchange' | 'dismiss') {
    setMatchApplying(m.sendId)
    await fetch('/api/transfer-match', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sendId: m.sendId, recvId: m.recvId, action }),
    })
    setMatches(prev => prev.filter(x => x.sendId !== m.sendId))
    setMatchApplying(null)
  }

  const toggle = (id: number) => setExpanded(prev => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })
if (loading) return <SnapshotNotice error={resource.error}/>

  const { walletBalances, suspectWallets, negativeBalances, poolSpend, unknownPriceHoldings } = data!
    const totalSuspect = suspectWallets.reduce((s, w) => s + w.totalEur, 0)
    const totalPoolSpend = (poolSpend ?? []).reduce((s, p) => s + p.totalSpent, 0)

  return (
    <div className="space-y-6 max-w-4xl">
      {(resource.updating||resource.syncIncomplete)&&<SnapshotNotice updating={resource.updating} syncIncomplete={resource.syncIncomplete}/>}
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-white">Anomalie</h1>
        <div className="text-sm text-[#64748b]">
          {suspectWallets.length > 0 && <span className="text-[#ef4444] mr-3">⚠ {suspectWallets.length} wallet sospetti</span>}
          {negativeBalances.length > 0 && <span className="text-[#f59e0b] mr-3">{negativeBalances.length} saldi negativi</span>}
                    {poolSpend && poolSpend.length > 0 && <span className="text-[#22d3ee] mr-3">{poolSpend.length} spese pool</span>}
                    {unknownPriceHoldings.length > 0 && <span className="text-[#64748b]">{unknownPriceHoldings.length} prezzi mancanti</span>}
        </div>
      </div>

      {/* Wallet sospetti: chiusi ma con saldo DB > 0 */}
      {suspectWallets.length > 0 && (
        <div className="bg-[#161b27] border border-[#ef4444]/40 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[#ef4444] text-lg">⚠</span>
            <div className="text-sm font-medium text-white">Exchange chiusi con saldo residuo nel DB</div>
            <span className="text-xs bg-[#ef4444]/20 text-[#fca5a5] px-2 py-0.5 rounded ml-auto">{fmt(totalSuspect)} orfani</span>
          </div>
          <div className="text-xs text-[#64748b] mb-3">
            Questi exchange risultano chiusi o inaccessibili ma il DB registra ancora assets.
            Probabilmente mancano transazioni di prelievo/chiusura. Verifica e aggiungi le tx mancanti.
          </div>
          <div className="space-y-2">
            {suspectWallets.map(w => (
              <div key={w.wallet_id} className="border border-[#ef4444]/20 rounded-lg overflow-hidden">
                <button
                  onClick={() => toggle(w.wallet_id)}
                  className="w-full flex items-center justify-between px-3 py-2 bg-[#ef4444]/5 hover:bg-[#ef4444]/10 transition-colors text-left"
                >
                  <div>
                    <span className="text-white text-sm font-medium">{w.name}</span>
                    <span className="text-[#64748b] text-xs ml-2">{CHAIN_LABELS[w.chain] ?? w.chain}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[#fca5a5] text-sm font-bold">{fmt(w.totalEur)}</span>
                    <span className="text-[#475569]">{expanded.has(w.wallet_id) ? '▲' : '▼'}</span>
                  </div>
                </button>
                {expanded.has(w.wallet_id) && (
                  <div className="px-3 py-2 space-y-1">
                    {w.holdings.map(h => (
                      <div key={h.currency} className="flex items-center justify-between text-xs py-1 border-b border-[#1e2535]">
                        <span className="text-white font-medium w-16">{h.currency}</span>
                        <span className="text-[#94a3b8]">{fmtQty(h.qty)}</span>
                        <span className="text-[#64748b]">× {h.lastPrice > 0 ? `€${h.lastPrice.toFixed(4)}` : '?'}</span>
                        <span className={h.valueEur > 0 ? 'text-[#fca5a5]' : 'text-[#475569]'}>{h.valueEur > 0 ? fmt(h.valueEur) : '—'}</span>
                      </div>
                    ))}
                    <div className="pt-2">
                      <a
                        href={`/transactions?wallet=${encodeURIComponent(w.name)}`}
                        className="text-xs text-[#3b82f6] hover:underline"
                      >
                        → Vedi transazioni di {w.name}
                      </a>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Transfer Match */}
      {matchesLoading&&<SnapshotNotice error={matchesResource.error}/>}
      {!matchesLoading && matches.length > 0 && (
        <div className="bg-[#161b27] border border-[#6366f1]/40 rounded-xl p-4">
          <div className="flex flex-col gap-3 mb-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-[#6366f1] text-lg">⇄</span>
              <div className="text-sm font-medium text-white">Transfer/Exchange da confermare</div>
              <span className="text-xs bg-[#6366f1]/20 text-[#a5b4fc] px-2 py-0.5 rounded">{matches.length} suggeriti</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <button
                onClick={loadDismissed}
                className="min-h-11 text-xs px-3 py-1 bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] rounded transition-colors"
              >
                {showDismissed ? '✕ Nascondi ignorati' : `↩ Ignorati`}
              </button>
              {matches.length > 0 && (
                <button
                  disabled={autoApplying}
                  onClick={autoApplyAll}
                  className="min-h-11 text-xs px-3 py-1 bg-[#10b981]/20 hover:bg-[#10b981]/40 text-[#34d399] rounded transition-colors disabled:opacity-50"
                >
                  {autoApplying ? '…' : `⚡ Applica automatici (${matches.filter(m => m.autoConfirm).length})`}
                </button>
              )}
            </div>
          </div>
          {matchError && <div role="alert" className="mb-3 rounded-lg border border-[#ef4444]/40 bg-[#ef4444]/10 px-3 py-2 text-xs text-[#fca5a5]">{matchError}</div>}
          <div className="text-xs text-[#64748b] mb-4">
            Invii e depositi con importo e timestamp simili su wallet diversi. Conferma come transfer (stesso token) o exchange (token diversi), oppure ignora.
          </div>
          <div className="space-y-3">
            {matches.map(m => {
              const confColor = m.confidence === 'high' ? 'text-[#10b981] bg-[#10b981]/10' : m.confidence === 'medium' ? 'text-[#f59e0b] bg-[#f59e0b]/10' : 'text-[#64748b] bg-[#1e2535]'
              const applying = matchApplying === m.sendId
              return (
                <div key={m.sendId} className="border border-[#252d3d] rounded-lg p-3">
                  <div className="flex flex-col gap-2 mb-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex-1 min-w-0">
                      {/* Send side */}
                      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs mb-2 sm:flex sm:items-center">
                        <span className="text-[#ef4444] shrink-0">↑ SEND</span>
                        <span className="text-white font-medium">{fmtQty(m.sendAmount)} {m.currency}</span>
                        <span className="text-[#64748b]">da</span>
                        <span className="min-w-0 break-words text-[#94a3b8]">{m.sendWallet}</span>
                        <span className="col-start-2 text-[#64748b] sm:col-auto">{m.sendDate.slice(0, 10)}</span>
                      </div>
                      {/* Recv side */}
                      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs sm:flex sm:items-center">
                        <span className="text-[#10b981] shrink-0">↓ RECV</span>
                        <span className="text-white font-medium">{fmtQty(m.recvAmount)} {m.recvCurrency}</span>
                        <span className="text-[#64748b]">su</span>
                        <span className="min-w-0 break-words text-[#94a3b8]">{m.recvWallet}</span>
                        <span className="col-start-2 text-[#64748b] sm:col-auto">{m.recvDate.slice(0, 10)}</span>
                      </div>
                    </div>
                    <div className="flex flex-row flex-wrap items-center gap-2 sm:flex-col sm:items-end sm:gap-1">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${confColor}`}>{m.confidence}</span>
                      <span className="text-[#475569] text-xs">Δ {fmtDelta(m.deltaSecs)}</span>
                      {m.diffPct > 0 && <span className="text-[#475569] text-xs">diff {m.diffPct}%</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1e2535]">
                    {!m.crossCurrency && (
                      <button
                        disabled={applying}
                        onClick={() => applyMatch(m, 'mark_transfer')}
                        className="min-h-11 text-xs px-3 py-1 bg-[#6366f1]/20 hover:bg-[#6366f1]/40 text-[#a5b4fc] rounded transition-colors disabled:opacity-50"
                      >
                        ✓ Transfer
                      </button>
                    )}
                    {m.crossCurrency && (
                      <button
                        disabled={applying}
                        onClick={() => applyMatch(m, 'mark_exchange')}
                        className="min-h-11 text-xs px-3 py-1 bg-[#f59e0b]/10 hover:bg-[#f59e0b]/20 text-[#fde68a] rounded transition-colors disabled:opacity-50"
                      >
                        ⇄ Exchange
                      </button>
                    )}
                    <button
                      disabled={applying}
                      onClick={() => applyMatch(m, 'dismiss')}
                      className="min-h-11 text-xs px-3 py-1 hover:bg-[#1e2535] text-[#94a3b8] rounded transition-colors disabled:opacity-50"
                    >
                      Ignora
                    </button>
                    {applying && <span className="text-xs text-[#64748b] ml-1">…</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {!matchesLoading && matches.length === 0 && (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4 text-center text-xs text-[#475569]">
          ✓ Nessun transfer/trade da confermare
        </div>
      )}

      {/* Ignorati */}
      {showDismissed && (
        <div className="bg-[#161b27] border border-[#475569]/30 rounded-xl p-4">
          <div className="text-sm font-medium text-[#94a3b8] mb-3">↩ Transfer ignorati in precedenza</div>
          {dismissedLoading && <SnapshotNotice error={dismissedResource.error}/>}
          {unresolvedLegacyCount > 0 && (
            <div className="mb-3 flex min-w-0 flex-col gap-2 rounded-lg border border-[#f59e0b]/30 bg-[#f59e0b]/5 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-xs text-[#fbbf24]">
                {unresolvedLegacyCount} movimenti ignorati legacy non sono abbinabili con certezza.
              </div>
              <button
                onClick={restoreLegacyDismissed}
                disabled={dismissedLoading}
                className="min-h-11 w-full rounded bg-[#78350f]/50 px-3 py-2 text-xs text-[#fde68a] disabled:opacity-50 sm:w-auto"
              >
                Ripristina movimenti
              </button>
            </div>
          )}
          {!dismissedLoading && dismissedMatches.length === 0 && unresolvedLegacyCount === 0 && (
            <div className="text-xs text-[#475569]">Nessun match ignorato.</div>
          )}
          <div className="space-y-2">
            {dismissedMatches.map(m => (
              <div key={m.sendId} className="border border-[#1e2535] rounded-lg p-3 flex items-center justify-between gap-3">
                <div className="text-xs text-[#64748b] flex-1 min-w-0">
                  <span className="text-[#94a3b8]">{fmtQty(m.sendAmount)} {m.currency}</span>
                  <span className="mx-1">·</span>
                  <span>{m.sendWallet}</span>
                  <span className="mx-1">→</span>
                  <span>{m.recvWallet}</span>
                  <span className="ml-1 text-[#475569]">{m.sendDate.slice(0,10)}</span>
                  <span className="ml-2 text-[#334155]">Δ {fmtDelta(m.deltaSecs)}</span>
                </div>
                <button
                  onClick={() => restoreDismissed(m)}
                  className="text-xs px-2.5 py-1 bg-[#1e3a8a]/40 hover:bg-[#1e3a8a] text-[#93c5fd] rounded transition-colors shrink-0"
                >
                  ↩ Ripristina
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PNL History Chart */}
      <CostBasisPanel />
      <PnlHistoryPanel />

      {/* Saldi negativi */}
      {negativeBalances.length > 0 && (
        <div className="bg-[#161b27] border border-[#f59e0b]/40 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[#f59e0b] text-lg">⚡</span>
            <div className="text-sm font-medium text-white">Saldi negativi per wallet/valuta</div>
            <span className="text-xs bg-[#f59e0b]/20 text-[#fde68a] px-2 py-0.5 rounded ml-auto">{negativeBalances.length} eventi</span>
          </div>
          <div className="text-xs text-[#64748b] mb-3">
            Transazioni in cui il wallet ha inviato più di quanto avesse ricevuto in precedenza. Segnala tx mancanti (depositi, acquisti) o errori di importazione.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[#475569] border-b border-[#252d3d]">
                  <th className="text-left py-1.5 pr-3">Data</th>
                  <th className="text-left pr-3">Wallet</th>
                  <th className="text-left pr-3">Valuta</th>
                  <th className="text-right pr-3">Inviato</th>
                  <th className="text-right pr-3">Saldo dopo</th>
                  <th className="text-left pr-3">Tipo</th>
                </tr>
              </thead>
              <tbody>
                {negativeBalances.map((nb, i) => (
                  <tr key={i} className="border-b border-[#1e2535] hover:bg-[#1e2535]">
                    <td className="py-1.5 pr-3 text-[#64748b]">{nb.date.slice(0, 10)}</td>
                    <td className="pr-3 text-[#94a3b8]">
                      <a href={`/transactions?wallet=${encodeURIComponent(nb.walletName)}`} className="hover:text-white">
                        {nb.walletName.split(' - ')[0]}
                      </a>
                    </td>
                    <td className="pr-3 text-white font-medium">{nb.currency}</td>
                    <td className="pr-3 text-right text-[#f59e0b]">{fmtQty(nb.amount)}</td>
                    <td className="pr-3 text-right text-[#ef4444] font-bold">{nb.runningBalance.toFixed(6)}</td>
                    <td className="pr-3 text-[#64748b]">{nb.type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Spese pool (gastos reali, no anomalie) */}
      {poolSpend && poolSpend.length > 0 && (
        <div className="bg-[#161b27] border border-[#22d3ee]/30 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[#22d3ee] text-lg">💸</span>
            <div className="text-sm font-medium text-white">Spese pool/carta (non anomalie)</div>
            <span className="text-xs bg-[#22d3ee]/20 text-[#67e8f9] px-2 py-0.5 rounded ml-auto">{fmt(totalPoolSpend)}</span>
          </div>
          <div className="text-xs text-[#64748b] mb-3">
            Uscite reali verso pool/prelievi carta/burn: fondi che sono usciti dal wallet. Non sono errori contabili e non intaccano i saldi come anomalia.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[#475569] border-b border-[#252d3d]">
                  <th className="text-left py-1.5 pr-3">Wallet</th>
                  <th className="text-left pr-3">Valuta</th>
                  <th className="text-right">Totale speso</th>
                </tr>
              </thead>
              <tbody>
                {poolSpend.map((p, i) => (
                  <tr key={i} className="border-b border-[#1e2535]">
                    <td className="py-1.5 pr-3 text-[#94a3b8]">{p.walletName.split(' - ')[0]}</td>
                    <td className="pr-3 text-white font-medium">{p.currency}</td>
                    <td className="text-right text-[#22d3ee] font-semibold">{fmt(p.totalSpent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Token senza prezzo */}
      {unknownPriceHoldings.length > 0 && (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[#64748b] text-lg">?</span>
            <div className="text-sm font-medium text-white">Token senza prezzo (valore non calcolabile)</div>
          </div>
          <div className="text-xs text-[#64748b] mb-3">
            Imposta un prezzo manuale dal portafoglio nella dashboard, oppure ignora se sono token non significativi.
          </div>
          <div className="flex flex-wrap gap-2">
            {unknownPriceHoldings.map((h, i) => (
              <div key={i} className="bg-[#1e2535] rounded-lg px-3 py-1.5 text-xs">
                <span className="text-white font-medium">{h.currency}</span>
                <span className="text-[#64748b] ml-1.5">{fmtQty(h.qty)}</span>
                <span className="text-[#475569] ml-1">· {h.wallet.split(' - ')[0]}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tutti i wallet con saldo */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
        <div className="text-sm font-medium text-white mb-3">Tutti i wallet con saldo (DB)</div>
        <div className="space-y-1">
          {walletBalances.map(w => (
            <div key={w.wallet_id}>
              <button
                onClick={() => toggle(w.wallet_id + 10000)}
                className="w-full flex items-center justify-between py-1.5 hover:bg-[#1e2535] px-2 rounded transition-colors"
              >
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-white">{w.name.split(' - ')[0]}</span>
                  <span className="text-[#475569] text-xs">{CHAIN_LABELS[w.chain] ?? w.chain}</span>
                  {w.holdings.length > 0 && (
                    <span className="text-[#334155] text-xs">{w.holdings.length} asset</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-sm font-medium ${w.totalEur > 0 ? 'text-[#10b981]' : 'text-[#475569]'}`}>
                    {w.totalEur > 0 ? fmt(w.totalEur) : '—'}
                  </span>
                  <span className="text-[#334155] text-xs">{expanded.has(w.wallet_id + 10000) ? '▲' : '▼'}</span>
                </div>
              </button>
              {expanded.has(w.wallet_id + 10000) && (
                <div className="ml-2 pl-2 border-l border-[#252d3d] space-y-0.5 mb-1">
                  {w.holdings.map(h => (
                    <div key={h.currency} className="flex items-center justify-between text-xs py-0.5 text-[#94a3b8]">
                      <span className="w-16 text-white">{h.currency}</span>
                      <span>{fmtQty(h.qty)}</span>
                      <span className="text-[#475569]">× {h.lastPrice > 0 ? `€${h.lastPrice.toFixed(4)}` : '?'}</span>
                      <span className={h.valueEur > 0 ? 'text-[#10b981]' : ''}>{h.valueEur > 0 ? fmt(h.valueEur) : '—'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
