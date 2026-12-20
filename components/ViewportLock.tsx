'use client'
import { useEffect } from 'react'

// Ricetta skill pwa-ios-fullscreen (Forma): sui telefoni layout fisso 424px, zoom bloccato.
export default function ViewportLock() {
  useEffect(() => {
    const vp = document.querySelector('meta[name=viewport]')
    const m = Math.min(screen.width, screen.height)
    if (!vp || !matchMedia('(pointer:coarse)').matches) return
    const s = m < 500 ? +(m / 424).toFixed(4) : 1
    vp.setAttribute('content', `${m < 500 ? 'width=424' : 'width=device-width'},initial-scale=${s},minimum-scale=${s},maximum-scale=${s},user-scalable=no,viewport-fit=cover`)
    const stop = (e: Event) => e.preventDefault()
    const multi = (e: TouchEvent) => { if (e.touches.length > 1) e.preventDefault() }
    const ev = ['gesturestart', 'gesturechange', 'gestureend']
    ev.forEach(t => document.addEventListener(t, stop, { passive: false }))
    document.addEventListener('touchmove', multi, { passive: false })
    return () => { ev.forEach(t => document.removeEventListener(t, stop)); document.removeEventListener('touchmove', multi) }
  }, [])
  return null
}
