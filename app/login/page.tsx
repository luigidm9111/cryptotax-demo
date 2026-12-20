'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

export default function LoginPage() {
  const router = useRouter()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Credenziali non valide')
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
          <h1 className="text-2xl font-bold text-white">Bentornato</h1>
          <p className="text-[#64748b] text-sm mt-1">Inserisci la password</p>
        </div>

        <form onSubmit={handleSubmit} className="bg-[#161b27] border border-[#252d3d] rounded-2xl p-4 space-y-4">
          {error && (
            <div className="bg-[#431407] border border-[#dc2626]/40 rounded-lg px-4 py-3 text-sm text-[#fca5a5]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-[#94a3b8] text-sm mb-1.5">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={e => setPassword(e.target.value)}
              className="ios-field w-full bg-[#0f1117] border border-[#252d3d] rounded-xl px-3 py-2.5 text-base text-white placeholder-[#475569] focus:outline-none focus:border-[#3b82f6] transition-colors"
              autoFocus
              autoComplete="current-password"
              placeholder="La tua password"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="ios-btn ios-btn-filled w-full"
          >
            {loading ? 'Accesso...' : 'Accedi'}
          </button>
        </form>

        <p className="text-center text-sm text-[#64748b] mt-6">
          Non hai un account?{' '}
          <Link href="/register" className="text-[#3b82f6] hover:text-[#60a5fa] transition-colors">
            Registrati
          </Link>
        </p>
      </div>
    </div>
  )
}
