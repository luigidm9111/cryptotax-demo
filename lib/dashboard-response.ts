import { NextRequest, NextResponse } from 'next/server'
import { db, client, initDb } from '@/lib/db'
import { transactions } from '@/lib/schema'
import { and, eq, gte, lt } from 'drizzle-orm'
import { computePnlSummary, computeCumulativePnl, compactCumulativePnlByDay, computeAssetBreakdown } from '@/lib/pnl'
import { requireUserOr401 } from '@/lib/api-auth'
import { fiscalYearBounds, parseFiscalYear } from '@/lib/tax-policy'
import { loadPersistedRewards } from '@/lib/persisted-rewards.mjs'

initDb()

type Stat = { count: number; totalPnl: number | null; totalNet: number | null }

function addStat(map: Map<string, Stat>, key: string, pnl: number | null, net: number | null) {
  const current = map.get(key) ?? { count: 0, totalPnl: null, totalNet: null }
  current.count++
  if (pnl != null) current.totalPnl = (current.totalPnl ?? 0) + pnl
  if (net != null) current.totalNet = (current.totalNet ?? 0) + net
  map.set(key, current)
}

export async function buildDashboardResponse(userId: number, year: number) {
  const user = { id: userId }
  const yearParam = String(year)
  const yearNumber = parseFiscalYear(yearParam)
  if (yearNumber == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  const { start: fromDate, endExclusive: toDate } = fiscalYearBounds(yearNumber)

  // One annual ledger read is already required for fiscal summary/chart. Derive
  // page stats from it: avoids extra SQL aggregate scans on cold Dashboard loads.
  const rewardsPromise = loadPersistedRewards(client, { userId: user.id, year: yearNumber })
  const [txs, spamRows] = await Promise.all([
    db.select().from(transactions).where(and(eq(transactions.userId, user.id), gte(transactions.date, fromDate), lt(transactions.date, toDate))),
    client.execute('SELECT symbol FROM spam_assets'),

  ])
  const typeMap = new Map<string, Stat>()
  const labelMap = new Map<string, Stat>()
  for (const tx of txs) {
    addStat(typeMap, tx.type, tx.pnlRealized, tx.netValue)
    addStat(labelMap, tx.label ?? '', null, tx.netValue)
  }
  const typeStats = [...typeMap].map(([type, stat]) => ({ type, ...stat }))
  const labelStats = [...labelMap].map(([label, stat]) => ({ label: label || null, count: stat.count, totalNet: stat.totalNet }))

  const spamSet = new Set(spamRows.rows.map(r => String(r[0])))
  const cleanTxs = txs.filter(t => !spamSet.has(t.receivedCurrency ?? '') && !spamSet.has(t.sentCurrency ?? ''))
  const summary = computePnlSummary(cleanTxs, yearNumber)
  const cumulativePnl = compactCumulativePnlByDay(computeCumulativePnl(cleanTxs))
  const assetBreakdown = computeAssetBreakdown(cleanTxs)
  const persistedRewards = await rewardsPromise
  // Default visible chart belongs to this SAME photo; day/all drilldowns remain
  // on demand. Unknown observation dates are cumulative points, not accrual curves.
  const months = new Map<string, typeof cleanTxs>()
  for (const tx of cleanTxs) {
    const month = tx.date.slice(0, 7)
    if (!months.has(month)) months.set(month, [])
    months.get(month)!.push(tx)
  }
  const extraRewards = new Map<string, number>()
  for (const source of persistedRewards.sources) {
    const month = `${yearNumber}-${String(source.month ?? new Date().getMonth() + 1).padStart(2, '0')}`
    if (!months.has(month)) months.set(month, [])
    extraRewards.set(month, (extraRewards.get(month) ?? 0) + source.amount)
  }
  let cumTrading = 0, cumRewards = 0
  const pnlHistory = [...months].sort(([a], [b]) => a.localeCompare(b)).map(([period, monthTxs]) => {
    const month = computePnlSummary(monthTxs, yearNumber).observed
    const pnl = month.pnlRealized
    const rewards = month.cashback + month.reward + month.lendingInterest + (extraRewards.get(period) ?? 0)
    cumTrading += pnl
    cumRewards += rewards
    return { period, pnl, rewards, cumulative: cumTrading, cumRewards, cumTotal: cumTrading + cumRewards }
  })

  return NextResponse.json({
    summary, persistedRewards, cumulativePnl, pnlHistory, assetBreakdown: assetBreakdown.slice(0, 20),
    typeStats, labelStats, totalTransactions: txs.length, year: String(yearNumber),
  }, { headers: { 'Cache-Control': 'private, no-cache' } })
}
