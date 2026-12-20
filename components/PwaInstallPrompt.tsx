'use client'
import { useEffect, useState } from 'react'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export default function PwaInstallPrompt() {
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [isIos, setIsIos] = useState(false)
  const [isInstalled, setIsInstalled] = useState(false)

  useEffect(() => {
    // iOS legacy espone navigator.standalone; display-mode da solo non basta.
    const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true
    if (window.matchMedia('(display-mode: standalone)').matches || iosStandalone) {
      setIsInstalled(true)
      return
    }

    // iOS: Safari non supporta beforeinstallprompt
    const ua = navigator.userAgent
    const ios = /iphone|ipad|ipod/i.test(ua) && !/crios|fxios/i.test(ua)
    setIsIos(ios)

    // Android/Chrome: intercetta evento
    const handler = (e: Event) => {
      e.preventDefault()
      setPrompt(e as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', handler)

    // Dismissed persistito in sessionStorage (non rompere ogni visita)
    if (sessionStorage.getItem('pwa-dismissed')) setDismissed(true)

    return () => window.removeEventListener('beforeinstallprompt', handler)
  }, [])

  const install = async () => {
    if (!prompt) return
    await prompt.prompt()
    const { outcome } = await prompt.userChoice
    if (outcome === 'accepted') setIsInstalled(true)
    setPrompt(null)
  }

  const dismiss = () => {
    setDismissed(true)
    sessionStorage.setItem('pwa-dismissed', '1')
  }

  if (isInstalled || dismissed) return null
  if (!prompt && !isIos) return null

  return (
    <div className="fixed bottom-[calc(var(--nav)+var(--sab)+1rem)] left-1/2 -translate-x-1/2 z-50 max-w-sm w-full px-4">
      <div className="bg-[#1e2535] border border-[#252d3d] rounded-xl px-4 py-3 flex items-center gap-3 shadow-xl">
        <div className="text-2xl">📲</div>
        <div className="flex-1 min-w-0">
          <div className="text-white text-sm font-medium">Installa l&apos;app</div>
          <div className="text-[#64748b] text-xs mt-0.5">
            {isIos
              ? 'Tocca  → "Aggiungi a Home" in Safari'
              : 'Accesso rapido dal telefono'}
          </div>
        </div>
        {!isIos && (
          <button
            onClick={install}
            className="shrink-0 bg-[#3b82f6] hover:bg-[#2563eb] text-white text-xs px-3 py-1.5 rounded-lg"
          >
            Installa
          </button>
        )}
        <button onClick={dismiss} className="shrink-0 text-[#475569] hover:text-white text-lg leading-none px-1">
          ×
        </button>
      </div>
    </div>
  )
}
