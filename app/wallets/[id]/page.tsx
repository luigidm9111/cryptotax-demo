'use client'
import { useEffect, useState, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, ReferenceLine, CartesianGrid,
} from 'recharts'
import { withCurrentWalletValue } from '@/lib/wallet-history.mjs'
import { portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { supportsTransactionDerivedBalance } from '@/lib/wallet-balance-policy.mjs'
import { useSnapshot } from '@/lib/use-snapshot'
import SnapshotNotice from '@/app/components/SnapshotNotice'

interface WalletInfo {
  id: number
  name: string
  address: string | null
  chain: string
  type: string
  lastSyncedAt: string | null
  createdAt: string
  txCount: number
  lastTxDate: string | null
  archived: boolean
  balanceUnavailable: boolean
  holdings: { currency: string; qty: number }[]
}

interface Holding {
  currency: string
  qty: number
  lastPrice: number
  valueEur: number
  costBasisEur: number
  principalEur?: number
  earnedEur?: number
}

interface Tx {
  id: number
  date: string
  type: string
  label: string | null
  sentAmount: number | null
  sentCurrency: string | null
  receivedAmount: number | null
  receivedCurrency: string | null
  netValue: number | null
  pnlRealized: number | null
  description: string | null
  walletSourceName: string | null
  walletDestName: string | null
}

interface HistoryPoint {
  date: string
  valueEur: number
}

function fmt(n: number): string {
  const sign = n < 0 ? '-' : ''
  return `${sign}€${Math.abs(n).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtQty(n: number): string {
  if (n >= 1000) return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
  if (n >= 1) return n.toLocaleString('it-IT', { maximumFractionDigits: 4 })
  return n.toLocaleString('it-IT', { maximumFractionDigits: 8 })
}

function fmtDate(s: string): string {
  return s ? s.slice(0, 10) : '—'
}

function shortName(name: string | null): string {
  if (!name) return ''
  return name.split(' - ')[0].split(' (')[0].trim()
}

const STABLE_PRICES: Record<string, number> = {
  EUR: 1, EURE: 1, EURX: 1, EURC: 1, USDC: 0.92, USDT: 0.92, USDX: 0.92, USDS: 0.92,
  XDAI: 1, DAI: 1, CEUR: 1, 'USDC.E': 0.92, USDCE: 0.92, USD: 0.92, P1USD: 0.92, USDT0: 0.92,
}

export default function WalletDetail() {
  const params = useParams()
  const router = useRouter()
  const id = params.id as string

  const [selectedDate, setSelectedDate] = useState(() => portfolioTodayRome())
  const detailPhoto=useSnapshot<WalletInfo>(`/api/wallets/${id}`)
  const listPhoto=useSnapshot<{id:number;memberIds:number[];valueEur:number}[]>('/api/wallets?all=1')
  const portfolioPhoto=useSnapshot<{holdings:Holding[];totalEur:number;balanceIncomplete:boolean}>(`/api/portfolio?date=${selectedDate}&wallet_id=${id}&includeSpam=1`)
  const historyPhoto=useSnapshot<HistoryPoint[]>(`/api/wallets/${id}/history`)
  const info=detailPhoto.data
  const listedValueEur=listPhoto.data?.find(w=>w.id===Number(id)||w.memberIds.includes(Number(id)))?.valueEur??null
  const balanceUnavailable=info?.balanceUnavailable??false
  const holdings=portfolioPhoto.data?.holdings??[]
  const prices=STABLE_PRICES
  const [txs, setTxs] = useState<Tx[]>([])
  const [txPage, setTxPage] = useState(0)
  const [txTotal, setTxTotal] = useState(0)
  const loading=!portfolioPhoto.data
  const [txLoading, setTxLoading] = useState(true)
  const history=historyPhoto.data??[]
  const historyLoading=!historyPhoto.data

  const TX_PAGE_SIZE = 50


  // Load transactions
  useEffect(() => {
    setTxLoading(true)
    const offset = txPage * TX_PAGE_SIZE
    fetch(`/api/transactions?wallet_id=${id}&limit=${TX_PAGE_SIZE}&offset=${offset}`)
      .then(r => r.json())
      .then(d => {
        setTxs((d.data ?? []).map((r: Record<string, unknown>) => ({
          id: r.id as number,
          date: r.date as string,
          type: r.type as string,
          label: r.label as string | null,
          sentAmount: r.sentAmount as number | null,
          sentCurrency: r.sentCurrency as string | null,
          receivedAmount: r.receivedAmount as number | null,
          receivedCurrency: r.receivedCurrency as string | null,
          netValue: r.netValue as number | null,
          pnlRealized: r.pnlRealized as number | null,
          description: r.description as string | null,
          walletSourceName: r.walletSourceName as string | null,
          walletDestName: r.walletDestName as string | null,
        })))
        setTxTotal(d.total ?? 0)
        setTxLoading(false)
      })
      .catch(() => setTxLoading(false))
  }, [id, txPage])

  const walletName = info?.name ?? `Wallet #${id}`
  const address = info?.address

  const isToday = selectedDate === portfolioTodayRome()
  const currentCompositionUnavailable = isToday && balanceUnavailable && holdings.length===0
  const visibleHoldings = currentCompositionUnavailable ? [] : holdings
  const enrichedHoldings = visibleHoldings.map(h => {
    const price = h.lastPrice ?? prices[h.currency] ?? 0
    const isStable = h.currency in STABLE_PRICES
    // Stablecoin: non mostrare PnL latente (costBasisEur calcolato con prezzo DB che può
    // differire dal prezzo live → PnL fittizio, confondente)
    const unrealized = !isStable && h.costBasisEur > 0 && price > 0 ? price * h.qty - h.costBasisEur : null
    return { ...h, price, valueEur: h.qty * price, unrealized }
  }).filter(h => Math.abs(h.qty) > 0.000001 || h.qty < 0).sort((a, b) => b.valueEur - a.valueEur)

  const computedTotalEur = enrichedHoldings.reduce((s, h) => s + h.valueEur, 0)
  const displayedTotalEur = isToday && listedValueEur !== null ? listedValueEur : computedTotalEur

  // Chart tooltip
  const CustomTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null
    return (
      <div className="bg-[#1e2535] border border-[#252d3d] rounded-lg p-2 text-xs">
        <div className="text-[#64748b] mb-1">{label}</div>
        <div className="text-white font-medium">{fmt(payload[0].value)}</div>
      </div>
    )
  }

  const handleChartClick = useCallback((data: any) => {
    if (data?.activeLabel) setSelectedDate(data.activeLabel)
  }, [])

  const today = portfolioTodayRome()
  const canonicalHistoryValue = balanceUnavailable ? null : listedValueEur
  const chartHistory = withCurrentWalletValue(history, today, canonicalHistoryValue)
  const currentHistoryValue = chartHistory.length > 0 ? chartHistory[chartHistory.length - 1].valueEur : 0

  return (
    <div className="space-y-4 max-w-5xl">
      {portfolioPhoto.data&&(portfolioPhoto.updating||portfolioPhoto.syncIncomplete)&&<SnapshotNotice updating={portfolioPhoto.updating} syncIncomplete={portfolioPhoto.syncIncomplete}/>}
      {/* Header */}
      <div className="flex items-center gap-3 flex-wrap">
        <button
          onClick={() => router.push('/wallets')}
          className="text-[#64748b] hover:text-white text-sm transition-colors"
        >
          ← Wallets
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold text-white">{walletName}</h1>
          {address && (
            <div className="text-xs text-[#475569] font-mono mt-0.5 break-all">{address}</div>
          )}
        </div>
        {info && (
          <button
            onClick={async () => {
              await fetch('/api/wallets', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: info.id, archived: !info.archived }),
              })
              router.push('/wallets')
            }}
            className={`flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg transition-colors ${
              info.archived
                ? 'bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] hover:text-white'
                : 'bg-[#1e2535] hover:bg-[#252d3d] text-[#94a3b8] hover:text-white'
            }`}
          >
            {info.archived ? '↩ Ripristina' : '🗄 Archivia'}
          </button>
        )}
      </div>

      {/* Wallet meta */}
      {info && (
        <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div><div className="text-[#475569] mb-1">Chain</div><div className="text-white font-medium capitalize">{info.chain}</div></div>
          <div><div className="text-[#475569] mb-1">Transazioni</div><div className="text-white font-medium">{info.txCount.toLocaleString('it-IT')}</div></div>
          <div><div className="text-[#475569] mb-1">Ultima TX</div><div className="text-white font-medium">{info.lastTxDate ? fmtDate(info.lastTxDate) : '—'}</div></div>
          <div><div className="text-[#475569] mb-1">Ultima sync</div><div className="text-white font-medium">
            {info.lastSyncedAt ? new Date(info.lastSyncedAt).toLocaleDateString('it-IT') : info.lastTxDate ? `Import ${fmtDate(info.lastTxDate)}` : '—'}
          </div></div>
        </div>
      )}

      {/* Value chart */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-medium text-white">
            Valore nel tempo
            <span className="ml-2 text-xs text-[#64748b]">(prezzi attuali applicati a quantità storiche)</span>
          </div>
          {!historyLoading && chartHistory.length > 0 && (
            <span className={`text-sm font-bold ${balanceUnavailable && isToday ? 'text-[#f59e0b]' : 'text-[#10b981]'}`}>
              {balanceUnavailable && isToday ? 'Saldo non disponibile' : fmt(isToday && listedValueEur !== null ? listedValueEur : currentHistoryValue)}
            </span>
          )}
        </div>
        {historyLoading ? (
          <SnapshotNotice error={historyPhoto.error}/>
        ) : chartHistory.length === 0 ? (
          <div className="text-[#475569] text-sm py-4 text-center">Nessun dato</div>
        ) : (
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartHistory} onClick={handleChartClick} style={{ cursor: 'pointer' }}>
                <defs>
                  <linearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#252d3d" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 10, fill: '#475569' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={d => d.slice(5)}
                  interval="preserveStartEnd"
                />
                <YAxis
                  tick={{ fontSize: 10, fill: '#475569' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={v => `€${v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v}`}
                  width={55}
                />
                <Tooltip content={<CustomTooltip />} />
                <ReferenceLine x={selectedDate} stroke="#f59e0b" strokeDasharray="4 2" strokeWidth={1.5} />
                <Area
                  type="monotone"
                  dataKey="valueEur"
                  stroke="#3b82f6"
                  strokeWidth={2}
                  fill="url(#chartGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: '#3b82f6' }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {chartHistory.length > 0 && (
          <div className="text-xs text-[#475569] mt-2 text-center">
            Clicca sul grafico per vedere le posizioni a quella data
          </div>
        )}
      </div>

      {/* Date picker + Holdings */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <div className="text-sm font-medium text-white">
            Posizioni aperte
            {enrichedHoldings.length > 0 && (
              <span className="ml-2 text-xs bg-[#1e2535] text-[#64748b] px-2 py-0.5 rounded">
                {enrichedHoldings.length} asset
              </span>
            )}
          </div>
          <input
            type="date"
            value={selectedDate}
            onChange={e => setSelectedDate(e.target.value)}
            className="bg-[#1e2535] border border-[#252d3d] text-white text-sm rounded-lg px-3 py-1.5 focus:outline-none"
          />
        </div>

        {loading || !info ? (
          <SnapshotNotice error={portfolioPhoto.error||detailPhoto.error}/>
        ) : currentCompositionUnavailable ? (
          <div className="text-[#f59e0b] text-sm py-8 text-center">
            {balanceUnavailable
              ? 'Saldo corrente non disponibile: aggiorna il saldo verificato con un nuovo import Nexo.'
              : 'Composizione corrente non disponibile: il totale usa il saldo Nexo verificato.'}
          </div>
        ) : enrichedHoldings.length === 0 ? (
          <div className="text-[#475569] text-sm py-8 text-center">Nessuna posizione aperta alla data selezionata</div>
        ) : (
          <>
            <div className="grid grid-cols-5 gap-2 text-xs text-[#475569] pb-2 border-b border-[#252d3d] mb-1">
              <span>Asset</span>
              <span className="text-right">Quantità</span>
              <span className="text-right">Prezzo</span>
              <span className="text-right">Valore EUR</span>
              <span className="text-right">PnL Unreal.</span>
            </div>
            <div className="max-h-[300px] overflow-y-auto">
              {enrichedHoldings.map(h => (
                <div key={h.currency} className="border-b border-[#1e2535] py-2">
                  <div className="grid grid-cols-5 gap-2 text-xs">
                    <span className="text-white font-semibold">{h.currency}</span>
                    <span className="text-right text-[#94a3b8]">{fmtQty(h.qty)}</span>
                    <span className="text-right text-[#64748b]">
                      {(h as any).price > 0 ? `€${(h as any).price < 0.01 ? (h as any).price.toFixed(6) : (h as any).price.toFixed(4)}` : '—'}
                    </span>
                    <span className={`text-right font-medium ${h.valueEur > 0 ? 'text-[#10b981]' : h.valueEur < 0 ? 'text-[#ef4444]' : 'text-[#94a3b8]'}`}>
                      {h.valueEur !== 0 ? fmt(h.valueEur) : '—'}
                    </span>
                    <span className={`text-right font-medium ${h.unrealized === null ? 'text-[#475569]' : h.unrealized >= 0 ? 'text-[#10b981]' : 'text-[#ef4444]'}`}>
                      {h.unrealized !== null ? fmt(h.unrealized) : '—'}
                    </span>
                  </div>
                  {h.earnedEur !== undefined && h.earnedEur > 0 && (
                    <div className="mt-1.5 flex items-center justify-between rounded bg-[#3b82f6]/10 px-2 py-1 text-xs text-[#93c5fd]">
                      <span>Earn verificato</span><strong>{fmt(h.earnedEur)}</strong>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-3 pt-3 border-t border-[#252d3d] flex justify-between items-center">
              <span className="text-sm text-[#94a3b8] font-medium">Totale portafoglio</span>
              <span className={`text-right font-bold ${balanceUnavailable && isToday ? 'text-sm text-[#f59e0b]' : 'text-lg text-white'}`}>
                {balanceUnavailable && isToday ? 'Saldo non disponibile' : fmt(displayedTotalEur)}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Transactions table */}
      <div className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-medium text-white">
            Transazioni
            {txTotal > 0 && (
              <span className="ml-2 text-xs bg-[#1e2535] text-[#64748b] px-2 py-0.5 rounded">
                {txTotal.toLocaleString('it-IT')}
              </span>
            )}
          </div>
          {txTotal > TX_PAGE_SIZE && (
            <div className="flex items-center gap-2 text-xs text-[#64748b]">
              <button disabled={txPage === 0} onClick={() => setTxPage(p => p - 1)}
                className="px-2 py-1 bg-[#1e2535] rounded disabled:opacity-40 hover:text-white">‹</button>
              <span>{txPage + 1} / {Math.ceil(txTotal / TX_PAGE_SIZE)}</span>
              <button disabled={(txPage + 1) * TX_PAGE_SIZE >= txTotal} onClick={() => setTxPage(p => p + 1)}
                className="px-2 py-1 bg-[#1e2535] rounded disabled:opacity-40 hover:text-white">›</button>
            </div>
          )}
        </div>

        {txLoading ? (
          <div className="text-[#64748b] text-sm py-8 text-center">Caricamento transazioni...</div>
        ) : txs.length === 0 ? (
          <div className="text-[#475569] text-sm py-8 text-center">Nessuna transazione</div>
        ) : (
          <>
            <div className="space-y-2 md:hidden">
              {txs.map(tx => {
                const src = tx.walletSourceName
                const dst = tx.walletDestName
                return (
                  <div key={tx.id} className="min-w-0 rounded-xl border border-[#252d3d] bg-[#0f1117] p-3 text-xs">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[#64748b]">{fmtDate(tx.date)}</div>
                        <div className="mt-1 break-words font-medium text-white">{tx.type}{tx.label ? ` · ${tx.label}` : ''}</div>
                      </div>
                      <div className="flex-shrink-0 text-right font-medium text-[#94a3b8]">{tx.netValue != null ? fmt(tx.netValue) : '—'}</div>
                    </div>
                    {(src || dst) && <div className="mt-2 break-words text-[#64748b]">{src ? shortName(src) : '—'} → {dst ? shortName(dst) : '—'}</div>}
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <div className="min-w-0 rounded-lg bg-[#161b27] p-2"><div className="text-[#475569]">Inviato</div><div className="break-words text-[#f87171]">{tx.sentAmount != null ? `-${fmtQty(tx.sentAmount)} ${tx.sentCurrency}` : '—'}</div></div>
                      <div className="min-w-0 rounded-lg bg-[#161b27] p-2 text-right"><div className="text-[#475569]">Ricevuto</div><div className="break-words text-[#34d399]">{tx.receivedAmount != null ? `+${fmtQty(tx.receivedAmount)} ${tx.receivedCurrency}` : '—'}</div></div>
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-xs">
              <thead>
                <tr className="text-[#475569] border-b border-[#252d3d]">
                  <th className="text-left py-2 pr-3 w-20">Data</th>
                  <th className="text-left py-2 pr-3">Tipo</th>
                  <th className="text-left py-2 pr-3">Da → A</th>
                  <th className="text-right py-2 pr-3">Inviato</th>
                  <th className="text-right py-2 pr-3">Ricevuto</th>
                  <th className="text-right py-2">Val. netto</th>
                </tr>
              </thead>
              <tbody>
                {txs.map(tx => {
                  const isTransfer = tx.type === 'transfer' || tx.type === 'crypto_deposit' || tx.type === 'crypto_withdrawal'
                  const src = tx.walletSourceName
                  const dst = tx.walletDestName
                  return (
                    <tr key={tx.id} className="border-b border-[#1e2535] hover:bg-[#1e2535] transition-colors">
                      <td className="py-1.5 pr-3 text-[#64748b] whitespace-nowrap">{fmtDate(tx.date)}</td>
                      <td className="py-1.5 pr-3">
                        <span className="text-[#94a3b8]">{tx.type}</span>
                        {tx.label && <span className="ml-1 text-[#475569]">· {tx.label}</span>}
                      </td>
                      <td className="py-1.5 pr-3 text-[#64748b] max-w-[180px]">
                        {(src || dst) ? (
                          <span className="flex items-center gap-1 flex-wrap">
                            {src && <span className="text-[#94a3b8] truncate max-w-[70px]" title={src}>{shortName(src)}</span>}
                            {src && dst && <span className="text-[#334155]">→</span>}
                            {dst && <span className="text-[#94a3b8] truncate max-w-[70px]" title={dst}>{shortName(dst)}</span>}
                          </span>
                        ) : (
                          <span className="text-[#334155]">—</span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 text-right">
                        {tx.sentAmount ? (
                          <span className="text-[#f87171]">-{fmtQty(tx.sentAmount)} {tx.sentCurrency}</span>
                        ) : '—'}
                      </td>
                      <td className="py-1.5 pr-3 text-right">
                        {tx.receivedAmount ? (
                          <span className="text-[#34d399]">+{fmtQty(tx.receivedAmount)} {tx.receivedCurrency}</span>
                        ) : '—'}
                      </td>
                      <td className="py-1.5 text-right text-[#94a3b8]">
                        {tx.netValue != null ? fmt(tx.netValue) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
