'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useNetting } from '@/lib/useNetting'
import { getTaxPolicy } from '@/lib/tax-policy'
import { nextWalletSelection, prepareWalletHoldings } from '@/lib/wallet-drilldown.mjs'
import { portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { shouldShowImportFallback } from '@/lib/wallet-balance-policy.mjs'
import { isNoUnrealizedCurrency } from '@/lib/dashboard-unrealized.mjs'
import SnapshotNotice from '@/app/components/SnapshotNotice'

import {
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  BarChart, Bar, PieChart, Pie, Cell, Legend,
} from 'recharts'

const PnlChart = dynamic(() => import('./PnlChart'), { ssr: false })
const PwaInstallPrompt = dynamic(() => import('@/components/PwaInstallPrompt'), { ssr: false })
const CashRewardsChart = dynamic(() => import('@/app/components/CashRewardsChart'), { ssr: false })

interface DashboardChartResponse {
  year: string
  walletId?: number
  chartData: Record<string, number | string>[]
  yearTotalEur: number
  currentMonth: number
  monthly: { month: number; totalEur: number; txCount: number }[]
  perWallet: { seriesKey: string; walletId: number; name: string; monthly: { month: number; eur: number }[]; total: number }[]
  total: number
  txCount: number
}
interface WalletPortfolio {
  date: string
  holdings: PortfolioHolding[]
  totalEur: number
}
interface CurrencyBreakdown {
  currency: string
  date: string
  breakdown: { walletId: number; walletName: string; qty: number }[]
}
interface DashboardData {
  anomalies?: { negativeBalances?: ProblemTransaction[] }
  pnlHistory?: { period: string; pnl: number; rewards: number; cumulative: number; cumRewards: number; cumTotal: number }[]
  portfolio?: { date: string; holdings: PortfolioHolding[]; totalEur: number; unavailableWallets?: string[]; valuationIncompleteWallets?: string[] }
  wallets?: { id: number; memberIds?: number[]; name: string; valueEur: number }[]
  prices?: Record<string, PriceInfo>
  photo?: { fetchedAt: string; priceAsOf: string | null; stale: boolean; updating: boolean; provenance?: string; sync?:{partial:boolean} } | null
  persistedRewards: { total: number; sources: { name: string; kind: string; amount: number; fetchedAt: string | null; stale: boolean }[]; unknownAccrual?: { walletId: number; reason: string }[] }
  summary: {
    pnlRealized: number | null
    cashback: number | null
    reward: number | null
    lendingInterest: number | null
    cost: number | null
    lost: number | null
    loanFee: number | null
    netTaxable: number | null
    taxDue: number | null
    observed: {
      pnlRealized: number
      netTaxable: number
      cashback: number
      reward: number
      lendingInterest: number
    }
    metrics: {
      pnlRealized: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
      cashback: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
      reward: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
      lendingInterest: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
      cost: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
      lost: { value: number | null; observed: number; count: number; presentCount: number; missingCount: number }
    }
    integrity?: { status: 'complete' | 'partial' | 'unavailable'; missingFields: string[]; warnings: string[] }
  }
  assetBreakdown: { currency: string; pnl: number | null; observedPnl: number; count: number }[]
  typeStats: { type: string; count: number; totalPnl: number | null; totalNet: number | null }[]
  labelStats: { label: string | null; count: number; totalNet: number | null }[]
  totalTransactions: number
  year: string
  charts?: { cashback?: DashboardChartResponse; rewards?: DashboardChartResponse; pnl?: DashboardChartResponse }
  walletPortfolios?: Record<string, WalletPortfolio>
  portfolioByCurrency?: Record<string, CurrencyBreakdown>
  unrealized?: { date: string; total: number | null; rows: { currency: string; unrealized: number }[] | null; status?: 'complete' | 'incomplete' | 'unavailable'; missingCurrencies?: string[] }
  priceIncomplete?: boolean
}

function StatCard({ label, value, sub, color, onClick }: { label: string; value: string; sub?: string; color?: string; onClick?: () => void }) {
  return (
    <div
      className={`bg-[#161b27] border border-[#252d3d] rounded-xl p-4 ${onClick ? 'cursor-pointer hover:border-[#3b82f6] transition-colors' : ''}`}
      onClick={onClick}
    >
      <div className="text-[#64748b] text-xs uppercase tracking-wide mb-1">{label}</div>
      <div className={`text-2xl font-bold ${color ?? 'text-white'}`}>{value}</div>
      {sub && <div className="text-[#475569] text-xs mt-1">{sub}</div>}
    </div>
  )
}

function fmt(n: number | null | undefined, prefix = '€'): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const sign = n < 0 ? '-' : ''
  return `${sign}${prefix}${Math.abs(n).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function addNullable(a: number | null, b: number | null): number | null {
  return a == null || b == null ? null : a + b
}

function negateNullable(value: number | null): number | null {
  return value == null ? null : -value
}

interface PortfolioHolding {
  currency: string; qty: number; lastPrice: number; valueEur: number; costBasisEur: number; isSpam: boolean
  principalEur?: number; earnedEur?: number
}

type SortCol = 'currency' | 'qty' | 'price' | 'value' | 'unrealized' | 'unrealizedPct'
type SortDir = 'asc' | 'desc'

interface PriceInfo { price: number; source: 'stable' | 'coingecko' | 'binance' | 'override' | 'unknown' | 'snapshot' }

interface ProblemTransaction {
  walletId: number
  walletName: string
  currency: string
  date: string
  amount: number
  description: string | null
  runningBalance: number
}

interface TaxSummary {
  computed: { cg: { net: number | null }; income: number | null }
  priorCarryForward: { available: number | null; sources: { year: number; amount: number }[]; incomplete: boolean }
  scenari: {
    conservativo: { tradingNet: number | null; taxableTrading: number | null; prevLossUsed: number | null; incomeTotale: number | null; impostaTrading: number | null; impostaIncome: number | null; impostaTotale: number | null }
    netting: { nettoLordo: number | null; nettoTotale: number | null; prevLossUsed: number | null; impostaQuadroT: number | null; impostaTotale: number | null }
  }
  taxRate: number
  taxDue: number | null
  policy: { capitalGainsRate: number | null; ordinaryCapitalGainsRate: number; capitalGainsStatus: 'configured' | 'estimate' | 'unsupported' }
  integrity: { status: 'complete' | 'partial' | 'unavailable'; missingFields: string[]; warnings: string[] }
  exportGate: { status: 'ready' | 'blocked'; allowed: boolean; reasons: string[] }
}

function fmtQty(n: number): string {
  if (n >= 1000) return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
  if (n >= 1) return n.toLocaleString('it-IT', { maximumFractionDigits: 4 })
  return n.toLocaleString('it-IT', { maximumFractionDigits: 8 })
}

async function fetchJsonWithRetry(url: string, attempts = 6): Promise<any> {
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (error) {
      lastError = error
      if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, attempt * 1000))
    }
  }
  throw lastError
}

export default function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const dashboardRequestId = useRef(0)
  const [dashboardUnavailable, setDashboardUnavailable] = useState(false)
  const [selectedDate, setSelectedDate] = useState(() => portfolioTodayRome())
  const year = selectedDate.slice(0, 4)
  const [portfolio, setPortfolio] = useState<{ date?: string; holdings: PortfolioHolding[]; totalEur: number } | null>(null)
  const [loadingPortfolio, setLoadingPortfolio] = useState(false)
  const [portfolioUnavailable, setPortfolioUnavailable] = useState(false)
  const [taxData, setTaxData] = useState<TaxSummary | null>(null)
  const [prices, setPrices] = useState<Record<string, PriceInfo>>({})
  const [editingPrice, setEditingPrice] = useState<{ symbol: string; value: string } | null>(null)
  const [sortCol, setSortCol] = useState<SortCol>('value')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [showSpam, setShowSpam] = useState(false)
  const [expandedCurrency, setExpandedCurrency] = useState<string | null>(null)
  const [wallets, setWallets] = useState<{ id: number; name: string; valueEur: number }[]>([])

  const [importFallbackWallets, setImportFallbackWallets] = useState<string[]>([])
  const [unavailableWallets, setUnavailableWallets] = useState<string[]>([])
  const [valuationIncompleteWallets, setValuationIncompleteWallets] = useState<string[]>([])
  const [problemTransactions, setProblemTransactions] = useState<ProblemTransaction[]>([])

  const loadedFor = useRef<string | null>(null)

  const { netting } = useNetting()
  const today = portfolioTodayRome()
  const [selectedWalletId, setSelectedWalletId] = useState<number | null>(null)
  const [chartOpen, setChartOpen] = useState<'cashback' | 'rewards' | 'pnl' | 'unrealized' | null>(null)
  const [walletPortfolio, setWalletPortfolio] = useState<PortfolioHolding[] | null>(null)
  const [walletPortfolioLoading, setWalletPortfolioLoading] = useState(false)
  const [walletPortfolioError, setWalletPortfolioError] = useState(false)

  // Secondary SQLite reads wait for portfolio so initial Dashboard render stays responsive.
  useEffect(() => {
    if (!portfolio) return
    if (data?.wallets) { setWallets(data.wallets); return }
    fetchJsonWithRetry('/api/wallets').then((ws: { id: number; name: string; chain?: string; valueEur: number; balanceSource?: string; balanceUnavailable?: boolean; balanceIssue?: string | null; valuationIncomplete?: boolean; verifiedLiquidRewardsYtdEur?: number; verifiedEarnKind?: string | null; verifiedEarnYear?: number | null; earnEur?: number }[]) => {
      setImportFallbackWallets(ws.filter(shouldShowImportFallback).map(w => w.name))
      setUnavailableWallets(ws.filter(w => w.balanceUnavailable).map(w => w.name))
      setValuationIncompleteWallets(ws.filter(w => w.valuationIncomplete).map(w => w.name))

      setWallets(ws.filter(w => (w.valueEur ?? 0) > 0.01))
    }).catch(() => {})
  }, [portfolio, data])


  useEffect(() => {
    if (!portfolio) return
    if (data?.anomalies) { setProblemTransactions(data.anomalies.negativeBalances ?? []); return }
    fetch('/api/anomalies')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`Anomalies HTTP ${r.status}`)))
      .then(d => setProblemTransactions(d.negativeBalances ?? []))
      .catch(() => setProblemTransactions([]))
  }, [portfolio, data])


  const loadPortfolio = useCallback(async () => {
    if (data?.portfolio) return
    setLoadingPortfolio(true)
    setPortfolioUnavailable(false)
    try {
      const d = await fetchJsonWithRetry(`/api/portfolio?date=${selectedDate}&includeSpam=0`)
      setPortfolio(d)
      setPrices({})
    } catch {
      setPortfolio(null)
      setPrices({})
      setPortfolioUnavailable(true)
    } finally {
      setLoadingPortfolio(false)
    }
  }, [selectedDate, today, data])

  useEffect(() => { if (data) void loadPortfolio() }, [data, loadPortfolio])

  const loadDashboard = useCallback(async () => {
    const requestId = ++dashboardRequestId.current
    setData(null)
    setPortfolio(null)
    setPrices({})
    setLoading(true)
    setDashboardUnavailable(false)
    try {
      const dashboard = await fetchJsonWithRetry(`/api/dashboard?year=${year}&date=${selectedDate}`, 2)
      if (requestId === dashboardRequestId.current) {
        setData(dashboard)
        setPortfolio(dashboard.portfolio ?? null)
        setPrices(dashboard.prices ?? {})
        setUnavailableWallets(dashboard.portfolio?.unavailableWallets ?? [])
        setValuationIncompleteWallets(dashboard.portfolio?.valuationIncompleteWallets ?? [])
      }
    } catch {
      if (requestId === dashboardRequestId.current) setDashboardUnavailable(true)
    } finally {
      if (requestId === dashboardRequestId.current) setLoading(false)
    }
  }, [year, selectedDate])

  useEffect(() => {
    const key = `${year}|${selectedDate}`
    if (loadedFor.current !== key) {
      loadedFor.current = key
      void loadDashboard()
    }
  }, [loadDashboard, year, selectedDate])


  const saveOverride = async (symbol: string, priceEur: number) => {
    await fetch('/api/prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, priceEur }),
    })
    setEditingPrice(null)
    await loadDashboard() // writes invalidate the whole response photo, never patch one KPI
  }

  const handleWalletClick = (walletId: number) => {
    setSelectedWalletId(nextWalletSelection(selectedWalletId, walletId))
  }

  useEffect(() => {
    if (selectedWalletId === null) {
      setWalletPortfolio(null)
      setWalletPortfolioError(false)
      setWalletPortfolioLoading(false)
      return
    }

    const sourceDate = data?.portfolio?.date
    const snapshot = sourceDate ? data.walletPortfolios?.[String(selectedWalletId)] : undefined
    if (!snapshot) {
      setWalletPortfolio(null)
      setWalletPortfolioLoading(!sourceDate && !dashboardUnavailable)
      setWalletPortfolioError(Boolean(sourceDate) || dashboardUnavailable)
      return
    }

    setWalletPortfolio(prepareWalletHoldings(snapshot.holdings ?? []))
    setWalletPortfolioLoading(false)
    setWalletPortfolioError(false)
  }, [selectedWalletId, selectedDate, data, dashboardUnavailable])

  const walletSnapshotDate = selectedWalletId === null
    ? data?.portfolio?.date
    : data?.walletPortfolios?.[String(selectedWalletId)]?.date ?? data?.portfolio?.date

  const WalletAssetsDropdown = () => (
    <div className="mx-2 mb-2 rounded-lg border border-[#252d3d] bg-[#111722] p-3" aria-live="polite">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[#94a3b8] text-xs">Asset del wallet al {walletSnapshotDate ?? selectedDate}</span>
        <button
          type="button"
          onClick={() => setSelectedWalletId(null)}
          aria-label="Chiudi asset wallet"
          className="min-h-8 min-w-8 rounded text-[#94a3b8] hover:bg-[#1e2535] hover:text-white transition-colors"
        >✕</button>
      </div>
      {walletPortfolioLoading && <div className="py-2 text-xs text-[#64748b]">Caricamento asset...</div>}
      {walletPortfolioError && <div className="py-2 text-xs text-[#ef4444]">Dettaglio non disponibile nella fotografia corrente.</div>}
      {!walletPortfolioLoading && !walletPortfolioError && walletPortfolio?.length === 0 && (
        <div className="py-2 text-xs text-[#64748b]">Nessun asset rilevato</div>
      )}
      {walletPortfolio && walletPortfolio.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {walletPortfolio.map(h => (
            <div key={h.currency} className="rounded-md border border-[#252d3d] bg-[#161b27] px-3 py-2">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate text-sm font-semibold text-white">{h.currency}</span>
                <span className={`shrink-0 font-mono text-sm ${h.valueEur > 0 ? 'text-[#10b981]' : h.valueEur < 0 ? 'text-[#ef4444]' : 'text-[#64748b]'}`}>
                  {h.valueEur !== 0 ? `€${h.valueEur.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3 text-xs">
                <span className="truncate text-[#94a3b8]">{fmtQty(h.qty)} {h.currency}</span>
                <span className="shrink-0 text-[#64748b]">{h.lastPrice > 0 ? `€${h.lastPrice.toLocaleString('it-IT', { maximumFractionDigits: 6 })}` : '—'}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  const deleteOverride = async (symbol: string) => {
    await fetch(`/api/prices?symbol=${symbol}`, { method: 'DELETE' })
    await loadDashboard()
  }

  if (loading && !data) return (
    <div className="space-y-4 max-w-7xl">
      <div className="rounded-xl border border-[#252d3d] p-4 text-[#94a3b8]" role="status" aria-live="polite">
        <h1 className="text-white">Dashboard</h1>
        <p className="text-sm">Caricamento dati…</p>
      </div>
    </div>
  )

  if (dashboardUnavailable && !data) return (
    <div className="space-y-4 max-w-7xl">
      <div className="rounded-xl border border-[#252d3d] p-4 text-[#94a3b8]" role="status">
        <h1 className="text-white">Dashboard</h1>
        <p className="text-sm" aria-live="polite">Elaborazione iniziale in corso. I dati appariranno automaticamente.</p>
      </div>
    </div>
  )

  if (!data || data.totalTransactions === 0) return (
    <div className="space-y-4 max-w-7xl">
      <div className="flex flex-col items-center justify-center h-64 gap-4 text-[#64748b]">
        <div className="text-4xl">📊</div>
        <div>Nessuna transazione trovata.</div>
        <a href="/import" className="text-[#3b82f6] hover:underline text-sm">Importa CSV o seed Excel →</a>
      </div>
    </div>
  )

  const { summary, assetBreakdown, typeStats } = data

  // Valori fiscali coerenti con impostazione netting globale
  const fiscalNet = taxData
    ? (netting ? taxData.scenari.netting.nettoTotale : taxData.scenari.conservativo.taxableTrading)
    : summary.netTaxable
  const fiscalTax = taxData
    ? (netting ? taxData.scenari.netting.impostaQuadroT : addNullable(taxData.scenari.conservativo.impostaTrading, taxData.scenari.conservativo.impostaIncome))
    : summary.taxDue
  const fiscalYearNum = Number(year)
  const defaultPolicyRate = Number.isInteger(fiscalYearNum) ? getTaxPolicy(fiscalYearNum, 'ordinary_crypto').ordinaryCapitalGainsRate : 0.33
  const taxRate = taxData ? Math.round(taxData.taxRate * 100) : Math.round(defaultPolicyRate * 100)

  const totalMinusvalenze = taxData?.priorCarryForward?.available ?? null
  const fiscalTaxAdjusted = fiscalTax

  const pnlColor = summary.pnlRealized == null ? 'text-[#475569]' : summary.pnlRealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'
  const taxColor = fiscalTaxAdjusted == null ? 'text-[#475569]' : fiscalTaxAdjusted > 0 ? 'text-[#f59e0b]' : 'text-[#10b981]'
  // Valori osservati: quando il certificabile è null (integrità partial) mostriamo
  // comunque il totale osservato + indicatore "parziale", mai un falso zero.
  const pnlMissing = summary.metrics.pnlRealized?.missingCount ?? 0
  const pnlShown = summary.pnlRealized ?? (pnlMissing > 0 && summary.observed.pnlRealized != null ? summary.observed.pnlRealized : null)
  const pnlSubSuffix = summary.pnlRealized == null && pnlShown != null ? ` · parziale (${pnlMissing} mancanti)` : ''
  const netObserved = summary.observed.netTaxable
  const netShown = fiscalNet ?? (summary.netTaxable == null && netObserved != null ? netObserved : null)
  const netSubSuffix = fiscalNet == null && netShown != null ? ' · osservato (parziale)' : ''
  // These are read-side observations from persisted labels. A missing EUR
  // value never becomes a false zero, while present rows remain visible.
  const cashbackObserved = summary.metrics.cashback.presentCount > 0 ? summary.observed.cashback : null

  const rewardsPresentCount = summary.metrics.reward.presentCount + summary.metrics.lendingInterest.presentCount
  const rewardsObserved = summary.observed.reward + summary.observed.lendingInterest

  const verifiedRewardTotal = data.persistedRewards.total
  const rewardsObservedValue = rewardsPresentCount > 0 || verifiedRewardTotal > 0
      ? rewardsObserved + verifiedRewardTotal
      : null

  const unrealizedPnl = selectedDate === today && data.unrealized?.date === selectedDate
    ? data.unrealized.total
    : null

  return (
    <>
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="text-xl font-bold text-white">Dashboard</h1>
        <label htmlFor="dashboard-date" className="flex items-center gap-2 text-xs text-slate-400">
          <span>Data / anno</span>
          <input id="dashboard-date" type="date" value={selectedDate}
            max={today} onChange={e => { if (e.target.value) setSelectedDate(e.target.value > today ? today : e.target.value) }}
            className="ios-field min-w-[148px] bg-[#1e2535] border border-[#252d3d] text-white text-sm rounded-lg px-3 py-1.5 focus:outline-none" />
        </label>
      </div>




      {taxData && (taxData.integrity.status !== 'complete'
        || taxData.policy.capitalGainsStatus === 'unsupported'
        || taxData.exportGate.status === 'blocked') && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
          <div className="font-semibold">⚠ Report fiscale non dichiarabile automaticamente</div>
          {taxData.policy.capitalGainsStatus === 'unsupported' && (
            <div className="mt-1">Portafoglio multi-asset non qualificato: non applico il 33%/26% globale; imposta dovuta non disponibile.</div>
          )}
          {taxData.integrity.status !== 'complete' && (
            <div className="mt-1">Integrità dati: {taxData.integrity.status}. Valori mancanti: {taxData.integrity.missingFields.join(', ') || 'nessun dato osservato rilevante'}.</div>
          )}
        </div>
      )}

      {/* KPI cards */}
      {data.photo && (
        <div className="flex justify-end text-xs text-slate-400" role="status">
          <span title={data.photo.sync?.partial ? 'Sincronizzazione non completata: ultimi dati elaborati disponibili' : 'Ultima elaborazione completata'}>
            Dati aggiornati al {new Date(data.photo.fetchedAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
            {data.photo.updating ? ' · aggiornamento in corso' : ''}
          </span>
        </div>
      )}
      {data.photo?.sync?.partial && <SnapshotNotice syncIncomplete />}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="PnL Realizzato (trading)"
          value={fmt(pnlShown)}
          color={pnlColor}
          sub={`${data.totalTransactions} tx totali${pnlSubSuffix}`}
          onClick={() => setChartOpen('pnl')}
        />
        <StatCard
          label="PnL Non Realizzato"
          value={unrealizedPnl !== null ? fmt(unrealizedPnl) : '—'}
          color={unrealizedPnl === null ? 'text-[#475569]' : unrealizedPnl >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}
          sub={selectedDate === today
            ? data.unrealized?.status === 'incomplete'
              ? `Copertura prezzi incompleta: ${(data.unrealized.missingCurrencies ?? []).join(', ')}`
              : (data.unrealized?.date === selectedDate && data.unrealized.total !== null ? 'prezzo della foto − costo medio; timestamp sopra' : 'PnL non disponibile nella fotografia')
            : 'PnL non disponibile per questa data storica'}
          onClick={() => setChartOpen('unrealized')}
        />
        <StatCard
          label="Imponibile Netto"
          value={fmt(netShown)}
          color={netShown == null ? 'text-[#475569]' : netShown >= 0 ? 'text-[#f59e0b]' : 'text-[#10b981]'}
          sub={`trading + rewards − costi (${netting ? 'netting' : 'conservativo'})${netSubSuffix}`}
        />
        <StatCard
          label="Imposta Stimata"
          value={fmt(fiscalTaxAdjusted)}
          color={taxColor}
          sub={totalMinusvalenze != null && totalMinusvalenze > 0
            ? `${taxRate}% · minus dichiarate disponibili ${fmt(totalMinusvalenze)}`
            : `${taxRate}% — ${netting ? 'netting' : 'conservativo'}`}
        />
      </div>
      {/* Rewards row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard
          label="Cashback"
          value={fmt(cashbackObserved)}
          color="text-[#10b981]"

          onClick={() => setChartOpen('cashback')}
        />
        <StatCard
          label="Rewards"
          value={fmt(rewardsObservedValue)}
          color="text-[#8b5cf6]"

          onClick={() => setChartOpen('rewards')}
        />
        <StatCard label="Costi" value={fmt(negateNullable(summary.cost))} color="text-[#ef4444]" />
        <StatCard label="Perdite" value={fmt(negateNullable(summary.lost))} color="text-[#ef4444]" />
        <StatCard label="Loan Fees" value={fmt(negateNullable(summary.loanFee))} color="text-[#f59e0b]" />
      </div>

      {chartOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setChartOpen(null)}
        >
          <div
            className="bg-[#0d1117] border border-[#252d3d] rounded-xl p-4 w-full max-w-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="text-white font-medium">
                {chartOpen === 'cashback' ? 'Andamento Cashback — somma tutti i wallet'
                  : chartOpen === 'rewards' ? 'Andamento Rewards — somma tutti i wallet'
                  : chartOpen === 'pnl' ? 'Andamento PnL Realizzato — cumulato per wallet'
                  : 'PnL Non Realizzato — breakdown per asset'}
              </div>
              <button
                className="text-[#64748b] hover:text-white text-sm"
                onClick={() => setChartOpen(null)}
              >
                ✕
              </button>
            </div>
            {chartOpen === 'unrealized' ? (
              (() => {
                const snapshot = data.unrealized
                if (selectedDate === today && snapshot?.date === selectedDate && snapshot.status === 'incomplete') return <div className="text-sm text-[#fbbf24] py-8 text-center">Copertura prezzi incompleta: {(snapshot.missingCurrencies ?? []).join(', ')}. Totale PnL non calcolato.</div>
                if (selectedDate !== today || !snapshot || snapshot.date !== selectedDate || snapshot.total === null || snapshot.rows === null) {
                  return <div className="text-sm text-[#64748b] py-8 text-center">PnL non realizzato non disponibile nella fotografia di questa data.</div>
                }
                if (!snapshot.rows.length) return <div className="text-sm text-[#64748b] py-8 text-center">Nessun PnL non realizzato rilevante.</div>
                return (
                  <ResponsiveContainer width="100%" height={Math.max(200, snapshot.rows.length * 28)}>
                    <BarChart data={snapshot.rows} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
                      <XAxis type="number" tick={{ fill: '#475569', fontSize: 10 }} axisLine={false} tickLine={false}
                        tickFormatter={(v: number) => `€${v >= 1000 || v <= -1000 ? (v/1000).toFixed(1) + 'k' : v.toFixed(0)}`} />
                      <YAxis type="category" dataKey="currency" width={70} tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} />
                      <Tooltip
                        cursor={{ fill: '#1e2535' }}
                        formatter={(v: number) => [`€${v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 'PnL non realizzato']}
                        contentStyle={{ backgroundColor: '#1e2535', border: '1px solid #252d3d', borderRadius: 8, fontSize: 12 }}
                      />
                      <Bar dataKey="unrealized" radius={[0, 4, 4, 0]}>
                        {snapshot.rows.map((r, i) => (
                          <Cell key={i} fill={r.unrealized >= 0 ? '#10b981' : '#ef4444'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )
              })()
            ) : (
              <CashRewardsChart kind={chartOpen} year={year} height={280} showHeader={false} initialData={data.charts?.[chartOpen]} />
            )}
          </div>
        </div>
      )}

      {/* Analytics: wallet distribution + concentration */}
      {wallets.length > 0 && (() => {
        const COLORS = ['#3b82f6','#10b981','#f59e0b','#8b5cf6','#ef4444','#06b6d4','#ec4899','#84cc16','#f97316','#a855f7']
        const totalWalletEur = wallets.reduce((s, w) => s + w.valueEur, 0)
        const pieData = wallets.slice(0, 8).map((w, i) => ({
          id: w.id,
          name: w.name.length > 18 ? w.name.slice(0, 18) + '…' : w.name,
          fullName: w.name,
          value: Math.round(w.valueEur * 100) / 100,
          pct: totalWalletEur > 0 ? (w.valueEur / totalWalletEur * 100).toFixed(1) : '0',
          color: COLORS[i % COLORS.length],
        }))
        const top1Pct = totalWalletEur > 0 ? (wallets[0].valueEur / totalWalletEur * 100) : 0
        const top3Pct = totalWalletEur > 0 ? (wallets.slice(0,3).reduce((s,w) => s+w.valueEur,0) / totalWalletEur * 100) : 0
        const relevantProblemTransactions = problemTransactions
          .filter(tx => importFallbackWallets.includes(tx.walletName))
          .slice(0, 5)
        return (
          <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
            <div className="mb-4">
              <div className="text-sm font-medium text-white">Analisi Portafoglio per Wallet</div>
              <div className="text-xs text-[#64748b] mt-1">Tocca una fetta o un wallet per vedere le crypto possedute</div>
              {importFallbackWallets.length > 0 && (
                <div className="mt-2 rounded-lg bg-[#f59e0b]/10 px-3 py-2 text-xs text-[#fbbf24]">
                  <div className="font-semibold">Errori ricostruzione saldi</div>
                  Saldo ricostruito dagli import per {importFallbackWallets.join(', ')} perché fonte live non disponibile o incompleta.
                  {relevantProblemTransactions.length > 0 && (
                    <div className="mt-2 space-y-2">
                      {relevantProblemTransactions.map((tx, index) => (
                        <div key={`${tx.walletId}-${tx.date}-${tx.currency}-${index}`} className="rounded-md border border-[#f59e0b]/20 bg-black/10 p-2">
                          <div className="font-medium text-white">{tx.walletName} · {tx.currency}</div>
                          <div>{tx.date.slice(0, 10)} · uscita {fmtQty(tx.amount)} · saldo progressivo {fmtQty(tx.runningBalance)}</div>
                          {tx.description && <div className="mt-1 text-[#d1a84b]">{tx.description}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                  <a href="/anomalie" className="mt-2 inline-block underline">Vedi tutte le transazioni problematiche</a>
                  </div>
                  )}
                  {unavailableWallets.length > 0 && (
                  <div className="mt-2 rounded-lg bg-[#ef4444]/10 px-3 py-2 text-xs text-[#fca5a5]">
                  Saldo non disponibile per {unavailableWallets.join(', ')}: nessuna fonte live completa e nessun movimento importato utilizzabile.
                  </div>
                  )}
                  {valuationIncompleteWallets.length > 0 && (
                  <div className="mt-2 rounded-lg bg-[#3b82f6]/10 px-3 py-2 text-xs text-[#93c5fd]">
                  Valutazione EUR parziale per {valuationIncompleteWallets.join(', ')}: quantità live disponibili, prezzo mancante per uno o più asset.
                  </div>
                  )}
            </div>
            <div className="flex flex-col md:flex-row gap-6 items-center">
              <ResponsiveContainer width={220} height={220}>
                <PieChart>
                  <Pie data={pieData} cx="50%" cy="50%" innerRadius={55} outerRadius={90}
                    dataKey="value" nameKey="name" paddingAngle={2}
                    onClick={(sector: { payload?: { id?: number } }) => {
                      if (sector.payload?.id !== undefined) handleWalletClick(sector.payload.id)
                    }}
                    style={{ cursor: 'pointer' }}>
                    {pieData.map((entry, i) => (
                      <Cell key={i} fill={entry.color}
                        opacity={selectedWalletId && selectedWalletId !== entry.id ? 0.35 : 1} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{ background: '#1e2535', border: '1px solid #252d3d', borderRadius: 8, fontSize: 12 }}
                    formatter={(v: number, _: string, props: { payload?: { pct: string } }) =>
                      [`€${v.toLocaleString('it-IT', {maximumFractionDigits:0})} (${props.payload?.pct ?? ''}%)`, '']}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="flex-1 space-y-1">
                {pieData.map((d) => (
                  <div key={d.id}>
                    <button type="button"
                      className={`w-full min-h-11 flex items-center gap-2 text-xs text-left px-2 py-2 rounded-lg transition-colors ${selectedWalletId === d.id ? 'bg-[#1e2535] ring-1 ring-[#3b82f6]/50' : 'hover:bg-[#1a2035]'}`}
                      aria-expanded={selectedWalletId === d.id}
                      onClick={() => handleWalletClick(d.id)}>
                      <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: d.color }} />
                      <span className="text-[#94a3b8] flex-1 truncate">{d.name}</span>
                      <span className="text-white font-mono">€{d.value.toLocaleString('it-IT', {maximumFractionDigits:0})}</span>
                      <span className="text-[#475569] w-10 text-right">{d.pct}%</span>
                      <span className="text-[#64748b] text-sm" aria-hidden="true">{selectedWalletId === d.id ? '⌃' : '⌄'}</span>
                    </button>
                    {selectedWalletId === d.id && <WalletAssetsDropdown />}
                  </div>
                ))}
              </div>
              <div className="flex flex-col gap-3 min-w-[140px]">
                <div className="bg-[#1e2535] rounded-lg p-3 text-center">
                  <div className="text-[#64748b] text-xs mb-1">Concentrazione top-1</div>
                  <div className={`text-xl font-bold ${top1Pct > 70 ? 'text-[#ef4444]' : top1Pct > 50 ? 'text-[#f59e0b]' : 'text-[#10b981]'}`}>
                    {top1Pct.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-[#1e2535] rounded-lg p-3 text-center">
                  <div className="text-[#64748b] text-xs mb-1">Top-3 wallet</div>
                  <div className="text-xl font-bold text-white">{top3Pct.toFixed(1)}%</div>
                </div>
                <div className="bg-[#1e2535] rounded-lg p-3 text-center">
                  <div className="text-[#64748b] text-xs mb-1">Wallet attivi</div>
                  <div className="text-xl font-bold text-white">{wallets.length}</div>
                </div>
              </div>
            </div>

          </div>
        )
      })()}

      {/* Grafico automatico dopo portafoglio: non blocca il primo paint. */}
      {portfolio && <PnlChart year={year} onDateSelect={d => setSelectedDate(d > today ? today : d)} initialData={data.pnlHistory} />}

      {/* Portafoglio alla data selezionata */}
      {(() => {
        // Helpers per sort
        const toggleSort = (col: SortCol) => {
          if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
          else { setSortCol(col); setSortDir('desc') }
        }
        const SortHdr = ({ col, label }: { col: SortCol; label: string }) => (
          <button onClick={() => toggleSort(col)} className="flex items-center gap-0.5 hover:text-white transition-colors w-full justify-end">
            {label}{sortCol === col ? (sortDir === 'desc' ? ' ↓' : ' ↑') : ''}
          </button>
        )

        // Compute per-holding data (unrealized = (price - avgCost) × qty)
        const enriched = (portfolio?.holdings ?? []).map(h => {
          const pi = prices[h.currency]
          const livePrice = pi && pi.price > 0 ? pi.price : null
          const price = livePrice ?? h.lastPrice
          const value = price * h.qty
          const isStable = isNoUnrealizedCurrency(h.currency)
          const avgCost = h.qty > 0 && h.costBasisEur > 0 ? h.costBasisEur / h.qty : 0
          const avgCostOk = !isStable && avgCost > 0 && price > 0 && avgCost <= price * 10
            && (!data.photo || (!data.photo.stale && Boolean(pi)))
          const unrealized = avgCostOk ? (price - avgCost) * h.qty : null
          const unrealizedPct = avgCostOk ? ((price / avgCost) - 1) * 100 : null
          return { ...h, pi, price, value, unrealized, unrealizedPct }
        })

        // API già filtra spam (includeSpam=0) — lista pulita
        const normal = enriched
        const spam: typeof enriched = []

        const sortFn = (a: typeof enriched[0], b: typeof enriched[0]) => {
          let va: number, vb: number
          if (sortCol === 'currency') return sortDir === 'asc' ? a.currency.localeCompare(b.currency) : b.currency.localeCompare(a.currency)
          if (sortCol === 'qty') { va = a.qty; vb = b.qty }
          else if (sortCol === 'price') { va = a.price; vb = b.price }
          else if (sortCol === 'unrealized') { va = a.unrealized ?? -Infinity; vb = b.unrealized ?? -Infinity }
          else if (sortCol === 'unrealizedPct') { va = a.unrealizedPct ?? -Infinity; vb = b.unrealizedPct ?? -Infinity }
          else { va = a.value; vb = b.value }
          return sortDir === 'asc' ? va - vb : vb - va
        }

        const visibleHoldings = normal.filter(h => Math.abs(h.value) > 1 || h.qty < 0).sort(sortFn)
        const totalValue = Object.keys(prices).length > 0
          ? normal.reduce((s, h) => s + h.value, 0)
          : portfolio?.totalEur ?? 0
        const totalUnrealized = normal.reduce((s, h) => s + (h.unrealized ?? 0), 0)
        const hasUnrealized = selectedDate === today
          && data.unrealized?.date === selectedDate
          && data.unrealized.total !== null

        const RowEl = ({ h }: { h: typeof enriched[0] }) => {
          const isEditing = editingPrice?.symbol === h.currency
          const isExpanded = expandedCurrency === h.currency
          const currencySnapshot = data.portfolioByCurrency?.[h.currency]
          const breakdown = currencySnapshot && currencySnapshot.date === data.portfolio?.date ? currencySnapshot.breakdown : undefined

          const toggleExpand = () => {
            setExpandedCurrency(isExpanded ? null : h.currency)
          }

          const fmtQtySmall = (n: number) => n >= 1 ? n.toLocaleString('it-IT', { maximumFractionDigits: 4 }) : n.toLocaleString('it-IT', { maximumFractionDigits: 8 })

          return (
            <div className="border-b border-[#1e2535]">
            <div className="grid gap-2 text-xs py-1.5 items-center cursor-pointer hover:bg-[#1a2035] transition-colors"
              onClick={toggleExpand}
              style={{ gridTemplateColumns: hasUnrealized ? '100px 1fr 1fr 1fr 1fr 1fr 1fr' : '100px 1fr 1fr 1fr 1fr' }}>
              <span className="text-white font-medium truncate flex items-center gap-1" title={h.currency}>
                <span className="text-[#334155] text-[10px]">{isExpanded ? '▾' : '▸'}</span>
                {h.currency}
              </span>
              <span className="text-right text-[#94a3b8]">{fmtQty(h.qty)}</span>
              <span className="text-right text-[#64748b]">
                {isEditing ? (
                  <input autoFocus type="number" step="any" defaultValue={editingPrice?.value}
                    onKeyDown={e => {
                      if (e.key === 'Enter') saveOverride(h.currency, parseFloat((e.target as HTMLInputElement).value))
                      if (e.key === 'Escape') setEditingPrice(null)
                    }}
                    onChange={e => setEditingPrice({ symbol: h.currency, value: e.target.value })}
                    className="w-20 bg-[#0f1117] border border-[#3b82f6] rounded px-1 py-0.5 text-white text-right focus:outline-none"
                  />
                ) : (
                  <button onClick={() => setEditingPrice({ symbol: h.currency, value: String(h.price) })}
                    className="hover:text-white transition-colors" title="Clicca per prezzo manuale">
                    {h.price > 0 ? `€${h.price < 0.01 ? h.price.toFixed(6) : h.price.toFixed(4)}` : '—'}
                  </button>
                )}
              </span>
              <span className="text-right">
                {!h.pi || h.pi.source === 'unknown'
                  ? <span className="text-[#f59e0b] cursor-pointer" onClick={() => setEditingPrice({ symbol: h.currency, value: '' })} title="Clicca per impostare">⚠</span>
                  : h.pi.source === 'override' ? <span className="text-[#8b5cf6] cursor-pointer" onClick={() => deleteOverride(h.currency)} title="Rimuovi override">man.</span>
                  : h.pi.source === 'stable' ? <span className="text-[#10b981]">€1</span>
                  : h.pi.source === 'binance' ? <span className="text-[#f59e0b]">bnb</span>
                  : h.pi.source === 'snapshot' ? <span className="text-[#3b82f6]" title="Prezzo incorporato nella fotografia Dashboard">foto</span>
                  : <span className="text-[#3b82f6]">live</span>
                }
              </span>
              <span className={`text-right font-medium ${h.value > 0 ? 'text-[#10b981]' : h.value < 0 ? 'text-[#ef4444]' : 'text-[#94a3b8]'}`}>
                {h.value !== 0 ? fmt(h.value) : '—'}
              </span>
              {hasUnrealized && <>
                <span className={`text-right font-medium ${h.unrealized === null ? 'text-[#334155]' : h.unrealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                  {h.unrealized !== null ? fmt(h.unrealized) : '—'}
                </span>
                <span className={`text-right text-xs ${h.unrealizedPct === null ? 'text-[#334155]' : h.unrealizedPct >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                  {h.unrealizedPct !== null ? `${h.unrealizedPct >= 0 ? '+' : ''}${h.unrealizedPct.toFixed(1)}%` : '—'}
                </span>
              </>}
            </div>
            {/* Wallet breakdown expanded */}
            {isExpanded && (
              <div className="bg-[#0f1117] border-t border-[#252d3d] px-3 py-2 text-xs space-y-1">
                {breakdown === undefined ? (
                  <span className="text-[#475569]">Dettaglio non disponibile nella fotografia corrente.</span>
                ) : breakdown.length === 0 ? (
                  <span className="text-[#475569]">Nessun wallet con saldo</span>
                ) : breakdown.map(bw => (
                  <div key={bw.walletId} className="flex justify-between items-center">
                    <a href={bw.walletId ? `/wallets/${bw.walletId}` : '#'}
                      onClick={e => e.stopPropagation()}
                      className="text-[#3b82f6] hover:text-[#60a5fa] transition-colors">
                      {bw.walletName}
                    </a>
                    <span className="text-[#94a3b8] font-mono">{fmtQtySmall(bw.qty)} {h.currency}</span>
                  </div>
                ))}
              </div>
            )}
            </div>
          )
        }

        const MobileRowEl = ({ h }: { h: typeof enriched[0] }) => {
          const isExpanded = expandedCurrency === h.currency
          const currencySnapshot = data.portfolioByCurrency?.[h.currency]
          const breakdown = currencySnapshot && currencySnapshot.date === data.portfolio?.date ? currencySnapshot.breakdown : undefined
          const toggleDetails = () => {
            setExpandedCurrency(isExpanded ? null : h.currency)
          }
          return (
            <div className="min-w-0 rounded-lg border border-[#252d3d] bg-[#111722] p-3">
              <button type="button" onClick={toggleDetails} className="w-full min-w-0 text-left">
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <span className="min-w-0 break-words text-sm font-semibold text-white">{h.currency}</span>
                  <span className={`shrink-0 font-mono text-sm font-semibold ${h.value > 0 ? 'text-[#10b981]' : 'text-[#64748b]'}`}>
                    {h.value > 0 ? fmt(h.value) : '—'}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3 text-xs">
                  <span className="min-w-0 break-all text-[#94a3b8]">{fmtQty(h.qty)}</span>
                  <span className="shrink-0 text-[#64748b]">Dettagli {isExpanded ? '⌃' : '⌄'}</span>
                </div>
              </button>
              {isExpanded && (
                <div className="mt-3 border-t border-[#252d3d] pt-3 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div><div className="text-[#475569]">Prezzo</div><div className="mt-1 text-[#94a3b8]">{h.price > 0 ? `€${h.price < 0.01 ? h.price.toFixed(6) : h.price.toFixed(4)}` : '—'}</div></div>
                    <div className="text-right"><div className="text-[#475569]">PnL non realizzato</div><div className={`mt-1 ${h.unrealized === null ? 'text-[#475569]' : h.unrealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>{h.unrealized === null ? '—' : fmt(h.unrealized)}</div></div>
                  </div>
                  <div className="mt-3 space-y-1 border-t border-[#1e2535] pt-2">
                    {breakdown === undefined ? <span className="text-[#475569]">Dettaglio non disponibile nella fotografia corrente.</span>
                      : breakdown.length === 0 ? <span className="text-[#475569]">Nessun wallet con saldo</span>
                      : breakdown.map(bw => (
                        <div key={bw.walletId} className="flex min-w-0 items-start justify-between gap-3">
                          <a href={`/wallets/${bw.walletId}`} className="min-w-0 break-words text-[#3b82f6]">{bw.walletName}</a>
                          <span className="shrink-0 font-mono text-[#94a3b8]">{fmtQty(bw.qty)}</span>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )
        }

        return (
          <div className="min-w-0 bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
            <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-3">
              <div className="min-w-0 text-sm font-medium text-white">
                Portafoglio al <span className="text-[#3b82f6]">{portfolio?.date ?? selectedDate}</span>
                {portfolio?.date === today && Object.keys(prices).length > 0 && (
                  <span className="ml-2 text-xs text-[#3b82f6]" title="Prezzi incorporati nella fotografia Dashboard">foto</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {spam.length > 0 && (
                  <button onClick={() => setShowSpam(s => !s)} className="text-xs text-[#475569] hover:text-[#f59e0b] transition-colors">
                    {showSpam ? '🚫 Nascondi spam' : `⚠ ${spam.length} spam nascosti`}
                  </button>
                )}
              </div>
            </div>
            {loadingPortfolio ? (
              <div className="flex items-center justify-center gap-2 py-4 text-sm text-[#94a3b8]" role="status">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#252d3d] border-t-[#3b82f6]" />
                Fotografia portafoglio in preparazione...
              </div>
            ) : portfolioUnavailable ? (
              <div className="text-[#f59e0b] text-sm py-4 text-center">
                Dati portafoglio temporaneamente non disponibili. Torna su questa schermata o riapri la Dashboard per riprovare automaticamente.
              </div>
            ) : visibleHoldings.length === 0 ? (
              <div className="text-[#475569] text-sm py-4 text-center">Nessuna posizione</div>
            ) : (
              <>
                {/* Mobile: vertical cards, no horizontal scroll */}
                <div className="md:hidden space-y-2">
                  {visibleHoldings.map(h => <MobileRowEl key={h.currency} h={h} />)}
                  <div className="mt-3 pt-2 border-t border-[#252d3d] flex justify-between items-center text-sm font-bold">
                    <span className="text-[#94a3b8]">Totale portafoglio</span>
                    <span className="text-white">{fmt(totalValue)}</span>
                  </div>
                </div>
                {/* Desktop: full sortable grid */}
                <div className="hidden md:block">
                {/* Header */}
                <div className="grid gap-2 text-xs text-[#475569] pb-2 border-b border-[#252d3d] mb-1"
                  style={{ gridTemplateColumns: hasUnrealized ? '100px 1fr 1fr 1fr 1fr 1fr 1fr' : '100px 1fr 1fr 1fr 1fr' }}>
                  <button onClick={() => toggleSort('currency')} className="text-left hover:text-white">
                    Asset{sortCol === 'currency' ? (sortDir === 'desc' ? ' ↓' : ' ↑') : ''}
                  </button>
                  <SortHdr col="qty" label="Quantità" />
                  <SortHdr col="price" label="Prezzo" />
                  <span className="text-right">Fonte</span>
                  <SortHdr col="value" label="Valore EUR" />
                  {hasUnrealized && <>
                    <SortHdr col="unrealized" label="PnL Unreal." />
                    <SortHdr col="unrealizedPct" label="%" />
                  </>}
                </div>
                <div className="max-h-[360px] overflow-y-auto">
                  {visibleHoldings.map(h => <RowEl key={h.currency} h={h} />)}
                  {/* Spam section */}
                  {showSpam && spam.length > 0 && (
                    <>
                      <div className="text-xs text-[#f59e0b] py-2 mt-1 border-t border-[#252d3d] flex items-center gap-1">
                        <span>⚠</span><span>Asset spam / scam ({spam.length})</span>
                      </div>
                      {spam.sort(sortFn).map(h => (
                        <div key={h.currency} className="grid gap-2 text-xs py-1 border-b border-[#1e2535] items-center opacity-40"
                          style={{ gridTemplateColumns: hasUnrealized ? '100px 1fr 1fr 1fr 1fr 1fr 1fr' : '100px 1fr 1fr 1fr 1fr' }}>
                          <span className="text-[#f59e0b] truncate" title={h.currency}>🚫 {h.currency}</span>
                          <span className="text-right text-[#94a3b8]">{fmtQty(h.qty)}</span>
                          <span className="text-right text-[#475569]">—</span>
                          <span className="text-right text-[#f59e0b] text-xs">spam</span>
                          <span className="text-right text-[#475569]">—</span>
                          {hasUnrealized && <><span /><span /></>}
                        </div>
                      ))}
                    </>
                  )}
                </div>
                <div className="mt-3 pt-2 border-t border-[#252d3d] flex justify-between items-center text-sm font-bold">
                  <span className="text-[#94a3b8]">Totale portafoglio</span>
                  <div className="flex items-center gap-4">
                    {hasUnrealized && totalUnrealized !== 0 && (
                      <span className={`text-sm ${totalUnrealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                        PnL unreal.: {fmt(totalUnrealized)}
                      </span>
                    )}
                    <span className="text-white">{fmt(totalValue)}</span>
                  </div>
                </div>
                </div>
              </>
            )}
          </div>
        )
      })()}

      {/* Type breakdown */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
        <div className="text-sm font-medium text-white mb-4">Transazioni per Tipo</div>
        <ResponsiveContainer width="100%" height={160}>
          <BarChart data={typeStats.slice(0, 12)} layout="vertical">
            <CartesianGrid strokeDasharray="3 3" stroke="#252d3d" />
            <XAxis type="number" tick={{ fill: '#64748b', fontSize: 11 }} />
            <YAxis type="category" dataKey="type" tick={{ fill: '#94a3b8', fontSize: 11 }} width={120} />
            <Tooltip
              contentStyle={{ background: '#1e2535', border: '1px solid #252d3d', borderRadius: 8 }}
              formatter={(v: number) => [v, 'count']}
            />
            <Bar dataKey="count" fill="#3b82f6" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
    <PwaInstallPrompt />
    </>
  )
}
