'use client'
import { useEffect, useState } from 'react'

interface TrialInfo {
  isTrial: boolean
  txUsed: number
  txLimit: number
  daysRemaining: number
}

export default function TrialBanner() {
  const [info, setInfo] = useState<TrialInfo | null>(null)

  useEffect(() => {
    fetch('/api/trial-status')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        const ts = d?.trialStatus
        if (ts && !ts.isPremium) {
          const daysRemaining = ts.expiresAt
            ? Math.max(0, Math.ceil((new Date(ts.expiresAt).getTime() - Date.now()) / 86_400_000))
            : 0
          setInfo({
            isTrial: true,
            txUsed: d.txCount ?? ts.txCount ?? 0,
            txLimit: ts.txLimit ?? 100,
            daysRemaining,
          })
        }
      })
      .catch(() => {})
  }, [])

  if (!info) return null

  const pct = Math.round((info.txUsed / info.txLimit) * 100)
  const isWarning = pct >= 80
  const isExceeded = info.txUsed >= info.txLimit

  if (isExceeded) {
    return (
      <div className="bg-[#431407] border border-[#dc2626]/40 rounded-xl p-3 flex items-center gap-3 text-sm flex-wrap">
        <span className="text-xl">🚫</span>
        <div className="flex-1 min-w-0">
          <span className="text-[#fca5a5] font-medium">Trial terminato</span>
          <span className="text-[#fca5a5]/80"> — {info.txUsed}/{info.txLimit} transazioni usate.</span>
        </div>
        <button className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white text-sm px-4 py-1.5 rounded-lg transition-all whitespace-nowrap">
          Upgrade a Premium
        </button>
      </div>
    )
  }

  return (
    <div className={`border rounded-xl p-3 flex items-center gap-3 text-sm ${isWarning ? 'bg-[#422006] border-[#f59e0b]/40' : 'bg-[#0f1a2d] border-[#3b82f6]/30'}`}>
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${isWarning ? 'bg-[#f59e0b]' : 'bg-[#3b82f6]'}`} />
      <div className="flex-1 min-w-0">
        <span className="text-[#94a3b8]">
          Trial: <span className="text-white font-medium">{info.txUsed}/{info.txLimit}</span> transazioni usate,{' '}
          <span className="text-white font-medium">{info.daysRemaining}</span> giorni rimasti
        </span>
        <div className="mt-1.5 h-1.5 bg-[#252d3d] rounded-full overflow-hidden max-w-[200px]">
          <div
            className={`h-full rounded-full transition-all ${isWarning ? 'bg-[#f59e0b]' : 'bg-[#3b82f6]'}`}
            style={{ width: `${Math.min(pct, 100)}%` }}
          />
        </div>
      </div>
    </div>
  )
}
