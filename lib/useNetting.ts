'use client'
import { useState, useEffect } from 'react'

const KEY = 'crypto-tax-netting'

export function useNetting() {
  const [netting, setNettingState] = useState(true) // default: aggressivo

  useEffect(() => {
    const stored = localStorage.getItem(KEY)
    if (stored !== null) setNettingState(stored === 'true')
  }, [])

  const toggle = () => setNettingState(n => {
    const next = !n
    localStorage.setItem(KEY, String(next))
    return next
  })

  const setNetting = (val: boolean) => {
    localStorage.setItem(KEY, String(val))
    setNettingState(val)
  }

  return { netting, toggle, setNetting }
}
