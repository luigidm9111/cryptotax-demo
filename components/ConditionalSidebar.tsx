'use client'
import { usePathname } from 'next/navigation'
import Sidebar from './Sidebar'
import PullToRefresh from './PullToRefresh'
import NotificationBell from './NotificationBell'
import { TaxAssistantLauncher } from './TaxAssistant'

const PUBLIC_PATHS = ['/', '/login', '/register']

export default function ConditionalSidebar({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  if (PUBLIC_PATHS.includes(pathname)) return <PullToRefresh className="flex-1 md:overflow-y-auto">{children}</PullToRefresh>

  return <>
    <Sidebar />
    <PullToRefresh className="min-h-[100dvh] md:min-h-0 min-w-0 flex-1 md:overflow-y-auto p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(var(--nav)+var(--sab)+2rem)] md:p-6 md:pt-6 md:pb-6">
      {/* Mobile: campanella in alto a destra, in una riga sua per non coprire i comandi delle pagine */}
      <div className="md:hidden flex justify-end mb-2"><NotificationBell placement="mobile" /></div>
      <div key={pathname} className="page-in">{children}</div>
    </PullToRefresh>
    <TaxAssistantLauncher />
  </>
}
