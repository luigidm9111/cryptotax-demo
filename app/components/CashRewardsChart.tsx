'use client'

import { useEffect, useState } from 'react'
import { loadChartSnapshot, matchesChartSnapshot } from '@/lib/chart-snapshot.mjs'
import {
    ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip,
    CartesianGrid, Legend,
} from 'recharts'

interface MonthlyPoint {
    month: number
    totalEur: number
    txCount: number
}

interface WalletLine {
    seriesKey: string
    walletId: number
    name: string
    monthly: { month: number; eur: number }[]
    total: number
}

interface ApiResponse {
    chartData: Record<string, number | string>[]
    yearTotalEur: number
    year: string
    currentMonth: number
    monthly: MonthlyPoint[]
    perWallet: WalletLine[]
    total: number
    txCount: number
    verifiedSources?: { name: string; total: number; note: string }[]
    photo?: { updating?: boolean }
}

interface Props {
    kind: 'cashback' | 'rewards' | 'pnl'
    year: string
    walletId?: number
    height?: number
    showHeader?: boolean
    initialData?: ApiResponse
}

const MONTHS = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic']

// Color palette for per-wallet lines
const WALLET_COLORS = [
    '#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6',
    '#06b6d4', '#f97316', '#ec4899', '#14b8a6', '#6366f1',
    '#84cc16', '#e879f9', '#22d3ee', '#fb923c', '#a78bfa',
]

function fmtEur(n: number): string {
    return '€' + n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export default function CashRewardsChart({ kind, year, walletId, height = 200, showHeader = true, initialData }: Props) {
    const hasSnapshot = matchesChartSnapshot(initialData, year, walletId)
    const [data, setData] = useState<ApiResponse | null>(() => hasSnapshot ? initialData! : null)
    const [loading, setLoading] = useState(!hasSnapshot)
    const [unavailable, setUnavailable] = useState(false)
    // Range is a view over the precomputed monthly cumulative series: no extra request.
    const [range, setRange] = useState<'year' | '6m' | '3m'>('year')

    useEffect(() => {
        let active = true
        let timer: ReturnType<typeof setTimeout>
        if (matchesChartSnapshot(initialData, year, walletId)) {
            setData(initialData!)
            setLoading(false)
            setUnavailable(false)
            return () => { active = false; clearTimeout(timer) }
        }
        setLoading(true)
        setData(null)
        const load = async () => {
            try {
                const d = await loadChartSnapshot({ kind, year, walletId, initialData })
                if (active) { setData(d); setUnavailable(false) }
                if (active && d.photo?.updating) timer = setTimeout(load, 10000)
            } catch {
                if (active) { setUnavailable(true); timer = setTimeout(load, 10000) }
            } finally { if (active) setLoading(false) }
        }
        void load()
        return () => { active = false; clearTimeout(timer) }
    }, [kind, year, walletId, initialData])

    // Final value shown in the header (cumulative total = year-to-date).
    const icon = kind === 'cashback' ? '💳' : kind === 'rewards' ? '🎁' : '📈'
    const mainColor = kind === 'cashback' ? '#10b981' : kind === 'rewards' ? '#8b5cf6' : '#3b82f6'
    const label = kind === 'cashback' ? 'Cashback' : kind === 'rewards' ? 'Rewards' : 'PnL Realizzato'

    // Build chart data: months up to currentMonth, with aggregate + per-wallet.
    // Values are CUMULATIVE running totals (year-to-date) so the line always
    // trends upward and ends at the year total. This is the only interpretation
    // that matches the dashboard's "0 → total cashback" Y-axis.
    const fullData = data?.chartData ?? []
    const windowSize = kind === 'pnl' || range === 'year' ? 0 : range === '6m' ? 6 : 3
    const windowStart = windowSize && fullData.length > windowSize ? fullData.length - windowSize : 0
    // Series are cumulative from January: rebase on the month before the window.
    const chartData = windowStart === 0 ? fullData : fullData.slice(windowStart).map(point => {
        const base = fullData[windowStart - 1]
        const rebased: Record<string, number | string> = { mese: point.mese }
        for (const key of Object.keys(point)) if (key !== 'mese') rebased[key] = Math.round((Number(point[key]) - Number(base[key] ?? 0)) * 100) / 100
        return rebased
    })

    // Wallets to show as lines (only those with total > 0)
    const walletLines = data?.perWallet ?? []

    // Final value shown in the header (cumulative total = year-to-date).
    const yearTotalEur = windowStart === 0 ? (data?.yearTotalEur ?? 0) : Number(chartData.at(-1)?.Totale ?? 0)

    const CustomTooltip = ({ active, payload, label }: any) => {
        if (!active || !payload?.length) return null
        return (
            <div className="bg-[#1e2535] border border-[#252d3d] rounded-lg p-2 text-xs max-w-[200px]">
                <div className="text-[#64748b] mb-1">{label}</div>
                {payload
                    .filter((p: any) => kind === 'pnl' ? p.value !== 0 : p.value > 0)
                    .sort((a: any, b: any) => b.value - a.value)
                    .map((p: any, i: number) => (
                        <div key={i} className="flex justify-between gap-2">
                            <span className="text-[#94a3b8] truncate">{walletLines.find(w => w.seriesKey === p.dataKey)?.name ?? p.dataKey}</span>
                            <span className="text-white font-medium whitespace-nowrap">{fmtEur(p.value)}</span>
                        </div>
                    ))
                }
            </div>
        )
    }

    if (!data) {
        return (
            <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
                {showHeader && (
                    <div className="text-sm font-medium text-white mb-3">{icon} {label}</div>
                )}
                <p className="text-xs text-[#94a3b8]" role="status">{unavailable ? 'Fotografia richiesta in background.' : 'Lettura fotografia salvata.'}</p>
            </div>
        )
    }

    return (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
            {showHeader && (
                <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-white">{icon} {label}</span>
                        {walletId === undefined && (
                            <span className="text-[10px] text-[#475569]">(tutti i wallet)</span>
                        )}
                    </div>
                    <div className="text-sm font-bold" style={{ color: kind === 'pnl' && yearTotalEur < 0 ? '#ef4444' : mainColor }}>
                        {fmtEur(yearTotalEur)}
                    </div>
                </div>
            )}
            {kind !== 'pnl' && (
                <div className="flex gap-1 mb-2" role="group" aria-label="Intervallo grafico">
                    {([['year', `Anno ${data.year}`], ['6m', '6 mesi'], ['3m', '3 mesi']] as const).map(([value, text]) => (
                        <button key={value} type="button" onClick={() => setRange(value)} aria-pressed={range === value}
                            className={`px-2 py-1 rounded-md text-[11px] border ${range === value ? 'bg-[#252d3d] border-[#3b82f6] text-white' : 'border-[#252d3d] text-[#94a3b8]'}`}>
                            {text}
                        </button>
                    ))}
                </div>
            )}
            <ResponsiveContainer width="100%" height={height}>
                <LineChart data={chartData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e2535" />
                    <XAxis
                        dataKey="mese"
                        tick={{ fill: '#475569', fontSize: 10 }}
                        axisLine={false}
                        tickLine={false}
                    />
                    <YAxis
                        tick={{ fill: '#475569', fontSize: 10 }}
                        axisLine={false}
                        tickLine={false}
                        domain={kind === 'pnl' ? ['auto', 'auto'] : [0, 'auto']}
                        tickFormatter={(v: number) => v >= 1000 ? `${(v/1000).toFixed(0)}k` : v.toFixed(0)}
                    />
                    <Tooltip content={<CustomTooltip />} />
                    {/* Aggregate line (thick) */}
                    <Line
                        type="monotone"
                        dataKey="Totale"
                        stroke={mainColor}
                        strokeWidth={2.5}
                        dot={false}
                        activeDot={{ r: 4, stroke: mainColor, strokeWidth: 2, fill: '#fff' }}
                    />
                    {/* Per-wallet lines (thinner, different colors) */}
                    {walletLines.map((w, i) => (
                        <Line
                            key={w.walletId}
                            type="monotone"
                            dataKey={w.seriesKey}
                            stroke={WALLET_COLORS[i % WALLET_COLORS.length]}
                            strokeWidth={1.2}
                            strokeDasharray="4 2"
                            dot={false}
                            activeDot={{ r: 3 }}
                        />
                    ))}
                </LineChart>
            </ResponsiveContainer>
            {/* Legend */}
            {walletLines.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 px-1">
                    <div className="flex items-center gap-1.5 text-[10px]">
                        <span className="w-3 h-0.5 rounded" style={{ backgroundColor: mainColor }} />
                        <span className="text-[#94a3b8]">Totale</span>
                    </div>
                    {walletLines.map((w, i) => (
                        <div key={w.walletId} className="flex items-center gap-1.5 text-[10px]">
                            <span className="w-3 h-0.5 rounded" style={{ backgroundColor: WALLET_COLORS[i % WALLET_COLORS.length] }} />
                            <span className="text-[#94a3b8] truncate max-w-[100px]" title={w.name}>{w.name}</span>
                            <span className="text-[#475569]">{fmtEur(windowStart === 0 ? w.total : Number(chartData.at(-1)?.[w.seriesKey] ?? 0))}</span>
                        </div>
                    ))}
                </div>
            )}

        </div>
    )
}
