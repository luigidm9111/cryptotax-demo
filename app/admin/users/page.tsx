'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'

interface User {
  id: number
  name: string
  email: string
  role: string
  txCount: number
  walletCount: number
  isTrial: boolean
  isPremium: boolean
  createdAt: string
}

interface Stats {
  totalUsers: number
  totalTransactions: number
  totalWallets: number
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
      <div className="text-[#64748b] text-xs uppercase tracking-wide mb-1">{label}</div>
      <div className="text-2xl font-bold text-white">{typeof value === 'number' ? value.toLocaleString() : value}</div>
    </div>
  )
}

export default function AdminUsersPage() {
  const router = useRouter()
  const resource=useSnapshot<{users:User[]}>('/api/admin/users')
  const statsResource=useSnapshot<Stats>('/api/admin/stats')
  const users=resource.data?.users??[]
  const stats=statsResource.data
  const loading=!resource.data
  const error=resource.error

  if (loading) return (
    <SnapshotNotice error={error}/>
  )

  return (
    <div className="space-y-6 max-w-7xl">
      <h1 className="text-xl font-bold text-white">Admin — Utenti</h1>

      {error && (
        <div className="bg-[#431407] border border-[#dc2626]/40 rounded-xl px-4 py-3 text-sm text-[#fca5a5]">
          {error}
        </div>
      )}

      {stats && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <StatCard label="Utenti totali" value={stats.totalUsers} />
          <StatCard label="Transazioni totali" value={stats.totalTransactions} />
          <StatCard label="Wallet totali" value={stats.totalWallets} />
        </div>
      )}

      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#252d3d] text-[#64748b] text-xs uppercase tracking-wide">
                <th className="px-4 py-3 text-left">Nome</th>
                <th className="px-4 py-3 text-left">Email</th>
                <th className="px-4 py-3 text-left">Ruolo</th>
                <th className="px-4 py-3 text-right">Transazioni</th>
                <th className="px-4 py-3 text-right">Wallet</th>
                <th className="px-4 py-3 text-left">Trial</th>
                <th className="px-4 py-3 text-left">Premium</th>
                <th className="px-4 py-3 text-left">Registrato</th>
              </tr>
            </thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id} className="border-b border-[#1e2535] hover:bg-[#1e2535] transition-colors">
                  <td className="px-4 py-2.5 text-white font-medium">{u.name}</td>
                  <td className="px-4 py-2.5 text-[#94a3b8]">{u.email}</td>
                  <td className="px-4 py-2.5">
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                      u.role === 'admin' ? 'bg-[#312e81] text-[#a5b4fc]' : 'bg-[#1e2535] text-[#94a3b8]'
                    }`}>
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[#94a3b8]">{u.txCount.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-[#94a3b8]">{u.walletCount}</td>
                  <td className="px-4 py-2.5">
                    {u.isTrial && <span className="text-[#f59e0b] text-xs">Trial</span>}
                  </td>
                  <td className="px-4 py-2.5">
                    {u.isPremium && <span className="text-[#10b981] text-xs">Premium</span>}
                  </td>
                  <td className="px-4 py-2.5 text-[#64748b] text-xs">
                    {u.createdAt ? new Date(u.createdAt).toLocaleDateString('it-IT') : '—'}
                  </td>
                </tr>
              ))}
              {users.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-[#64748b]">Nessun utente</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
