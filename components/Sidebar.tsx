'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import NotificationBell from './NotificationBell'

type VTDoc = Document & { startViewTransition?: (cb: () => Promise<void> | void) => { finished: Promise<void> } }

// Cambio pagina con View Transitions API (dissolvenza di sistema) se supportata; altrimenti navigazione normale (fade .page-in).
function useSmoothNav(pathname: string) {
  const router = useRouter()
  const done = useRef<(() => void) | null>(null)
  useEffect(() => { done.current?.(); done.current = null }, [pathname])
  // Indietro/avanti del browser: nessuna View Transition, quindi torna il fade di ingresso normale.
  useEffect(() => {
    const off = () => document.documentElement.classList.remove('vt-run')
    window.addEventListener('popstate', off)
    return () => window.removeEventListener('popstate', off)
  }, [])
  return useCallback((e: React.MouseEvent, href: string, after?: () => void) => {
    after?.()
    const doc = document as VTDoc
    if (!doc.startViewTransition || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (href === pathname || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    e.preventDefault()
    const root = document.documentElement
    root.classList.add('vt-run')
    // 'vt-run' resta fino alla navigazione successiva: se la tolgo a fine transizione, le animazioni di ingresso
    // (page-in/card-in) ripartono da capo e la pagina sembra ricaricarsi.
    doc.startViewTransition(() => new Promise<void>(res => {
      done.current = res
      router.push(href)
      setTimeout(res, 1200) // sicurezza: non restare mai bloccati
    }))
  }, [router, pathname])
}

const MAIN = ['/dashboard', '/transactions', '/wallets', '/tax-report']
const NAV = [
  { href: '/dashboard', icon: '◈', label: 'Dashboard' },
  { href: '/assistant', icon: '✦', label: 'AI Copilot' },
  { href: '/transactions', icon: '≡', label: 'Transazioni' },
  { href: '/rules', icon: '⚡', label: 'Regole' },
  { href: '/import', icon: '↑', label: 'Koinly CSV' },
  { href: '/wallets', icon: '◎', label: 'Wallet' },
  { href: '/sync-events', icon: '◷', label: 'Eventi sync' },
  { href: '/anomalie', icon: '⚠', label: 'Anomalie' },
  { href: '/tax-report', icon: '📋', label: 'Fisco' },
  { href: '/impostazioni', icon: '⚙', label: 'Impostazioni' },
]

interface UserInfo { name: string; role: string }

function NavLinks({ pathname, onNavigate, go }: { pathname: string; onNavigate?: () => void; go: (e: React.MouseEvent, href: string, after?: () => void) => void }) {
  return (
    <div className="flex-1 py-3 space-y-0.5 px-2">
      {NAV.map(({ href, icon, label }) => {
        const active = pathname === href || pathname.startsWith(href + '/')
        return (
          <Link
            key={href}
            href={href}
            onClick={e => go(e, href, onNavigate)}
            className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
              active
                ? 'bg-[#1e3a8a] text-white font-medium'
                : 'text-[#94a3b8] hover:text-white hover:bg-[#1e2535]'
            }`}
          >
            <span className="text-base w-5 text-center">{icon}</span>
            {label}
          </Link>
        )
      })}
    </div>
  )
}

export default function Sidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const [user, setUser] = useState<UserInfo | null>(null)
  const [more, setMore] = useState(false)
  const go = useSmoothNav(pathname)

  useEffect(() => {
    fetch('/api/auth/me').then(r => r.ok ? r.json() : null).then(d => setUser(d)).catch(() => {})
  }, [])

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    router.push('/')
    router.refresh()
  }

  const userSection = (onClose?: () => void) => user && (
    <div className="px-3 py-3 border-t border-[#252d3d] space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-white text-sm font-medium truncate">{user.name}</span>
        {user.role === 'admin' && (
          <span className="bg-[#312e81] text-[#a5b4fc] text-[10px] px-1.5 py-0.5 rounded font-medium">admin</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        {user.role === 'admin' && (
          <Link href="/admin/users" onClick={onClose} className="text-[#64748b] hover:text-[#3b82f6] text-xs transition-colors">
            Gestisci utenti
          </Link>
        )}
        <button
          onClick={handleLogout}
          className="text-[#ef4444]/60 hover:text-[#ef4444] hover:bg-[#ef4444]/10 px-2 py-1 rounded text-xs transition-colors ml-auto font-medium flex items-center gap-1"
          title="Esci"
        >
          <span>⏻</span> Esci
        </button>
      </div>
    </div>
  )

  // Indice della voce evidenziata nella barra (0-3 sezioni, 4 = Altro): l'indicatore vetro scorre li (solo transform)
  const mainIdx = NAV.filter(n => MAIN.includes(n.href)).findIndex(n => pathname === n.href || pathname.startsWith(n.href + '/'))
  const barIndex = more || mainIdx < 0 ? 4 : mainIdx

  return (
    <>
      {/* Mobile: barra in basso a 5 bottoni (4 sezioni + Altro), a filo schermo; nessun drawer. */}
      {more && <div className="md:hidden fixed inset-0 z-30" onClick={() => setMore(false)} />}
      {more && (
        <div className="bnav-sheet md:hidden fixed z-40 grid grid-cols-3 gap-1 p-2">
          {NAV.filter(n => !MAIN.includes(n.href)).map(({ href, icon, label }) => (
            <Link key={href} href={href} onClick={e => go(e, href, () => setMore(false))} className="flex flex-col items-center gap-0.5 rounded-xl py-3 text-[11px] text-[#94a3b8]">
              <span className="text-lg leading-none">{icon}</span>{label}
            </Link>
          ))}
          {user?.role === 'admin' && <Link href="/admin/users" onClick={e => go(e, '/admin/users', () => setMore(false))} className="flex flex-col items-center gap-0.5 rounded-xl py-3 text-[11px] text-[#94a3b8]"><span className="text-lg leading-none">👥</span>Utenti</Link>}
          {user && <button onClick={handleLogout} className="flex flex-col items-center gap-0.5 rounded-lg py-3 text-[11px] text-[#ef4444]/80" aria-label="Esci"><span className="text-lg leading-none">⏻</span>Esci</button>}
        </div>
      )}
      <nav aria-label="Navigazione" className="bnav md:hidden fixed inset-x-0 bottom-0 z-40"><div className="bnav-in" style={{ '--i': barIndex } as React.CSSProperties}>
        {NAV.filter(n => MAIN.includes(n.href)).map(({ href, icon, label }) => {
          const active = pathname === href || pathname.startsWith(href + '/')
          return (
            <Link key={href} href={href} onClick={e => go(e, href, () => setMore(false))} className={`flex h-full flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] whitespace-nowrap ${active ? 'bnav-on text-white' : 'text-[#94a3b8]'}`}>
              <span className="text-lg leading-none">{icon}</span>{label}
            </Link>
          )
        })}
        <button onClick={() => setMore(m => !m)} aria-label="Altro" className={`flex h-full flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] ${more || !MAIN.some(h => pathname.startsWith(h)) ? 'bnav-on text-white' : 'text-[#94a3b8]'}`}>
          <span className="text-lg leading-none">•••</span>Altro
        </button>
      </div></nav>

      {/* Desktop sidebar */}
      <nav className="hidden md:flex w-56 flex-shrink-0 bg-[#161b27] border-r border-[#252d3d] flex-col">
        <div className="px-4 py-5 border-b border-[#252d3d] flex items-center justify-between">
          <Link href="/dashboard" className="hover:opacity-80 transition-opacity">
            <span className="text-white font-bold text-lg tracking-tight">Crypto Tax</span>
            <span className="ml-1 text-[#3b82f6] font-bold">IT</span>
          </Link>
          <NotificationBell />
        </div>
        <NavLinks pathname={pathname} go={go} />
        {userSection()}
        <div className="px-4 py-3 border-t border-[#252d3d] text-xs text-[#475569]">v0.2.0</div>
      </nav>
    </>
  )
}
