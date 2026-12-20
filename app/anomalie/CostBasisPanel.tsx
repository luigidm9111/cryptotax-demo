'use client'
import { useEffect, useState } from 'react'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'
import {
  ComposedChart, Bar, Line, XAxis, YAxis, Tooltip,
  ResponsiveContainer, ReferenceLine, Cell,
} from 'recharts'

interface CbPoint {
  period: string
  recvEur: number
  sentEur: number
  netEur: number
  nullSent: number
  pnl: number
  cumCostBasis: number
}

interface DrillTx {
  id: number; date: string; type: string; label: string | null; description: string | null
  sentCurrency: string | null; sentAmount: number | null; sentEur: number | null
  recvCurrency: string | null; recvAmount: number | null; recvEur: number | null
  pnlRealized: number | null; netValue: number | null
  walletSrc: string | null; walletDst: string | null; walletName: string | null
}

function fmt(n: number) {
  return `€${n.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
}
function fmtQty(n: number) {
  if (Math.abs(n) >= 1000) return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
  if (Math.abs(n) >= 1) return n.toLocaleString('it-IT', { maximumFractionDigits: 4 })
  return n.toLocaleString('it-IT', { maximumFractionDigits: 8 })
}
function tickFmt(v: number) {
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(0)}k`
  return String(v)
}

const LABEL_OPTS = ['fix_balance', 'assimilation', 'dismissed', 'cashback', 'reward', 'staking', 'loan_fee', 'transfer']

export default function CostBasisPanel() {
  const [year, setYear] = useState('2025')
  const resource=useSnapshot<CbPoint[]>(`/api/pnl-history?year=${year}&mode=costbasis`)
  const data=resource.data??[]
  const loading=!resource.data
  const [drillDate, setDrillDate] = useState<string | null>(null)
  const drill=useSnapshot<{transactions:DrillTx[]}>(drillDate?`/api/pnl-history?date=${drillDate}`:null)
  const drillTxs=drill.data?.transactions??null
  const drillLoading=!!drillDate&&!drill.data
  const [fixingId, setFixingId] = useState<number | null>(null)
  const [customLabel, setCustomLabel] = useState<Record<number, string>>({})

  useEffect(() => {
    setDrillDate(null)
  }, [year])

  async function handleBarClick(payload: Record<string, unknown> | undefined) {
    const period = payload?.period as string | undefined
    if (!period) return
    setDrillDate(period)
  }

  async function fixLabel(id: number, label: string) {
    setFixingId(id)
    await fetch('/api/pnl-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, label: label || null }),
    })
    if (drillDate) {
      drill.refresh();resource.refresh()
    }
    setFixingId(null)
  }

  const totalNullSent = data.reduce((s, d) => s + d.nullSent, 0)
  const finalCum = data.length ? data[data.length - 1].cumCostBasis : 0

  return (
    <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-1">
        <span className="text-[#f59e0b] text-lg">💰</span>
        <div className="text-sm font-medium text-white">Andamento Cost Basis (EUR investiti in crypto)</div>
        {totalNullSent > 0 && (
          <span className="text-xs bg-[#ef4444]/20 text-[#ef4444] px-2 py-0.5 rounded-full">
            ⚠ {totalNullSent} tx con sent_value_eur NULL
          </span>
        )}
        <div className="ml-auto flex gap-1">
          {['2024', '2025', '2026', 'all'].map(y => (
            <button key={y} onClick={() => setYear(y)}
              className={`text-xs px-2 py-0.5 rounded transition-colors ${year === y ? 'bg-[#f59e0b] text-black' : 'text-[#475569] hover:text-[#94a3b8]'}`}>
              {y}
            </button>
          ))}
        </div>
      </div>
      <div className="text-xs text-[#334155] mb-3">
        Cumulativo: <span className={`font-medium ${finalCum >= 0 ? 'text-[#f59e0b]' : 'text-[#10b981]'}`}>{fmt(finalCum)}</span>
        &nbsp;·&nbsp;Barre rosse = giornate con EUR sent_value NULL (corrompono cost basis) · clicca per drill-down
      </div>

      {loading ? (
        <SnapshotNotice error={resource.error}/>
      ) : data.length === 0 ? (
        <div className="h-48 flex items-center justify-center text-[#475569] text-sm">Nessun dato</div>
      ) : (
        <ResponsiveContainer width="100%" height={200}>
          <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 4, left: 8 }}
            onClick={e => { if (e?.activePayload?.[0]) handleBarClick(e.activePayload[0].payload as Record<string, unknown>) }}
            style={{ cursor: 'pointer' }}>
            <XAxis dataKey="period" tick={{ fontSize: 9, fill: '#475569' }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
            <YAxis tick={{ fontSize: 9, fill: '#475569' }} tickLine={false} axisLine={false} tickFormatter={tickFmt} width={36} />
            <Tooltip
              contentStyle={{ background: '#0f1117', border: '1px solid #252d3d', borderRadius: 8, fontSize: 11, padding: '6px 10px' }}
              labelStyle={{ color: '#94a3b8', marginBottom: 4 }}
              formatter={(value: number, name: string) => [fmt(value), name]}
            />
            <ReferenceLine y={0} stroke="#252d3d" strokeWidth={1} />
            <Bar dataKey="netEur" name="Flusso EUR crypto" radius={[2, 2, 0, 0]} maxBarSize={20}>
              {data.map((entry, i) => (
                <Cell key={i}
                  fill={entry.nullSent > 0 ? '#ef4444' : entry.netEur >= 0 ? '#f59e0b' : '#10b981'}
                  opacity={drillDate === entry.period ? 1 : 0.65}
                />
              ))}
            </Bar>
            <Line dataKey="cumCostBasis" name="Cost basis cum." type="monotone" dot={false} stroke="#6366f1" strokeWidth={1.5} />
          </ComposedChart>
        </ResponsiveContainer>
      )}

      {drillDate && (
        <div className="mt-4 border-t border-[#252d3d] pt-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-white">{drillDate}</span>
              {drillTxs && (
                <span className="text-xs text-[#475569]">{drillTxs.length} tx</span>
              )}
              {drillTxs && drillTxs.some(t => (t.sentCurrency && t.sentEur === null)) && (
                <span className="text-xs text-[#ef4444] bg-[#ef4444]/10 px-1.5 rounded">⚠ sent_eur NULL</span>
              )}
            </div>
            <button onClick={() => { setDrillDate(null) }}
              className="text-[#475569] hover:text-white text-xs transition-colors">✕</button>
          </div>

          {drillLoading && <SnapshotNotice error={drill.error}/>}

          {drillTxs && drillTxs.length === 0 && (
            <div className="text-xs text-[#475569] text-center py-4">Nessuna transazione in questa data</div>
          )}

          {drillTxs && drillTxs.length > 0 && (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {drillTxs.map(tx => (
                <div key={tx.id}
                  className={`border rounded-lg p-2.5 text-xs transition-colors ${
                    tx.sentCurrency && tx.sentEur === null
                      ? 'border-[#ef4444]/40 bg-[#ef4444]/5'
                      : 'border-[#1e2535] hover:border-[#252d3d]'
                  }`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        <span className="text-[#64748b] shrink-0">{tx.type}</span>
                        {tx.label && (
                          <span className="bg-[#1e2535] text-[#94a3b8] px-1.5 rounded text-[10px]">{tx.label}</span>
                        )}
                        {tx.sentCurrency && tx.sentEur === null && (
                          <span className="text-[#ef4444] text-[10px] font-medium">sent_eur=NULL ⚠</span>
                        )}
                        <span className="text-[#475569] truncate max-w-[160px]">{tx.walletName ?? tx.walletSrc ?? '?'}</span>
                        <span className="text-[#334155] text-[10px] shrink-0">{tx.date?.slice(11, 16)}</span>
                      </div>
                      <div className="text-[#94a3b8] flex items-center gap-1 flex-wrap">
                        {tx.sentAmount != null && (
                          <span className="text-[#ef4444]">
                            ↑ {fmtQty(tx.sentAmount)} {tx.sentCurrency}
                            {tx.sentEur != null ? ` (${fmt(tx.sentEur)})` : ' (EUR=?)'}
                          </span>
                        )}
                        {tx.sentAmount != null && tx.recvAmount != null && <span className="text-[#334155]">→</span>}
                        {tx.recvAmount != null && (
                          <span className="text-[#10b981]">
                            ↓ {fmtQty(tx.recvAmount)} {tx.recvCurrency}
                            {tx.recvEur != null ? ` (${fmt(tx.recvEur)})` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 flex flex-col items-end gap-1.5">
                      {tx.pnlRealized != null && tx.pnlRealized !== 0 && (
                        <span className={`font-bold text-xs ${tx.pnlRealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                          PNL {fmt(tx.pnlRealized)}
                        </span>
                      )}
                      <div className="flex gap-1">
                        <button disabled={fixingId === tx.id} onClick={() => fixLabel(tx.id, 'transfer')}
                          title="Escludi da cost basis"
                          className="px-1.5 py-0.5 bg-[#6366f1]/20 text-[#a5b4fc] rounded hover:bg-[#6366f1]/40 transition-colors disabled:opacity-40 text-[10px]">
                          ⇄ transfer
                        </button>
                        <select disabled={fixingId === tx.id}
                          value={customLabel[tx.id] ?? ''}
                          onChange={e => {
                            const val = e.target.value
                            setCustomLabel(prev => ({ ...prev, [tx.id]: val }))
                            if (val !== '') fixLabel(tx.id, val)
                          }}
                          className="px-1 py-0.5 bg-[#1e2535] text-[#64748b] rounded text-[10px] border-0 outline-none cursor-pointer hover:bg-[#252d3d] disabled:opacity-40">
                          <option value="">label…</option>
                          {LABEL_OPTS.map(l => <option key={l} value={l}>{l}</option>)}
                          <option value="">(rimuovi)</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
