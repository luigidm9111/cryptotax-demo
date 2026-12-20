'use client'
import { useCallback, useEffect, useState, useRef } from 'react'

interface Notification {
  id: number
  type: string
  message: string
  read: boolean
  createdAt: string
}

// created_at arriva come "YYYY-MM-DD HH:MM:SS" (UTC): Safari non legge lo spazio.
function parseUtc(iso: string) {
  return new Date(iso.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'))
}

function timeAgo(iso: string) {
  const diffMs = Date.now() - parseUtc(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'ora'
  if (mins < 60) return `${mins}m fa`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h fa`
  const days = Math.floor(hours / 24)
  return `${days}g fa`
}

function fullDate(iso: string) {
  const d = parseUtc(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'medium', timeStyle: 'short' }).format(d)
}

function typeLabel(type: string) {
  if (type === 'position_alert') return 'Posizione'
  if (type.includes('error')) return 'Errore sync'
  if (type === 'daily_sync') return 'Sync'
  return 'Notifica'
}

function markRead(body: { id: number } | { all: true }) {
  return fetch('/api/notifications/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {})
}

/**
 * Campanella con numero da leggere. Il menu elenca solo le notifiche non lette;
 * toccandone una si apre il testo intero in un popup (e diventa letta).
 * "Leggi tutto" le segna tutte come lette e svuota l'elenco.
 * Il tocco sulla push apre l'app con ?n=ID: il popup mostra quel messaggio.
 * placement: 'sidebar' (desktop) o 'mobile' (riga in cima alla pagina);
 * il deep link lo gestisce solo l'istanza visibile.
 */
export default function NotificationBell({ placement = 'sidebar' }: { placement?: 'sidebar' | 'mobile' }) {
  const [items, setItems] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [open, setOpen] = useState(false)
  const [viewing, setViewing] = useState<Notification | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  // Lette da questo dispositivo: un caricamento partito prima del "segna letta"
  // non deve riportarle a non lette (ne rialzare il numero).
  const readLocal = useRef<Set<number>>(new Set())

  // Elenco: tutte le non lette + sempre le ultime 3 (anche se lette).
  const load = useCallback(() => {
    fetch('/api/notifications?limit=50')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return
        const all: Notification[] = d.notifications
        let stale = 0
        const mapped = all.map(n => {
          if (!n.read && readLocal.current.has(n.id)) { stale++; return { ...n, read: true } }
          return n
        })
        setItems(mapped.filter((n, i) => !n.read || i < 3))
        setUnreadCount(Math.max(0, d.unreadCount - stale))
      })
      .catch(() => {})
  }, [])

  const show = useCallback((n: Notification) => {
    setViewing(n)
    setOpen(false)
    if (!n.read && !readLocal.current.has(n.id)) {
      readLocal.current.add(n.id)
      markRead({ id: n.id })
      setItems(prev => prev.map(x => x.id === n.id ? { ...x, read: true } : x))
      setUnreadCount(c => Math.max(0, c - 1))
    }
  }, [])

  useEffect(() => {
    load()
    const interval = setInterval(load, 60_000)
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [load])

  // Apertura dalla push: /pagina?n=ID → popup con il testo completo.
  useEffect(() => {
    const isDesktop = window.matchMedia('(min-width: 768px)').matches
    if ((placement === 'sidebar') !== isDesktop) return
    const url = new URL(window.location.href)
    const id = Number(url.searchParams.get('n'))
    if (!Number.isSafeInteger(id) || id <= 0) return
    url.searchParams.delete('n')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    fetch(`/api/notifications?id=${id}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.notification) show(d.notification) })
      .catch(() => {})
  }, [placement, show])

  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('touchstart', onClick)
    return () => { document.removeEventListener('mousedown', onClick); document.removeEventListener('touchstart', onClick) }
  }, [open])

  useEffect(() => {
    if (!viewing) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setViewing(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [viewing])

  const toggleOpen = () => {
    const next = !open
    setOpen(next)
    if (next) load()
  }

  // Azzera il numero ma lascia in vista le ultime 3.
  const readAll = () => {
    markRead({ all: true })
    items.forEach(n => readLocal.current.add(n.id))
    setItems(prev => prev.map(n => ({ ...n, read: true })).slice(0, 3))
    setUnreadCount(0)
  }

  const isError = (n: Notification) => n.type.includes('error')

  return (
    <div ref={ref} className="relative">
      <button
        onClick={toggleOpen}
        aria-label={unreadCount > 0 ? `Notifiche, ${unreadCount} da leggere` : 'Notifiche'}
        className={`relative text-[#94a3b8] hover:text-white text-lg leading-none rounded-lg hover:bg-[#1e2535] transition-colors ${placement === 'mobile' ? 'p-2 bg-[#161b27]/80 border border-[#252d3d]' : 'p-1.5'}`}
      >
        🔔
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 bg-[#ef4444] text-white text-[10px] font-bold rounded-full min-w-[16px] h-4 flex items-center justify-center px-1">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-[min(20rem,calc(100vw-2rem))] max-h-[60dvh] overflow-y-auto bg-[#161b27] border border-[#252d3d] rounded-xl shadow-xl z-50">
          <div className="sticky top-0 bg-[#161b27] px-4 py-3 border-b border-[#252d3d] flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-white">Notifiche</span>
            {unreadCount > 0 && (
              <button onClick={readAll} className="text-xs text-[#60a5fa] hover:text-white">Leggi tutto</button>
            )}
          </div>
          {items.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#475569]">Nessuna notifica</div>
          ) : (
            items.map(n => (
              <button key={n.id} onClick={() => show(n)} className="block w-full text-left px-4 py-3 border-b border-[#1e2535] last:border-b-0 hover:bg-[#1e2535]">
                <div className={`flex gap-2 text-sm ${isError(n) ? 'text-[#fca5a5]' : n.read ? 'text-[#94a3b8]' : 'text-[#e2e8f0]'}`}>
                  {!n.read && <span aria-label="da leggere" className="mt-1.5 h-2 w-2 flex-shrink-0 rounded-full bg-[#0a84ff]" />}
                  <span className="line-clamp-2">{isError(n) && '⚠ '}{n.message}</span>
                </div>
                <div className="text-[10px] text-[#475569] mt-1">{timeAgo(n.createdAt)} · tocca per leggere</div>
              </button>
            ))
          )}
        </div>
      )}

      {viewing && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" onClick={() => setViewing(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Notifica"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-md max-h-[80dvh] overflow-y-auto bg-[#161b27] border border-[#252d3d] rounded-2xl shadow-2xl p-5"
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className={`text-xs font-medium ${isError(viewing) ? 'text-[#fca5a5]' : 'text-[#60a5fa]'}`}>{typeLabel(viewing.type)}</span>
              <span className="text-[11px] text-[#64748b]">{fullDate(viewing.createdAt)}</span>
            </div>
            <p className="text-[15px] leading-relaxed text-[#e2e8f0] whitespace-pre-wrap break-words">{viewing.message}</p>
            <button onClick={() => setViewing(null)} className="mt-5 w-full rounded-xl bg-[#1e2535] py-2.5 text-sm text-white hover:bg-[#252d3d]">Chiudi</button>
          </div>
        </div>
      )}
    </div>
  )
}
