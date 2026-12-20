'use client'
import { useEffect, useState } from 'react'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, CartesianGrid, Legend,
} from 'recharts'

interface PnlPoint {
  period: string
  pnl: number
  rewards: number
  cumulative: number
  cumRewards: number
  cumTotal: number
}

type Granularity = 'day' | 'month' | 'all'

function periodToDate(period: string, gran: Granularity): string {
  if (gran === 'month') {
    const [y, m] = period.split('-').map(Number)
    const lastDay = new Date(y, m, 0).getDate()
    return `${period}-${String(lastDay).padStart(2, '0')}`
  }
  if (gran === 'all') return `${period}-12-31`
  return period
}

function fmtPeriod(period: string, gran: Granularity): string {
  if (gran === 'month') return period.slice(0, 7)
  if (gran === 'all') return period
  return period.slice(5)
}

function fmtE(n: number): string {
  const sign = n < 0 ? '-' : '+'
  return `${sign}€${Math.abs(n).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

interface TooltipProps {
  active?: boolean
  payload?: { value: number; name: string; color: string }[]
  label?: string
}

function CustomTooltip({ active, payload, label }: TooltipProps) {
  if (!active || !payload?.length) return null
  const get = (name: string) => payload.find(p => p.name === name)?.value ?? 0

  const pnl = get('pnl')
  const rewards = get('rewards')
  const cumulative = get('cumulative')
  const cumRewards = get('cumRewards')
  const cumTotal = get('cumTotal')

  return (
    <div className="bg-[#1e2535] border border-[#252d3d] rounded-lg px-3 py-2.5 text-xs min-w-[200px]">
      <div className="text-[#64748b] mb-2 font-medium">{label}</div>
      <div className="space-y-1">
        <div className="flex justify-between gap-4">
          <span className="text-[#94a3b8]">Trading periodo</span>
          <span className={pnl >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}>{fmtE(pnl)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-[#94a3b8]">Rewards periodo</span>
          <span className="text-[#8b5cf6]">{fmtE(rewards)}</span>
        </div>
        <div className="border-t border-[#252d3d] mt-1.5 pt-1.5 space-y-1">
          <div className="flex justify-between gap-4">
            <span className="text-[#64748b]">Cum. trading</span>
            <span className={cumulative >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}>{fmtE(cumulative)}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#64748b]">Cum. rewards</span>
            <span className="text-[#8b5cf6]">{fmtE(cumRewards)}</span>
          </div>
          <div className="flex justify-between gap-4 font-bold">
            <span className="text-white">Totale cumulativo</span>
            <span className={cumTotal >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}>{fmtE(cumTotal)}</span>
          </div>
        </div>
      </div>
      <div className="mt-2 text-[#475569] text-[10px]">Clicca per portafoglio a questa data</div>
    </div>
  )
}

export default function PnlChart({
  year,
  onDateSelect,
  initialData,
}: {
  year: string
  onDateSelect: (date: string) => void
  initialData?: PnlPoint[]
}) {
  const [granularity, setGranularity] = useState<Granularity>('month')
  const resource=useSnapshot<PnlPoint[]>(granularity==='month'&&initialData?null:`/api/pnl-history?year=${year}&granularity=${granularity}`)
  const data=granularity==='month'&&initialData?initialData:resource.data??[]
  const loading=!(granularity==='month'&&initialData)&&!resource.data

  const finalTotal = data.length ? data[data.length - 1].cumTotal : 0
  const tradingColor = finalTotal >= 0 ? '#10b981' : '#ef4444'

  const handleClick = (e: { activeLabel?: string } | null) => {
    if (!e?.activeLabel) return
    // find period by label
    const point = data.find(d => fmtPeriod(d.period, granularity) === e.activeLabel)
    if (!point) return
    onDateSelect(periodToDate(point.period, granularity))
  }

  const chartData = data.map(d => ({ ...d, label: fmtPeriod(d.period, granularity) }))

  return (
    <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
      <div className="flex items-center justify-between mb-4">
        <div className="text-sm font-medium text-white">PnL Realizzato + Rewards {year}</div>
        <div className="flex gap-1">
          {(['day', 'month', 'all'] as Granularity[]).map(g => (
            <button
              key={g}
              onClick={() => setGranularity(g)}
              className={`text-xs px-2 py-1 rounded transition-colors ${
                granularity === g
                  ? 'bg-[#3b82f6] text-white'
                  : 'bg-[#1e2535] text-[#64748b] hover:text-white'
              }`}
            >
              {g === 'day' ? 'Giorno' : g === 'month' ? 'Mese' : 'Anno'}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <SnapshotNotice error={resource.error}/>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart
              data={chartData}
              onClick={handleClick}
              style={{ cursor: 'pointer' }}
            >
              <defs>
                <linearGradient id="gradCum" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={tradingColor} stopOpacity={0.25} />
                  <stop offset="95%" stopColor={tradingColor} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="gradRewards" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="gradTotal" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.15} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e2535" />
              <XAxis dataKey="label" tick={{ fill: '#64748b', fontSize: 11 }} />
              <YAxis tick={{ fill: '#64748b', fontSize: 11 }} tickFormatter={v => `€${v.toFixed(0)}`} width={72} />
              <Tooltip content={<CustomTooltip />} />
              <ReferenceLine y={0} stroke="#475569" strokeDasharray="4 4" />
              {/* Hidden series for tooltip data */}
              <Area type="monotone" dataKey="pnl" name="pnl" stroke="none" fill="none" legendType="none" />
              <Area type="monotone" dataKey="rewards" name="rewards" stroke="none" fill="none" legendType="none" />
              <Area type="monotone" dataKey="cumRewards" name="cumRewards" stroke="none" fill="none" legendType="none" />
              {/* Visible series */}
              <Area
                type="monotone"
                dataKey="cumTotal"
                name="cumTotal"
                stroke="#3b82f6"
                fill="url(#gradTotal)"
                strokeWidth={1.5}
                strokeDasharray="4 2"
                dot={false}
                activeDot={{ r: 4, fill: '#3b82f6' }}
              />
              <Area
                type="monotone"
                dataKey="cumRewards"
                name="cumRewardsVis"
                stroke="#8b5cf6"
                fill="url(#gradRewards)"
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
              />
              <Area
                type="monotone"
                dataKey="cumulative"
                name="cumulative"
                stroke={tradingColor}
                fill="url(#gradCum)"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 5, fill: tradingColor, stroke: '#0f1117', strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
          {/* Legend */}
          <div className="flex items-center gap-4 mt-2 text-[10px] text-[#64748b] justify-center">
            <span className="flex items-center gap-1"><span className="w-3 h-0.5 inline-block bg-[#10b981]" />Cum. trading</span>
            <span className="flex items-center gap-1"><span className="w-3 h-0.5 inline-block bg-[#8b5cf6]" />Cum. rewards</span>
            <span className="flex items-center gap-1"><span className="w-4 border-t border-[#3b82f6] border-dashed inline-block" />Totale</span>
            <span className="text-[#334155]">· Clicca per portafoglio alla data</span>
          </div>
        </>
      )}
    </div>
  )
}
