'use client'
import { useEffect, useState } from 'react'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'
import {
  ComposedChart, Bar, Line, XAxis, YAxis, Tooltip,
  ResponsiveContainer, ReferenceLine, Cell,
} from 'recharts'

interface PnlPoint {
  period: string
  pnl: number
  rewards: number
  cumulative: number
  cumRewards: number
  cumTotal: number
}

interface DrillTx {
  id: number
  date: string
  type: string
  label: string | null
  description: string | null
  sentCurrency: string | null
  sentAmount: number | null
  sentEur: number | null
  recvCurrency: string | null
  recvAmount: number | null
  recvEur: number | null
  pnlRealized: number | null
  netValue: number | null
  walletSrc: string | null
  walletDst: string | null
  walletName: string | null
}

interface DrillData {
  date: string
  transactions: DrillTx[]
  totalPnl: number
}

function fmt(n: number) {
  return `€${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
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

const LABEL_OPTS = ['fix_balance', 'assimilation', 'dismissed', 'cashback', 'reward', 'staking', 'loan_fee']

export default function PnlHistoryPanel() {
  const [year, setYear] = useState('2025')
  const resource=useSnapshot<PnlPoint[]>(`/api/pnl-history?year=${year}&granularity=day`)
  const data=resource.data??[]
  const loading=!resource.data
  const [drillDate, setDrillDate] = useState<string | null>(null)
  const drill=useSnapshot<DrillData>(drillDate?`/api/pnl-history?date=${drillDate}`:null)
  const drillData=drill.data
  const drillLoading=!!drillDate&&!drillData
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

  return (
    <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-4">
        <span className="text-[#6366f1] text-lg">📈</span>
        <div className="text-sm font-medium text-white">Andamento PNL giornaliero</div>
        <div className="text-xs text-[#334155] ml-1">clicca una barra per le transazioni</div>
        <div className="ml-auto flex gap-1">
          {['2024', '2025', '2026', 'all'].map(y => (
            <button
              key={y}
              onClick={() => setYear(y)}
              className={`text-xs px-2 py-0.5 rounded transition-colors ${
                year === y ? 'bg-[#6366f1] text-white' : 'text-[#475569] hover:text-[#94a3b8]'
              }`}
            >
              {y}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <SnapshotNotice error={resource.error}/>
      ) : data.length === 0 ? (
        <div className="h-48 flex items-center justify-center text-[#475569] text-sm">Nessun dato</div>
      ) : (
        <ResponsiveContainer width="100%" height={200}>
          <ComposedChart
            data={data}
            margin={{ top: 4, right: 8, bottom: 4, left: 8 }}
            onClick={(e) => {
              if (e?.activePayload?.[0]) {
                handleBarClick(e.activePayload[0].payload as Record<string, unknown>)
              }
            }}
            style={{ cursor: 'pointer' }}
          >
            <XAxis
              dataKey="period"
              tick={{ fontSize: 9, fill: '#475569' }}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fontSize: 9, fill: '#475569' }}
              tickLine={false}
              axisLine={false}
              tickFormatter={tickFmt}
              width={36}
            />
            <Tooltip
              contentStyle={{
                background: '#0f1117',
                border: '1px solid #252d3d',
                borderRadius: 8,
                fontSize: 11,
                padding: '6px 10px',
              }}
              labelStyle={{ color: '#94a3b8', marginBottom: 4 }}
              formatter={(value: number, name: string) => [fmt(value), name]}
            />
            <ReferenceLine y={0} stroke="#252d3d" strokeWidth={1} />
            <Bar dataKey="pnl" name="PNL Trading" radius={[2, 2, 0, 0]} maxBarSize={20}>
              {data.map((entry, i) => (
                <Cell
                  key={i}
                  fill={entry.pnl >= 0 ? '#10b981' : '#ef4444'}
                  opacity={drillDate === entry.period ? 1 : 0.65}
                />
              ))}
            </Bar>
            <Bar dataKey="rewards" name="Rewards" radius={[2, 2, 0, 0]} maxBarSize={8} fill="#f59e0b" opacity={0.5} />
            <Line
              dataKey="cumTotal"
              name="Cum. totale"
              type="monotone"
              dot={false}
              stroke="#6366f1"
              strokeWidth={1.5}
            />
          </ComposedChart>
        </ResponsiveContainer>
      )}

      {/* Drill-down */}
      {drillDate && (
        <div className="mt-4 border-t border-[#252d3d] pt-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-white">{drillDate}</span>
              {drillData && (
                <span className={`text-sm font-bold ${drillData.totalPnl >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                  {fmt(drillData.totalPnl)} PNL
                </span>
              )}
              {drillData && (
                <span className="text-xs text-[#475569]">{drillData.transactions.length} tx</span>
              )}
            </div>
            <button
              onClick={() => { setDrillDate(null) }}
              className="text-[#475569] hover:text-white text-xs transition-colors"
            >
              ✕
            </button>
          </div>

          {drillLoading && (
            <SnapshotNotice error={drill.error}/>
          )}

          {drillData && drillData.transactions.length === 0 && (
            <div className="text-xs text-[#475569] text-center py-4">
              Nessuna transazione con PNL in questa data
            </div>
          )}

          {drillData && drillData.transactions.length > 0 && (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {drillData.transactions.map(tx => (
                <div
                  key={tx.id}
                  className="border border-[#1e2535] hover:border-[#252d3d] rounded-lg p-2.5 text-xs transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        <span className="text-[#64748b] shrink-0">{tx.type}</span>
                        {tx.label && (
                          <span className="bg-[#1e2535] text-[#94a3b8] px-1.5 rounded text-[10px]">{tx.label}</span>
                        )}
                        <span className="text-[#475569] truncate max-w-[160px]">
                          {tx.walletName ?? tx.walletSrc ?? '?'}
                        </span>
                        <span className="text-[#334155] text-[10px] shrink-0">{tx.date?.slice(11, 16)}</span>
                      </div>
                      <div className="text-[#94a3b8] flex items-center gap-1 flex-wrap">
                        {tx.sentAmount != null && (
                          <span className="text-[#ef4444]">↑ {fmtQty(tx.sentAmount)} {tx.sentCurrency}</span>
                        )}
                        {tx.sentAmount != null && tx.recvAmount != null && (
                          <span className="text-[#334155]">→</span>
                        )}
                        {tx.recvAmount != null && (
                          <span className="text-[#10b981]">↓ {fmtQty(tx.recvAmount)} {tx.recvCurrency}</span>
                        )}
                        {tx.description && (
                          <span className="text-[#334155] truncate">{tx.description.slice(0, 50)}</span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 flex flex-col items-end gap-1.5">
                      {tx.pnlRealized != null && tx.pnlRealized !== 0 && (
                        <span className={`font-bold ${tx.pnlRealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                          {fmt(tx.pnlRealized)}
                        </span>
                      )}
                      <div className="flex gap-1">
                        <button
                          disabled={fixingId === tx.id}
                          onClick={() => fixLabel(tx.id, 'transfer')}
                          title="Segna come transfer (escludi da PNL)"
                          className="px-1.5 py-0.5 bg-[#6366f1]/20 text-[#a5b4fc] rounded hover:bg-[#6366f1]/40 transition-colors disabled:opacity-40 text-[10px]"
                        >
                          ⇄ transfer
                        </button>
                        <button
                          disabled={fixingId === tx.id}
                          onClick={() => fixLabel(tx.id, 'cost')}
                          title="Segna come cost (spesa non tassabile)"
                          className="px-1.5 py-0.5 bg-[#1e2535] text-[#64748b] rounded hover:bg-[#252d3d] transition-colors disabled:opacity-40 text-[10px]"
                        >
                          cost
                        </button>
                        <select
                          disabled={fixingId === tx.id}
                          value={customLabel[tx.id] ?? ''}
                          onChange={e => {
                            const val = e.target.value
                            setCustomLabel(prev => ({ ...prev, [tx.id]: val }))
                            if (val !== '') fixLabel(tx.id, val)
                          }}
                          className="px-1 py-0.5 bg-[#1e2535] text-[#64748b] rounded text-[10px] border-0 outline-none cursor-pointer hover:bg-[#252d3d] disabled:opacity-40"
                        >
                          <option value="">altro…</option>
                          {LABEL_OPTS.map(l => (
                            <option key={l} value={l}>{l}</option>
                          ))}
                          <option value="">(rimuovi label)</option>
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
