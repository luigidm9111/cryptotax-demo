'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

export default function RegisterPage() {
  const router = useRouter()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Registrazione fallita')
        return
      }
      router.push('/dashboard')
    } catch {
      setError('Errore di connessione')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <Link href="/" className="inline-flex items-center gap-2 mb-6">
            <span className="text-white font-bold text-2xl tracking-tight">Crypto Tax</span>
            <span className="text-[#3b82f6] font-bold text-2xl">IT</span>
          </Link>
          <h1 className="text-2xl font-bold text-white">Crea il tuo account</h1>
          <p className="text-[#64748b] text-sm mt-1">14 giorni di trial gratuito, 100 transazioni</p>
        </div>

        <form onSubmit={handleSubmit} className="bg-[#161b27] border border-[#252d3d] rounded-xl p-6 space-y-4">
          {error && (
            <div className="bg-[#431407] border border-[#dc2626]/40 rounded-lg px-4 py-3 text-sm text-[#fca5a5]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-[#94a3b8] text-sm mb-1.5">Nome</label>
            <input
              type="text"
              required
              value={name}
              onChange={e => setName(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-2.5 text-sm text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] transition-colors"
              placeholder="Il tuo nome"
            />
          </div>

          <div>
            <label className="block text-[#94a3b8] text-sm mb-1.5">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-2.5 text-sm text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] transition-colors"
              placeholder="nome@esempio.it"
            />
          </div>

          <div>
            <label className="block text-[#94a3b8] text-sm mb-1.5">Password</label>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={e => setPassword(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-2.5 text-sm text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] transition-colors"
              placeholder="Min. 8 caratteri"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-50 text-white font-medium py-2.5 rounded-lg text-sm transition-all"
          >
            {loading ? 'Registrazione...' : 'Crea Account'}
          </button>
        </form>

        <p className="text-center text-sm text-[#64748b] mt-6">
          Hai gia un account?{' '}
          <Link href="/login" className="text-[#3b82f6] hover:text-[#60a5fa] transition-colors">
            Accedi
          </Link>
        </p>
      </div>
    </div>
  )
}
