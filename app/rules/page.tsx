'use client'
import { useEffect, useState } from 'react'

const FIELDS = [
  { value: 'type', label: 'Tipo transazione' },
  { value: 'label', label: 'Label attuale' },
  { value: 'description', label: 'Descrizione' },
  { value: 'sentCurrency', label: 'Token inviato' },
  { value: 'receivedCurrency', label: 'Token ricevuto' },
  { value: 'walletSourceName', label: 'Wallet sorgente' },
  { value: 'walletDestName', label: 'Wallet destinazione' },
  { value: 'onchainSender', label: 'Mittente on-chain' },
  { value: 'onchainRecipient', label: 'Destinatario on-chain' },
  { value: 'netValue', label: 'Valore netto EUR' },
  { value: 'pnlRealized', label: 'PnL realizzato EUR' },
]
const OPS = ['eq', 'neq', 'contains', 'not_contains', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'not_empty']
const LABELS = ['cashback', 'reward', 'lending_interest', 'cost', 'lost', 'loan_fee', 'from_pool', 'to_pool', 'fix_balance', 'assimilation', 'transfer', 'unrealized_minus']

interface Condition { field: string; op: string; value: string }
interface Rule {
  id: number
  name: string
  priority: number
  conditions: string
  actionLabel: string
  isActive: number
  createdAt: string
}

function parseConditions(c: string): Condition[] {
  try { return JSON.parse(c) } catch { return [] }
}

export default function Rules() {
  const [rules, setRules] = useState<Rule[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [hideInactive, setHideInactive] = useState(false)
  const [form, setForm] = useState({ name: '', actionLabel: '', priority: 0, conditions: [{ field: 'type', op: 'eq', value: '' }] as Condition[] })

  const load = async () => {
    const res = await fetch('/api/rules')
    setRules(await res.json())
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  const deleteRule = async (id: number) => {
    await fetch(`/api/rules/${id}`, { method: 'DELETE' })
    load()
  }

  const toggleRule = async (rule: Rule) => {
    await fetch(`/api/rules/${rule.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: rule.isActive ? 0 : 1 }),
    })
    load()
  }

  const saveRule = async () => {
    await fetch('/api/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, conditions: JSON.stringify(form.conditions) }),
    })
    setShowForm(false)
    setForm({ name: '', actionLabel: '', priority: 0, conditions: [{ field: 'type', op: 'eq', value: '' }] })
    load()
  }

  const addCondition = () => setForm(f => ({ ...f, conditions: [...f.conditions, { field: 'type', op: 'eq', value: '' }] }))
  const removeCondition = (i: number) => setForm(f => ({ ...f, conditions: f.conditions.filter((_, j) => j !== i) }))
  const updateCondition = (i: number, key: keyof Condition, val: string) =>
    setForm(f => ({ ...f, conditions: f.conditions.map((c, j) => j === i ? { ...c, [key]: val } : c) }))

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="text-xl font-bold text-white">Regole Automatiche</h1>
        <div className="flex flex-wrap gap-2 items-center">
          <label className="flex items-center gap-1.5 text-sm text-[#94a3b8] cursor-pointer">
            <input type="checkbox" checked={hideInactive} onChange={e => setHideInactive(e.target.checked)} />
            Nascondi disattivate
          </label>
          <button onClick={() => setShowForm(true)}
            className="text-sm bg-[#10b981] hover:bg-[#059669] text-white px-3 py-1.5 rounded-lg transition-colors">
            + Nuova regola
          </button>
        </div>
      </div>

      {/* New rule form */}
      {showForm && (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4 space-y-4">
          <div className="text-sm font-medium text-white">Nuova Regola</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input placeholder="Nome regola"
              value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#3b82f6]" />
            <input type="number" placeholder="Priorità (più alto = prima)"
              value={form.priority} onChange={e => setForm(f => ({ ...f, priority: parseInt(e.target.value) || 0 }))}
              className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#3b82f6]" />
          </div>

          <div className="space-y-2">
            <div className="text-xs text-[#64748b] uppercase tracking-wide">Condizioni (tutte devono essere vere)</div>
            {form.conditions.map((cond, i) => (
              <div key={i} className="flex gap-2 items-center">
                <select value={cond.field} onChange={e => updateCondition(i, 'field', e.target.value)}
                  className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-2 py-1.5 text-sm text-white focus:outline-none flex-1">
                  {FIELDS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
                <select value={cond.op} onChange={e => updateCondition(i, 'op', e.target.value)}
                  className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-2 py-1.5 text-sm text-white focus:outline-none w-32">
                  {OPS.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                {!['is_empty', 'not_empty'].includes(cond.op) && (
                  <input placeholder="Valore"
                    value={cond.value} onChange={e => updateCondition(i, 'value', e.target.value)}
                    className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-2 py-1.5 text-sm text-white focus:outline-none flex-1" />
                )}
                <button onClick={() => removeCondition(i)} className="text-[#475569] hover:text-[#ef4444]">×</button>
              </div>
            ))}
            <button onClick={addCondition} className="text-xs text-[#3b82f6] hover:underline">+ Aggiungi condizione</button>
          </div>

          <div className="flex gap-3 items-center">
            <span className="text-sm text-[#64748b]">Assegna label →</span>
            <select value={form.actionLabel} onChange={e => setForm(f => ({ ...f, actionLabel: e.target.value }))}
              className="bg-[#0f1117] border border-[#252d3d] rounded-lg px-2 py-1.5 text-sm text-white focus:outline-none">
              <option value="">Scegli label...</option>
              {LABELS.map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>

          <div className="flex gap-2">
            <button onClick={saveRule} disabled={!form.name || !form.actionLabel}
              className="bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-40 text-white text-sm px-4 py-2 rounded-lg transition-colors">
              Salva
            </button>
            <button onClick={() => setShowForm(false)} className="bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] text-sm px-4 py-2 rounded-lg transition-colors">
              Annulla
            </button>
          </div>
        </div>
      )}

      {/* Rules list */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#252d3d] text-[#64748b] text-xs uppercase tracking-wide">
              <th className="px-4 py-3 text-left">Nome</th>
              <th className="px-4 py-3 text-left">Condizioni</th>
              <th className="px-4 py-3 text-left">→ Label</th>
              <th className="px-4 py-3 text-center">Priorità</th>
              <th className="px-4 py-3 text-center">Attiva</th>
              <th className="px-4 py-3 text-right">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-[#64748b]">Caricamento...</td></tr>
            ) : rules.length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-[#64748b]">Nessuna regola. Fai il seed dall&apos;Excel per estrarre le regole automatiche.</td></tr>
            ) : rules.filter(rule => !hideInactive || rule.isActive).map(rule => (
              <tr key={rule.id} className={`border-b border-[#1e2535] ${!rule.isActive ? 'opacity-50' : ''}`}>
                <td className="px-4 py-3 text-white font-medium">{rule.name}</td>
                <td className="px-4 py-3">
                  <div className="space-y-0.5">
                    {parseConditions(rule.conditions).map((c, i) => (
                      <span key={i} className="inline-flex items-center gap-1 text-xs bg-[#1e2535] px-2 py-0.5 rounded mr-1">
                        <span className="text-[#94a3b8]">{c.field}</span>
                        <span className="text-[#475569]">{c.op}</span>
                        <span className="text-white">{c.value}</span>
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span className="bg-[#1e3a8a] text-[#93c5fd] px-2 py-0.5 rounded text-xs">{rule.actionLabel}</span>
                </td>
                <td className="px-4 py-3 text-center text-[#64748b]">{rule.priority}</td>
                <td className="px-4 py-3 text-center">
                  <button onClick={() => toggleRule(rule)}
                    className={`w-10 h-5 rounded-full transition-colors ${rule.isActive ? 'bg-[#10b981]' : 'bg-[#252d3d]'}`}>
                    <div className={`w-4 h-4 bg-white rounded-full transition-transform mx-0.5 ${rule.isActive ? 'translate-x-5' : ''}`} />
                  </button>
                </td>
                <td className="px-4 py-3 text-right">
                  <button onClick={() => deleteRule(rule.id)} className="text-[#475569] hover:text-[#ef4444] text-xs transition-colors">
                    Elimina
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  )
}
