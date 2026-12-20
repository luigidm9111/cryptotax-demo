'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import Sidebar from '@/components/Sidebar'

interface TrialInfo {
  user: { id: number; email: string; name: string; role: string }
  txCount: number
  trialStatus: { isActive: boolean; daysLeft: number; txUsed: number; txLimit: number; isPremium: boolean }
}

export default function TrialPage() {
  const [info, setInfo] = useState<TrialInfo | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/trial-status')
      .then(r => r.json())
      .then(setInfo)
      .catch(console.error)
      .finally(() => setLoading(false))
  }, [])

  return (
    <div className="min-h-screen bg-[#0a0e17]">
      <Sidebar />
      <div className="lg:ml-64 p-6 lg:p-8 max-w-4xl">
        <h1 className="text-2xl font-bold text-white mb-6">Stato Trial</h1>

        {loading ? (
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-8 text-center">
            <p className="text-[#64748b]">Caricamento...</p>
          </div>
        ) : !info ? (
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-8 text-center">
            <p className="text-[#ef4444]">Errore nel caricamento</p>
          </div>
        ) : info.trialStatus.isPremium ? (
          <div className="bg-gradient-to-r from-green-900/30 to-emerald-900/30 border border-green-500/30 rounded-xl p-8 text-center">
            <p className="text-green-400 text-lg font-bold">Account Premium attivo</p>
            <p className="text-[#94a3b8] mt-2">Nessuna limitazione sulle transazioni</p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-6">
              <h2 className="text-lg font-semibold text-white mb-4">Transazioni</h2>
              <div className="flex items-end gap-3 mb-4">
                <span className="text-4xl font-bold text-white">{info.trialStatus.txUsed}</span>
                <span className="text-[#64748b] text-lg">/ {info.trialStatus.txLimit} transazioni</span>
              </div>
              <div className="w-full bg-[#0f1117] rounded-full h-3">
                <div
                  className={`h-3 rounded-full transition-all ${
                    info.trialStatus.txUsed >= info.trialStatus.txLimit
                      ? 'bg-gradient-to-r from-red-500 to-red-600'
                      : info.trialStatus.txUsed >= info.trialStatus.txLimit * 0.8
                        ? 'bg-gradient-to-r from-amber-500 to-orange-500'
                        : 'bg-gradient-to-r from-blue-500 to-purple-500'
                  }`}
                  style={{ width: `${Math.min(100, (info.trialStatus.txUsed / info.trialStatus.txLimit) * 100)}%` }}
                />
              </div>
            </div>

            <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-6">
              <h2 className="text-lg font-semibold text-white mb-2">Scadenza trial</h2>
              <p className="text-[#94a3b8]">
                {info.trialStatus.daysLeft > 0
                  ? `${info.trialStatus.daysLeft} giorni rimasti`
                  : 'Trial scaduto'}
              </p>
            </div>

            <div className="bg-gradient-to-r from-blue-900/30 to-purple-900/30 border border-blue-500/20 rounded-xl p-6">
              <h2 className="text-lg font-semibold text-white mb-2">Sblocca il potenziale completo</h2>
              <p className="text-[#94a3b8] mb-4">Passa a Premium per transazioni illimitate, esportazione fiscale e supporto prioritario.</p>
              <Link
                href="#"
                className="inline-block bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white font-medium px-6 py-2.5 rounded-lg text-sm transition-all"
              >
                Scopri Premium
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
