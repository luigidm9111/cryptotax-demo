'use client'
import { useEffect, useState } from 'react'
import Sidebar from '@/components/Sidebar'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'
// Icone inline per evitare dipendenza lucide-react

interface AdminUser {
  id: number
  email: string
  name: string
  role: string
  isPremium: number
  createdAt: string
  trialExpiresAt: string
  trialTxLimit: number
  txCount: number
  walletCount: number
}

export default function AdminPage() {
  const resource=useSnapshot<{users:AdminUser[]}>('/api/admin/users')
  const users=resource.data?.users??[]
  const loading=!resource.data
  const error=resource.error

  return (
    <div className="min-h-screen bg-[#0a0e17]">
      <Sidebar />
      <div className="lg:ml-64 p-6 lg:p-8 max-w-6xl">
        <h1 className="text-2xl font-bold text-white mb-6 flex items-center gap-2">
          👥
          Admin — Gestione Utenti
        </h1>

        {loading ? (
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-8 text-center">
            <SnapshotNotice error={error}/>
          </div>
        ) : error ? (
          <div className="bg-[#161b27] border border-[#dc2626]/40 rounded-xl p-8 text-center">
            <p className="text-[#ef4444]">{error}</p>
          </div>
        ) : (
          <>
            <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4 mb-6 flex gap-6 text-sm">
              <span className="text-[#94a3b8]">Utenti totali: <strong className="text-white">{users.length}</strong></span>
              <span className="text-[#94a3b8]">Premium: <strong className="text-green-400">{users.filter(u => u.isPremium).length}</strong></span>
              <span className="text-[#94a3b8]">Trial: <strong className="text-amber-400">{users.filter(u => !u.isPremium).length}</strong></span>
            </div>

            <div className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#252d3d]">
                      <th className="text-left text-[#94a3b8] font-medium px-4 py-3">Utente</th>
                      <th className="text-left text-[#94a3b8] font-medium px-4 py-3">Ruolo</th>
                      <th className="text-right text-[#94a3b8] font-medium px-4 py-3">
                        <span className="inline-flex items-center gap-1">💳 Transazioni</span>
                      </th>
                      <th className="text-right text-[#94a3b8] font-medium px-4 py-3">
                        <span className="inline-flex items-center gap-1">🏦 Wallet</span>
                      </th>
                      <th className="text-left text-[#94a3b8] font-medium px-4 py-3">Piano</th>
                      <th className="text-left text-[#94a3b8] font-medium px-4 py-3">Registrato</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map(u => (
                      <tr key={u.id} className="border-b border-[#252d3d]/50 hover:bg-[#1a2035] transition-colors">
                        <td className="px-4 py-3">
                          <p className="text-white font-medium">{u.name}</p>
                          <p className="text-[#64748b] text-xs">{u.email}</p>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            u.role === 'admin'
                              ? 'bg-purple-500/20 text-purple-400'
                              : u.role === 'owner'
                                ? 'bg-blue-500/20 text-blue-400'
                                : 'bg-[#252d3d] text-[#94a3b8]'
                          }`}>
                            {u.role}
                          </span>
                        </td>
                        <td className="text-right px-4 py-3 text-white">{u.txCount.toLocaleString('it-IT')}</td>
                        <td className="text-right px-4 py-3 text-white">{u.walletCount}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            u.isPremium
                              ? 'bg-green-500/20 text-green-400'
                              : 'bg-amber-500/20 text-amber-400'
                          }`}>
                            {u.isPremium ? 'Premium' : 'Trial'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-[#64748b] text-xs">
                          {new Date(u.createdAt).toLocaleDateString('it-IT')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
