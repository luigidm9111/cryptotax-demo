'use client'
import { useEffect, useState } from 'react'
import { logicalWalletName, logicalWalletKey } from '@/lib/logical-wallets.mjs'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'
import { walletChainIdentity } from '@/lib/wallet-chain-identity.mjs'

interface Wallet {
  members?:Wallet[]
  memberIds?:number[]
  id: number
  name: string
  address: string | null
  chain: string
  type: string
  lastSyncedAt: string | null
  lastTxDate: string | null
  createdAt: string
  txCount: number
  valueEur: number
  balanceUnavailable?: boolean
  cashbackYtdEur: number
  rewardsYtdEur: number
  earnEur: number
  earnEnabled?: boolean
  loansEur: number
  archived: boolean
}

interface WalletGroup {
  address: string | null
  wallets: Wallet[]
}

const CHAIN_ICONS: Record<string, string> = {
  eth: '⟠', ethereum: '⟠', base: '🔵', scroll: '📜', arbitrum: '🔷', optimism: '🔴',
  cronos: '🔗', xdai: '🟢', gnosis: '🟢', polygon: '🟣', bsc: '🟡',
  avalanche: '🔺', celo: '🌾', plasma: '⚡', linea: '➖', starknet: '✦',
  nexo: 'N', nexo_pro: 'N+', crypto_com: 'C', crypto_wallet: '📱',
  manual: '✎', multi: '◈', blockchain: '⛓',
  solana: '◎', bitcoin: '₿',
  vechain: 'V', stellar: '✦', wirex: 'W',
}

const CHAIN_LABELS: Record<string, string> = {
  eth: 'Ethereum', ethereum: 'Ethereum', base: 'Base', scroll: 'Scroll', arbitrum: 'Arbitrum',
  optimism: 'Optimism', polygon: 'Polygon', cronos: 'Cronos', xdai: 'Gnosis', gnosis: 'Gnosis',
  bsc: 'BNB Chain', avalanche: 'Avalanche', celo: 'Celo', plasma: 'Plasma', linea: 'Linea',
  starknet: 'Starknet', solana: 'Solana', stellar: 'Stellar',
  nexo: 'Nexo', nexo_pro: 'Nexo Pro', crypto_com: 'Crypto.com', crypto_wallet: 'CDC App',
  vechain: 'VeChain', wirex: 'Wirex', wirex_arc: 'Wirex One (Arc)',
}

// Fallback sensato per chain non mappate: icona generica + label capitalizzata
const chainIcon = (chain: string) => CHAIN_ICONS[chain] ?? '⛓'
const chainLabel = (chain: string) => {
  const l = CHAIN_LABELS[chain]
  if (l) return l
  return chain.charAt(0).toUpperCase() + chain.slice(1)
}

// Chain selezionabili per wallet non-custodial (sync automatico via Etherscan V2)
const ONCHAIN_CHAIN_OPTIONS: { value: string; label: string }[] = [
  { value: 'eth', label: 'Ethereum' },
  { value: 'base', label: 'Base' },
  { value: 'arbitrum', label: 'Arbitrum' },
  { value: 'optimism', label: 'Optimism' },
  { value: 'polygon', label: 'Polygon' },
  { value: 'scroll', label: 'Scroll' },
  { value: 'gnosis', label: 'Gnosis' },
  { value: 'bsc', label: 'BNB Chain' },
  { value: 'avalanche', label: 'Avalanche' },
  { value: 'celo', label: 'Celo' },
  { value: 'plasma', label: 'Plasma' },
  { value: 'linea', label: 'Linea' },
  { value: 'cronos', label: 'Cronos' },
  { value: 'solana', label: 'Solana' },
  { value: 'vechain', label: 'VeChain' },
  { value: 'stellar', label: 'Stellar' },
  { value: 'wirex_arc', label: 'Wirex One (Arc)' },
]

const NON_SYNCABLE_UI = new Set(['nexo', 'nexo_pro', 'crypto_com', 'crypto_wallet', 'manual', 'starknet', 'wirex'])

function groupWallets(wallets: Wallet[]): WalletGroup[] {
  const addressMap = new Map<string, Wallet[]>()
  const noAddress: Wallet[] = []

  for (const w of wallets) {
    if (!w.address) {
      noAddress.push(w)
    } else {
      const key = logicalWalletKey(w,'session')
      if (!addressMap.has(key)) addressMap.set(key, [])
      addressMap.get(key)!.push(w)
    }
  }

  const groups: WalletGroup[] = []
  // No-address wallets: one group per wallet
  for (const w of noAddress) groups.push({ address: null, wallets: [w] })
  // Address groups
  for (const [, ws] of addressMap) groups.push({ address: ws[0].address, wallets: ws })
  return groups
}

export default function Wallets() {
  const resource=useSnapshot<Wallet[]>('/api/wallets?all=1')
  const wallets=resource.data??[]
  const loading=!resource.data
  const loadError=resource.error
  const [toast, setToast] = useState<{ type: 'error' | 'success'; msg: string } | null>(null)
  const [syncing, setSyncing] = useState<number | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [syncAllProgress, setSyncAllProgress] = useState('')
  const [syncResults, setSyncResults] = useState<Record<number, { newTx: number; error?: string }>>({})
  const [syncTaskId, setSyncTaskId] = useState<string | null>(null)
  const [editingAddress, setEditingAddress] = useState<{ id: number; value: string } | null>(null)
  const [savingAddress, setSavingAddress] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [addForm, setAddForm] = useState({ name: '', address: '', chains: [] as string[], syncFromDate: '' })
  const [addingWallet, setAddingWallet] = useState(false)
  const [addError, setAddError] = useState('')
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [archiving, setArchiving] = useState<number | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)
  const [editWallet, setEditWallet] = useState<{ id: number; name: string; chain: string; address: string; earnEnabled: boolean } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState('')

  const notify = (type: 'error' | 'success', msg: string) => {
    setToast({ type, msg })
    setTimeout(() => setToast(null), 4000)
  }

  const saveEdit = async () => {
    if (!editWallet) return
    const name = editWallet.name.trim()
    if (!name) { setEditError('Nome obbligatorio'); return }
    setSavingEdit(true)
    setEditError('')
    try {
      const res = await fetch('/api/wallets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editWallet.id,
          name,
          chain: editWallet.chain,
          address: editWallet.address.trim() || null,
          earnEnabled: editWallet.earnEnabled,
        }),
      })
      if (!res.ok) throw new Error()
      setEditWallet(null)
      await load()
    } catch {
      setEditError('Errore durante il salvataggio')
      notify('error', 'Errore durante il salvataggio del wallet')
    } finally {
      setSavingEdit(false)
    }
  }

  const toggleArchived = async (e: React.MouseEvent, walletId: number, currentlyArchived: boolean) => {
    e.preventDefault()
    e.stopPropagation()
    setArchiving(walletId)
    try {
      const res = await fetch('/api/wallets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: walletId, archived: !currentlyArchived }),
      })
      if (!res.ok) throw new Error()
      await load()
    } catch {
      notify('error', "Errore durante l'archiviazione del wallet")
    } finally {
      setArchiving(null)
    }
  }

  const deleteWallet = async (e: React.MouseEvent, walletId: number, walletName: string) => {
    e.preventDefault()
    e.stopPropagation()
    const name = walletName || `#${walletId}`
    if (!window.confirm(`Eliminare definitivamente il wallet "${name}"?\n\nVerranno rimossi gli snapshot di saldo e le sync. Le transazioni collegate (se presenti) restano per sicurezza, quindi un wallet con transazioni non viene cancellato ma va archiviato.\n\nQuesta azione è irreversibile.`)) return
    setDeleting(walletId)
    try {
      const res = await fetch(`/api/wallets/${walletId}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        notify('error', (data as { error?: string }).error || "Errore durante l'eliminazione del wallet")
      } else {
        notify('success', `Wallet "${name}" eliminato`)
        await load()
      }
    } catch {
      notify('error', "Errore durante l'eliminazione del wallet")
    } finally {
      setDeleting(null)
    }
  }

  const load = async () => {
    resource.refresh()
  }

  const syncWallet = async (e: React.MouseEvent, walletId: number,chainOnly=false) => {
    e.preventDefault()
    e.stopPropagation()
    const wallet=wallets.find(w=>w.id===walletId)
    if(!chainOnly&&(wallet?.members?.length??0)>1) { await syncAll(walletId);return }
    setSyncing(walletId)
    try {
      const res = await fetch(`/api/wallets/${walletId}/sync`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) setSyncResults(r => ({ ...r, [walletId]: { newTx: 0, error: data.error } }))
      else setSyncResults(r => ({ ...r, [walletId]: { newTx: data.newTx } }))
      await load()
    } catch {
      setSyncResults(r => ({ ...r, [walletId]: { newTx: 0, error: 'Errore di rete' } }))
    } finally { setSyncing(null) }
  }

  const syncAll = async (logicalWalletId?:number) => {
    const syncable = wallets.filter(w => !NON_SYNCABLE_UI.has(w.chain) && w.address)
    if (!syncable.length) return
    setSyncingAll(true)
    setSyncAllProgress('Avvio...')
    setSyncResults({})
    try {
      const res = await fetch('/api/wallets/sync-all', { method: 'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(logicalWalletId?{wallet_id:logicalWalletId}:{}) })
      if (!res.ok) { const d = await res.json(); setSyncAllProgress(d.error || 'Errore'); setTimeout(() => setSyncingAll(false), 2000); return }
      const { taskId, total } = await res.json()
      setSyncTaskId(taskId)
      setSyncAllProgress(`0/${total}`)

      // Poll fino a completamento
      let pollCount = 0
      const poll = async () => {
        try {
          const pRes = await fetch(`/api/wallets/sync-all?taskId=${taskId}`)
          const state = await pRes.json()
          setSyncAllProgress(`${state.completed}/${state.total}`)
          if (state.results) setSyncResults(state.results)
          if (['done','failed','cancelled'].includes(state.status)) {
            if(state.status!=='done') notify('error','Sincronizzazione non completata. La fotografia precedente resta disponibile; puoi riprovare.')
            setSyncTaskId(null)
            setSyncingAll(false)
            setSyncAllProgress('')
            await load()
          } else if (pollCount < 600) { // max ~10 min
            pollCount++
            setTimeout(poll, 1000)
          } else {
            setSyncTaskId(null)
            setSyncingAll(false)
            setSyncAllProgress('')
          }
        } catch {
          if (pollCount < 5) { pollCount++; setTimeout(poll, 2000) }
          else { setSyncingAll(false); setSyncTaskId(null); setSyncAllProgress('') }
        }
      }
      setTimeout(poll, 1000)
    } catch {
      setSyncAllProgress('Errore di rete')
      setTimeout(() => { setSyncingAll(false); setSyncAllProgress('') }, 2000)
    }
  }

  const saveAddress = async () => {
    if (!editingAddress) return
    setSavingAddress(true)
    try {
      const res = await fetch('/api/wallets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editingAddress.id, address: editingAddress.value.trim() || null }),
      })
      if (!res.ok) throw new Error()
      setEditingAddress(null)
      await load()
    } catch {
      notify('error', "Errore durante il salvataggio dell'indirizzo")
    } finally { setSavingAddress(false) }
  }

  const toggleChain = (chain: string) => {
    setAddForm(f => ({
      ...f,
      chains: f.chains.includes(chain) ? f.chains.filter(c => c !== chain) : [...f.chains, chain],
    }))
  }

  const resetAddForm = () => {
    setAddForm({ name: '', address: '', chains: [], syncFromDate: '' })
    setAddError('')
  }

  const addWallet = async () => {
    const name = addForm.name.trim()
    const address = addForm.address.trim()
    if (!name) { setAddError('Nome obbligatorio'); return }
    if (address && addForm.chains.length === 0) { setAddError('Seleziona almeno una chain'); return }
    // Validazione indirizzi on-chain EVM/Solana (evita il caso di address troncato).
    if (address && !/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(address)) {
      setAddError("Indirizzo non valido: per le chain EVM servono 40 caratteri esadecimali (0x + 40 hex). L'address sembra troncato — riprova a incollarlo per intero.")
      return
    }

    setAddingWallet(true)
    setAddError('')
    try {
      const chainsToCreate = address ? addForm.chains : ['manual']
      for (const chain of chainsToCreate) {
        const res = await fetch('/api/wallets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            address: address || null,
            chain,
            type: address ? 'onchain' : 'manual',
            syncFromDate: addForm.syncFromDate || null,
          }),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error((data as { error?: string }).error || `Errore creazione wallet (HTTP ${res.status})`)
        }
      }
      await load()
      setShowAddModal(false)
      resetAddForm()
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Errore di rete durante la creazione')
    } finally {
      setAddingWallet(false)
    }
  }

  useEffect(() => { load() }, [])

  const q = search.trim().toLowerCase()
  const activeWallets = wallets.filter(w => !w.archived)
  const archivedCount = wallets.length - activeWallets.length
  const visibleWallets = showArchived ? wallets : activeWallets
  const filteredWallets = q
    ? visibleWallets.filter(w => w.name.toLowerCase().includes(q) || (walletChainIdentity(w.members?.[0]?.chain??w.chain,w.address).family==='evm'?w.address?.toLowerCase().includes(q):w.address?.includes(search.trim())))
    : visibleWallets
  const groups = groupWallets(filteredWallets)
  const totalTx = activeWallets.reduce((s, w) => s + (w.txCount ?? 0), 0)
  const totalValue = activeWallets.reduce((s, w) => s + (w.valueEur ?? 0), 0)
  const syncableCount = activeWallets.filter(w => !NON_SYNCABLE_UI.has(w.chain) && w.address).length
  const currentYear = new Date().getFullYear()
  // Formatta sempre con separatore delle migliaia (minimumGroupingDigits:1),
  // così anche i numeri a 4 cifre (es. 4793) mostrano il punto (4.793).
  const fmtIt = (n: number, opts: Record<string, unknown> = {}) =>
    n.toLocaleString('it-IT', { minimumGroupingDigits: 1, ...opts } as any)
  const fmtInt = (n: number) => fmtIt(n)
  const fmtEur = (n: number) => {
    if (n <= 0) return '—'
    if (n < 1) return `€${fmtIt(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    return `€${fmtIt(n, { maximumFractionDigits: 0 })}`
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h1 className="text-xl font-bold text-white">Wallet</h1>
        <div className="flex flex-wrap items-center gap-2 md:gap-3">
          <div className="text-sm text-[#64748b] w-full md:w-auto order-first md:order-none">
            {resource.data?activeWallets.length:'—'} wallet{archivedCount > 0 ? ` · ${archivedCount} archiviati` : ''} · {resource.data?fmtInt(totalTx):'—'} tx ·{' '}
            <span className="text-white font-medium">{resource.data?`€${fmtIt(totalValue, { maximumFractionDigits: 0 })}`:'—'}</span>
          </div>
          {syncableCount > 0 && (
            <button
              onClick={()=>syncAll()}
              disabled={syncingAll || syncing !== null}
              className="flex items-center gap-1.5 text-sm bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white px-3 py-1.5 rounded-lg transition-colors"
            >
              <span className={syncingAll ? 'animate-spin inline-block' : ''}>⟳</span>
              {syncingAll ? syncAllProgress || 'Sync...' : `Sync tutti (${syncableCount})`}
            </button>
          )}
          {archivedCount >= 0 && (
            <button
              onClick={() => setShowArchived(v => !v)}
              className="flex items-center gap-1.5 text-sm bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] hover:text-white px-3 py-1.5 rounded-lg transition-colors"
            >
              🗄 Archiviati ({resource.data?archivedCount:'—'})
            </button>
          )}
          <a
            href="/import"
            className="flex items-center gap-1.5 text-sm bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] hover:text-white px-3 py-1.5 rounded-lg transition-colors"
          >
            📥 Import Koinly CSV
          </a>
          <a
            href="/import?wallet=Wirex%20One"
            className="flex items-center gap-1.5 text-sm bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] hover:text-white px-3 py-1.5 rounded-lg transition-colors"
          >
            📥 Import Wirex JSON
          </a>
          <button
            onClick={() => { resetAddForm(); setShowAddModal(true) }}
            className="flex items-center gap-1.5 text-sm bg-[#10b981] hover:bg-[#059669] text-white px-3 py-1.5 rounded-lg transition-colors"
          >
            + Aggiungi wallet
          </button>
        </div>
      </div>

      {resource.data&&(resource.updating||resource.syncIncomplete)&&<SnapshotNotice updating={resource.updating} syncIncomplete={resource.syncIncomplete}/>}
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#475569] text-sm">⌕</span>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Cerca per nome o indirizzo..."
          className="w-full bg-[#161b27] border border-[#252d3d] text-white text-sm pl-9 pr-9 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
        />
        {search && (
          <button
            onClick={() => setSearch('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#475569] hover:text-white text-sm"
            aria-label="Cancella ricerca"
          >✕</button>
        )}
      </div>

      {showAddModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={() => setShowAddModal(false)}>
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 w-full max-w-md space-y-4" onClick={e => e.stopPropagation()}>
            <h2 className="text-white font-semibold">Aggiungi wallet</h2>

            <div className="space-y-1">
              <label className="text-xs text-[#64748b]">Nome</label>
              <input
                value={addForm.name}
                onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))}
                placeholder="es. Ledger principale"
                className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-[#64748b]">Indirizzo (opzionale — lascia vuoto per un wallet manuale/custodial)</label>
              <input
                value={addForm.address}
                onChange={e => setAddForm(f => ({ ...f, address: e.target.value }))}
                placeholder="0x..."
                className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg font-mono focus:outline-none focus:border-[#3b82f6]"
              />
            </div>

            {addForm.address.trim() && (
              <div className="space-y-1">
                <label className="text-xs text-[#64748b]">Chain (seleziona una o più — stesso indirizzo, sync automatico)</label>
                <div className="flex flex-wrap gap-1.5">
                  {ONCHAIN_CHAIN_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleChain(opt.value)}
                      className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${
                        addForm.chains.includes(opt.value)
                          ? 'bg-[#3b82f6] border-[#3b82f6] text-white'
                          : 'bg-[#0f1117] border-[#252d3d] text-[#64748b] hover:border-[#334155]'
                      }`}
                    >
                      {chainIcon(opt.value)} {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {addForm.address.trim() && (
              <div className="space-y-1">
                <label className="text-xs text-[#64748b]">Sincronizza da data (opzionale — lascia vuoto per tutta la storia)</label>
                <input
                  type="date"
                  value={addForm.syncFromDate}
                  onChange={e => setAddForm(f => ({ ...f, syncFromDate: e.target.value }))}
                  className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
                />
                <div className="text-[10px] text-[#475569]">Le transazioni precedenti a questa data non verranno importate, ora e in futuro.</div>
              </div>
            )}

            {addError && <div className="text-xs text-[#fca5a5]">{addError}</div>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => setShowAddModal(false)}
                className="text-sm text-[#64748b] hover:text-white px-3 py-1.5 rounded-lg"
              >
                Annulla
              </button>
              <button
                onClick={addWallet}
                disabled={addingWallet}
                className="text-sm bg-[#10b981] hover:bg-[#059669] disabled:opacity-50 text-white px-3 py-1.5 rounded-lg transition-colors"
              >
                {addingWallet ? 'Creazione...' : 'Crea'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editWallet && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={() => setEditWallet(null)}>
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-5 w-full max-w-md space-y-4" onClick={e => e.stopPropagation()}>
            <h2 className="text-white font-semibold">Modifica wallet</h2>

            <div className="space-y-1">
              <label className="text-xs text-[#64748b]">Nome</label>
              <input
                value={editWallet.name}
                onChange={e => setEditWallet(w => w ? { ...w, name: e.target.value } : w)}
                className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-[#64748b]">Chain</label>
              <select
                value={editWallet.chain}
                onChange={e => setEditWallet(w => w ? { ...w, chain: e.target.value } : w)}
                className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg focus:outline-none focus:border-[#3b82f6]"
              >
                {ONCHAIN_CHAIN_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
                <option value="nexo">Nexo</option>
                <option value="nexo_pro">Nexo Pro</option>
                <option value="crypto_com">Crypto.com</option>
                <option value="crypto_wallet">CDC App</option>
                <option value="starknet">Starknet</option>
                <option value="manual">Manuale</option>
                {!ONCHAIN_CHAIN_OPTIONS.some(o => o.value === editWallet.chain) &&
                  !['nexo','nexo_pro','crypto_com','crypto_wallet','starknet','manual'].includes(editWallet.chain) && (
                  <option value={editWallet.chain}>{CHAIN_LABELS[editWallet.chain] ?? editWallet.chain}</option>
                )}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-[#64748b]">Indirizzo (vuoto = wallet manuale/custodial)</label>
              <input
                value={editWallet.address}
                onChange={e => setEditWallet(w => w ? { ...w, address: e.target.value } : w)}
                placeholder="0x..."
                className="w-full bg-[#0f1117] border border-[#252d3d] text-white text-sm px-3 py-2 rounded-lg font-mono focus:outline-none focus:border-[#3b82f6]"
              />
            </div>

            <label className="flex items-center gap-2 text-sm text-[#94a3b8]">
              <input type="checkbox" checked={editWallet.earnEnabled} onChange={e => setEditWallet(w => w ? { ...w, earnEnabled: e.target.checked } : w)} />
              Monitora come Earn
            </label>

            {editError && <div className="text-xs text-[#fca5a5]">{editError}</div>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => setEditWallet(null)}
                className="text-sm text-[#64748b] hover:text-white px-3 py-1.5 rounded-lg"
              >
                Annulla
              </button>
              <button
                onClick={saveEdit}
                disabled={savingEdit}
                className="text-sm bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-50 text-white px-3 py-1.5 rounded-lg transition-colors"
              >
                {savingEdit ? 'Salvataggio...' : 'Salva'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sincronizzazione in corso banner */}
      {(syncingAll || syncTaskId) && (
        <div className="bg-[#1e3a5f] border border-[#3b82f6]/40 rounded-xl px-4 py-3 flex items-center gap-3">
          <span className="animate-spin text-[#60a5fa] text-lg">⟳</span>
          <div className="flex-1">
            <div className="text-white text-sm font-medium">Sincronizzazione in corso…</div>
            <div className="text-xs text-[#94a3b8] mt-0.5">{syncAllProgress || 'Avvio...'}</div>
          </div>
        </div>
      )}

      {loading ? (
        <SnapshotNotice error={loadError}/>
      ) : loadError ? (
        <div className="bg-[#ef4444]/10 border border-[#ef4444]/30 rounded-xl p-4 text-sm text-[#fca5a5] flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <button
            onClick={load}
            className="flex-shrink-0 text-xs bg-[#3b82f6] hover:bg-[#2563eb] text-white px-3 py-1.5 rounded-lg transition-colors"
          >
            Riprova
          </button>
        </div>
      ) : groups.length === 0 ? (
        q ? (
          <div className="text-[#64748b] text-sm">Nessun wallet trovato per &quot;{search}&quot;.</div>
        ) : (
          <div className="text-center py-10 space-y-3">
            <div className="text-[#94a3b8] text-sm">Nessun wallet presente.</div>
            <button
              onClick={() => { resetAddForm(); setShowAddModal(true) }}
              className="inline-flex items-center gap-1.5 text-sm bg-[#10b981] hover:bg-[#059669] text-white px-3 py-1.5 rounded-lg transition-colors"
            >
              + Aggiungi wallet
            </button>
          </div>
        )
      ) : (
        <div className="space-y-3">
          {groups.map((group, gi) => (
            <div key={gi} className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
              {/* Group header (solo se multi-wallet per stesso indirizzo) */}
              {group.address && group.wallets.length > 1 && (
                <div className="px-4 py-2 bg-[#1e2535] border-b border-[#252d3d] flex items-center gap-2">
                  <span className="text-xs text-slate-400 font-mono">{group.address}</span>
                  <span className="text-xs text-slate-400">· {group.wallets.length} chain</span>
                </div>
              )}

              {/* Wallet rows */}
              {group.wallets.map((w, wi) => (
                <div key={w.id}
                  className={`flex min-w-0 flex-wrap items-start gap-2 px-3 py-3 hover:bg-[#1e2535] transition-colors md:flex-nowrap md:items-center md:gap-3 md:px-4 ${wi < group.wallets.length - 1 ? 'border-b border-[#1e2535]' : ''} ${w.archived ? 'opacity-50' : ''}`}>

                  {/* Chain badge (click → detail) */}
                  <a href={`/wallets/${w.id}`} className="flex-shrink-0 w-8 h-8 rounded-lg bg-[#252d3d] flex items-center justify-center text-sm hover:bg-[#334155] transition-colors">
                    {chainIcon(w.chain)}
                  </a>

                  {/* Name + chain (click → detail) */}
                  <a href={`/wallets/${w.id}`} className="min-w-0 flex-1 basis-[calc(100%-2.5rem)] cursor-pointer md:basis-auto">
                    <div className="font-medium text-white text-sm flex items-center gap-1.5">
                      {group.wallets.length > 1 ? logicalWalletName(group.wallets[0]) : logicalWalletName(w)}
                      {NON_SYNCABLE_UI.has(w.chain) && (
                        <span
                          title="Wallet custodial — nessuna connessione diretta, sincronizzazione automatica non disponibile. Aggiorna manualmente con l'import."
                          className="text-[#f59e0b] text-xs"
                        >
                          ⚠
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400 flex items-center gap-2 flex-wrap">
                      <span className="bg-[#1e2535] px-1.5 py-0.5 rounded text-slate-300">
                        {chainLabel(w.chain)}
                      </span>
                      {group.wallets.length === 1 && w.address && (
                        <span className="font-mono text-slate-300">
                          {w.address.slice(0, 8)}...{w.address.slice(-6)}
                        </span>
                      )}
                      {w.lastSyncedAt && (
                        <span className="text-slate-300" title={`Ultima sincronizzazione on-chain: ${new Date(w.lastSyncedAt).toLocaleString('it-IT')}`}>
                          sync {new Date(w.lastSyncedAt).toLocaleDateString('it-IT')}
                        </span>
                      )}
                      {w.lastTxDate && (
                        <span className="text-slate-300" title="Data dell'ultima transazione presente">
                          ultima tx {new Date(w.lastTxDate).toLocaleDateString('it-IT')}
                        </span>
                      )}
                      {!w.lastSyncedAt && !w.lastTxDate && (
                        <span className="text-slate-400" title="Mai sincronizzato">mai sync</span>
                      )}
                    </div>
                    {(w.cashbackYtdEur > 0 || w.rewardsYtdEur > 0 || w.earnEur > 0) && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                        {w.cashbackYtdEur > 0 && (
                          <span title={`Cashback maturato nel ${currentYear}`} className="rounded bg-[#10b981]/15 px-1.5 py-0.5 text-[#34d399]">↩ Cashback {currentYear}: {fmtEur(w.cashbackYtdEur)}</span>
                        )}
                        {w.rewardsYtdEur > 0 && (
                          <span title={`Rewards maturate nel ${currentYear}`} className="rounded bg-[#8b5cf6]/15 px-1.5 py-0.5 text-[#c4b5fd]">✦ Rewards {currentYear}: {fmtEur(w.rewardsYtdEur)}</span>
                        )}
                        {w.earnEur > 0 && (
                          <span title="Earn verificato da posizioni e redemption on-chain; nessuna transazione sintetica" className="rounded bg-[#3b82f6]/15 px-1.5 py-0.5 text-[#93c5fd]">◆ Earn: {fmtEur(w.earnEur)}</span>
                        )}
                      </div>
                    )}
                  </a>

                  {/* Sync result badge */}
                  {syncResults[w.id] && (
                    <div className={`text-xs px-2 py-0.5 rounded flex-shrink-0 ${syncResults[w.id].error ? 'bg-[#dc2626]/20 text-[#fca5a5]' : 'bg-[#10b981]/20 text-[#34d399]'}`}>
                      {syncResults[w.id].error ? `⚠ ${syncResults[w.id].error}` : `+${syncResults[w.id].newTx} tx`}
                    </div>
                  )}

                  {/* Azioni: sync (on-chain) o import (custodial) */}
                  {!NON_SYNCABLE_UI.has(w.chain) && w.address ? (
                    <button
                      onClick={() => syncWallet({ preventDefault: () => {}, stopPropagation: () => {} } as React.MouseEvent, w.id)}
                      disabled={syncing === w.id}
                      title={w.lastSyncedAt ? `Ultima sync: ${new Date(w.lastSyncedAt).toLocaleString('it-IT')}` : 'Mai sincronizzato'}
                      className="flex min-h-11 flex-shrink-0 items-center gap-1.5 rounded-lg bg-[#1e2535] px-3 py-2 text-xs text-[#64748b] transition-colors hover:bg-[#252d3d] hover:text-white disabled:opacity-40 md:min-h-0 md:px-2.5 md:py-1.5"
                    >
                      <span className={syncing === w.id ? 'animate-spin inline-block' : ''}>⟳</span>
                      {syncing === w.id ? 'Sync...' : 'Sync'}
                    </button>
                  ) : !NON_SYNCABLE_UI.has(w.chain) && !w.address ? (
                    editingAddress?.id === w.id ? (
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <input
                          autoFocus
                          value={editingAddress.value}
                          onChange={e => setEditingAddress({ id: w.id, value: e.target.value })}
                          onKeyDown={e => { if (e.key === 'Enter') saveAddress(); if (e.key === 'Escape') setEditingAddress(null) }}
                          placeholder="0x..."
                          className="bg-[#0f1117] border border-[#3b82f6]/50 text-white text-xs px-2 py-1 rounded font-mono w-36 focus:outline-none focus:border-[#3b82f6]"
                        />
                        <button onClick={saveAddress} disabled={savingAddress}
                          className="text-xs bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white px-2 py-1 rounded">
                          {savingAddress ? '...' : '✓'}
                        </button>
                        <button onClick={() => setEditingAddress(null)}
                          className="text-xs text-[#64748b] hover:text-white px-1 py-1">✕</button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setEditingAddress({ id: w.id, value: '' })}
                        className="flex-shrink-0 text-xs text-[#475569] hover:text-[#64748b] px-2 py-1.5 rounded-lg border border-dashed border-[#252d3d] hover:border-[#334155] transition-colors"
                        title="Imposta indirizzo on-chain per abilitare sync"
                      >
                        + indirizzo
                      </button>
                    )
                  ) : w.chain === 'nexo' ? (
                    <a href={`/import?wallet=Nexo`}
                      className="flex min-h-11 flex-shrink-0 items-center gap-1.5 rounded-lg bg-[#1e2535] px-3 py-2 text-xs text-[#64748b] transition-colors hover:bg-[#252d3d] hover:text-white md:min-h-0 md:px-2.5 md:py-1.5">
                      ↑ Import
                    </a>
                  ) : w.chain === 'nexo_pro' ? (
                    <span
                      title="Import Nexo Pro non ancora supportato — formato export diverso da quello implementato"
                      className="flex-shrink-0 text-xs bg-[#1e2535] text-[#334155] px-2.5 py-1.5 rounded-lg opacity-50"
                    >
                      WIP
                    </span>
                  ) : null}

                  {/* Modifica (nome/chain/indirizzo) */}
                  {(w.members?.length??0)>1 && <details className="text-xs text-[#94a3b8]">
                    <summary className="cursor-pointer">Gestisci record chain</summary>
                    <div className="space-y-2 pt-2">
                      {w.members!.map(member=><div key={member.id} className="flex flex-wrap gap-2 items-center">
                        <span>{chainLabel(member.chain)} · #{member.id}{member.archived?' · archiviato':''}</span>
                        <button onClick={e=>{setEditError('');setEditWallet({id:member.id,name:member.name,chain:member.chain,address:member.address??'',earnEnabled:!!member.earnEnabled})}}>Modifica record</button>
                        <button onClick={e=>toggleArchived(e,member.id,member.archived)}>{member.archived?'Ripristina':'Archivia'}</button>
                        {!NON_SYNCABLE_UI.has(member.chain)&&member.address&&<button onClick={e=>syncWallet(e,member.id,true)}>Sync chain</button>}
                      </div>)}
                    </div>
                  </details>}
                  <button
                    onClick={e => { e.preventDefault(); e.stopPropagation(); setEditError(''); const record=w.members?.find(m=>m.id===w.id)??w;setEditWallet({ id: record.id, name: record.name, chain: record.chain, address: record.address ?? '', earnEnabled: Boolean(record.earnEnabled) }) }}
                    title="Modifica wallet (nome, chain, indirizzo)"
                    className="min-h-11 min-w-11 flex-shrink-0 rounded-lg px-3 py-2 text-xs text-[#475569] transition-colors hover:bg-[#1e2535] hover:text-white md:min-h-0 md:min-w-0 md:px-2 md:py-1.5"
                  >
                    ✎
                  </button>

                  {/* Archivia / ripristina */}
                  <button
                    onClick={e => toggleArchived(e, w.id, w.archived)}
                    disabled={archiving === w.id}
                    title={w.archived ? 'Ripristina wallet' : 'Archivia wallet'}
                    className="min-h-11 min-w-11 flex-shrink-0 rounded-lg px-3 py-2 text-xs text-[#475569] transition-colors hover:bg-[#1e2535] hover:text-white disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-2 md:py-1.5"
                  >
                    {w.archived ? 'Ripristina' : '🗄'}
                  </button>
                  {/* /Archivia / ripristina */}

                  {/* Elimina definitivamente */}
                  <button
                    onClick={e => deleteWallet(e, w.id, w.name)}
                    disabled={deleting === w.id}
                    title={`Elimina definitivamente "${w.name || 'wallet'}" (bloccato se ha transazioni)`}
                    className="min-h-11 min-w-11 flex-shrink-0 rounded-lg px-3 py-2 text-xs text-[#ef4444] transition-colors hover:bg-[#1e2535] hover:text-[#f87171] disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-2 md:py-1.5"
                  >
                    {deleting === w.id ? '…' : w.archived ? 'Elimina' : '🗑'}
                  </button>
                  {/* /Elimina definitivamente */}

                  {/* Value + tx count */}
                  <a href={`/wallets/${w.id}`} className="ml-auto flex min-h-11 min-w-0 flex-shrink-0 items-center gap-2 text-right md:min-h-0">
                    <div className="min-w-0">
                      {w.balanceUnavailable ? (
                        <div className="max-w-28 text-xs font-medium leading-tight text-[#f59e0b]">Saldo non disponibile</div>
                      ) : (
                        <div className={`text-sm font-medium ${w.valueEur > 0 ? 'text-[#10b981]' : w.valueEur < 0 ? 'text-[#ef4444]' : 'text-[#475569]'}`}>
                          {fmtEur(w.valueEur)}
                        </div>
                      )}
                      <div className="text-xs text-[#475569]">
                        {fmtInt(w.txCount ?? 0)} tx
                      </div>
                    </div>
                    <span className="text-[#475569] text-sm">›</span>
                  </a>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {toast && (
        <div className={`fixed bottom-4 right-4 z-[60] max-w-sm text-sm px-4 py-3 rounded-lg shadow-lg border ${
          toast.type === 'error'
            ? 'bg-[#7f1d1d] border-[#ef4444]/50 text-[#fecaca]'
            : 'bg-[#064e3b] border-[#10b981]/50 text-[#a7f3d0]'
        }`}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}
