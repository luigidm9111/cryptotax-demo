'use client'
import { useEffect, useRef, useState } from 'react'

// Pull-to-refresh manuale: nelle PWA installate (standalone, no chrome del browser)
// il gesto nativo del sistema operativo non è disponibile, va reimplementato via touch events.
// Attivo solo se lo scroll è già in cima (scrollTop<=0) per non interferire con lo scroll normale.
const THRESHOLD = 70
const MAX_PULL = 110

export default function PullToRefresh({ children, className }: { children: React.ReactNode; className?: string }) {
  const containerRef = useRef<HTMLElement>(null)
  const startY = useRef<number | null>(null)
  const [pull, setPull] = useState(0)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onTouchStart = (e: TouchEvent) => {
      if (el.scrollTop <= 0 && window.scrollY <= 0 && !refreshing) {
        startY.current = e.touches[0].clientY
      } else {
        startY.current = null
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (startY.current === null || refreshing) return
      const delta = e.touches[0].clientY - startY.current
      if (delta > 0 && el.scrollTop <= 0 && window.scrollY <= 0) {
        e.preventDefault()
        setPull(Math.min(delta * 0.5, MAX_PULL))
      } else if (delta <= 0) {
        startY.current = null
        setPull(0)
      }
    }

    const onTouchEnd = () => {
      if (startY.current === null) return
      if (pull >= THRESHOLD) {
        setRefreshing(true)
        setPull(THRESHOLD)
        window.location.reload()
      } else {
        setPull(0)
      }
      startY.current = null
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
    }
  }, [pull, refreshing])

  return (
    <main ref={containerRef} className={className}>
      <div
        className="flex items-center justify-center overflow-hidden transition-[height] duration-150 ease-out"
        style={{ height: pull }}
      >
        <div
          className={`w-6 h-6 border-2 border-[#3b82f6] border-t-transparent rounded-full ${refreshing || pull >= THRESHOLD ? 'animate-spin' : ''}`}
          style={{ opacity: Math.min(pull / THRESHOLD, 1), transform: `rotate(${pull * 3}deg)` }}
        />
      </div>
      {children}
    </main>
  )
}
