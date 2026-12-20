/**
 * Shared transfer-matching logic.
 * Used by: sync route (post-sync auto-match) and transfer-match API (bulk run).
 */
import { client } from '@/lib/db'
import { shouldAutoApply } from '@/lib/transfer-match-policy.mjs'
import { applyTransferPair } from '@/lib/transfer-match-write.mjs'

export interface TransferMatch {
  sendId: number; recvId: number; userId: number; currency: string; recvCurrency: string
  sendType: string; recvType: string; sendEur: number | null; recvEur: number | null
  sendDate: string; sendAmount: number; sendWalletId: number | null; sendWallet: string
  recvDate: string; recvAmount: number; recvWalletId: number | null; recvWallet: string
  deltaSecs: number; diffPct: number
  confidence: 'high' | 'medium' | 'low' | 'bridge'
  sendSource: string; recvSource: string
  crossCurrency: boolean  // true when send/recv currencies differ (bridge alias match)
  delayedSettlement: boolean // EtherFi WEEUR redemption settled as EURC (up to 72h)
}

/**
 * Known cross-chain / wrapped token equivalencies for bridge detection.
 * Normalise both sides to canonical symbol before amount matching.
 * Amounts for wrapped tokens are always 1:1 (WETH, USDC.e, USDbC etc.)
 */
const CURRENCY_ALIASES: Record<string, string> = {
  // ETH wrapped/staked
  'WETH': 'ETH', 'CBETH': 'ETH', 'STETH': 'ETH', 'WSTETH': 'ETH',
  // BTC wrapped
  'WBTC': 'BTC', 'CBBTC': 'BTC',
  // USDC bridged variants
  'USDC.E': 'USDC', 'USDCE': 'USDC', 'USDC.B': 'USDC', 'USDCB': 'USDC', 'USDBC': 'USDC', 'USDbC': 'USDC',
  // USDT bridged
  'USDT.E': 'USDT', 'USDTE': 'USDT',
  // DAI bridged
  'DAI.E': 'DAI', 'DAIE': 'DAI', 'WXDAI': 'DAI',
  // MATIC/POL
  'POL': 'MATIC',
  // EtherFi settlement: a WEEUR redemption may settle back as EURC up to 3 days later.
  'WEEUR': 'EUR_STABLE', 'WEUR': 'EUR_STABLE', 'EURC': 'EUR_STABLE',
}

function normCur(cur: string): string {
  const u = cur.toUpperCase()
  return CURRENCY_ALIASES[u] ?? u
}

/**
 * Find candidate transfer matches from the DB.
 * @param walletId  If provided, only return matches where at least one side is this wallet.
 * @param cutoffDays How many days back to look (default 730 = 2 years).
 */
export async function findTransferMatches(
  walletId: number | undefined,
  cutoffDays: number,
  userId: number,
): Promise<TransferMatch[]> {
  const cutoff = new Date(Date.now() - cutoffDays * 86400_000).toISOString().slice(0, 10)

  const [sendRows, recvRows] = await Promise.all([
    client.execute({
      sql: `SELECT t.id, t.date, t.sent_currency, t.sent_amount, t.wallet_id,
                   COALESCE(w.name,'?') AS wname, t.type, t.source, t.sent_value_eur
            FROM transactions t LEFT JOIN wallets w ON w.id = t.wallet_id AND w.user_id = t.user_id
            WHERE t.sent_currency IS NOT NULL AND t.sent_amount > 0 AND t.date >= ?
              AND t.type IN ('crypto_withdrawal','sell')
              AND t.user_id = ?
              AND (
                COALESCE(t.label,'') NOT IN ('transfer','exchange','fix_balance','assimilation','cost','to_pool','dismissed')
                OR (t.label='to_pool' AND UPPER(t.sent_currency) IN ('WEEUR','WEUR'))
              )
              AND (t.received_currency IS NULL OR t.received_currency = t.sent_currency)
            ORDER BY t.date`,
      args: [cutoff, userId],
    }),
    client.execute({
      sql: `SELECT t.id, t.date, t.received_currency, t.received_amount, t.wallet_id,
                   COALESCE(w.name,'?') AS wname, t.type, t.source, t.received_value_eur
            FROM transactions t LEFT JOIN wallets w ON w.id = t.wallet_id AND w.user_id = t.user_id
            WHERE t.received_currency IS NOT NULL AND t.received_amount > 0 AND t.date >= ?
              AND t.type IN ('crypto_deposit','buy')
              AND t.user_id = ?
              AND (
                COALESCE(t.label,'') NOT IN ('transfer','exchange','fix_balance','assimilation','cost','to_pool','dismissed')
                OR (t.label='to_pool' AND UPPER(t.received_currency) = 'EURC')
              )
              AND (t.sent_currency IS NULL OR t.sent_currency = t.received_currency)
            ORDER BY t.date`,
      args: [cutoff, userId],
    }),
  ])

  // Group recvs by NORMALISED currency for O(n) lookup (handles WETH≡ETH, USDC.e≡USDC etc.)
  const recvByCur = new Map<string, typeof recvRows.rows>()
  for (const r of recvRows.rows) {
    const cur = normCur(r[2] as string)
    if (!recvByCur.has(cur)) recvByCur.set(cur, [])
    recvByCur.get(cur)!.push(r)
  }

  const usedSend = new Set<number>()
  const usedRecv = new Set<number>()
  const matches: TransferMatch[] = []

  for (const s of sendRows.rows) {
    const sendId = Number(s[0])
    if (usedSend.has(sendId)) continue
    const currency = s[2] as string
    const normCurrency = normCur(currency)
    const sendAmount = Number(s[3])
    const sendTs = new Date(s[1] as string).getTime()
    const sendWalletId = s[4] ? Number(s[4]) : null

    const candidates = recvByCur.get(normCurrency) ?? []
    for (const r of candidates) {
      const recvId = Number(r[0])
      if (usedRecv.has(recvId)) continue
      const recvAmount = Number(r[3])
      const recvTs = new Date(r[1] as string).getTime()
      const recvWalletId = r[4] ? Number(r[4]) : null

      const recvCurrency = r[2] as string
      // Wrapped/bridged aliases represent the same economic token and must stay transfers.
      const crossCurrency = normCurrency !== normCur(recvCurrency)
      const isWeeurEurc = new Set([currency.toUpperCase(), recvCurrency.toUpperCase()]).size === 2
        && [currency, recvCurrency].every(c => ['WEEUR', 'WEUR', 'EURC'].includes(c.toUpperCase()))
      const involvesEtherfi = /etherfi/i.test(String(s[5])) || /etherfi/i.test(String(r[5]))
      const involvesRebind = /rebind/i.test(String(s[5])) || /rebind/i.test(String(r[5]))

      // Most transfers must move between wallet rows. WEEUR redemptions settle as EURC
      // back into the same EtherFi wallet, so allow only that narrow settlement pattern.
      if (sendWalletId === null && recvWalletId === null) continue
      const delayedSettlement = isWeeurEurc && involvesEtherfi && (sendWalletId === recvWalletId || involvesRebind)
      if (sendWalletId !== null && recvWalletId !== null && sendWalletId === recvWalletId && !delayedSettlement) continue

      // Sync-scoped matching must never mutate pairs unrelated to the wallet being synced.
      if (walletId !== undefined && sendWalletId !== walletId && recvWalletId !== walletId) continue

      const deltaSecs = Math.abs(recvTs - sendTs) / 1000
      if (deltaSecs > (delayedSettlement ? 3 * 86_400 : 86_400)) continue

      const diffPct = Math.abs(sendAmount - recvAmount) / sendAmount * 100

      const sendSrc = s[7] as string
      const recvSrc = r[7] as string
      const bothOnChain = sendSrc.endsWith('_sync') && recvSrc.endsWith('_sync')

      // Bridge-like: both on-chain, short window (≤2h), fee up to 5%
      const isBridgeLike = diffPct <= 5 && deltaSecs <= 7_200 && bothOnChain
      // EtherFi WEEUR redemption can settle EURC including accrued yield; observed delta ~1.01%.
      const isDelayedSettlement = delayedSettlement && bothOnChain && diffPct <= 2

      // Cross-currency bridges are normally proposed for review. EtherFi WEEUR→EURC
      // settlement is a documented 1:1 EUR redemption and can be auto-classified.
      if (crossCurrency && !isBridgeLike && !isDelayedSettlement) continue
      if (diffPct > 2 && !isBridgeLike) continue
      if (diffPct > 5) continue

      usedSend.add(sendId)
      usedRecv.add(recvId)

      const confidence: 'high' | 'medium' | 'low' | 'bridge' =
        !crossCurrency && diffPct < 0.01 && deltaSecs < 3600  ? 'high'   :
        !crossCurrency && diffPct < 1    && deltaSecs < 14400 ? 'medium' :
        (isBridgeLike || isDelayedSettlement)                 ? 'bridge' : 'low'

      matches.push({
        sendId, recvId, userId, currency, recvCurrency,
        sendDate: s[1] as string, sendAmount, sendWalletId,
        sendWallet: s[5] as string, sendType: s[6] as string, sendEur: s[8] != null ? Number(s[8]) : null,
        recvDate: r[1] as string, recvAmount, recvWalletId,
        recvWallet: r[5] as string, recvType: r[6] as string, recvEur: r[8] != null ? Number(r[8]) : null,
        deltaSecs: Math.round(deltaSecs),
        diffPct: Math.round(diffPct * 100) / 100,
        confidence,
        sendSource: s[7] as string,
        recvSource: r[7] as string,
        crossCurrency,
        delayedSettlement: isDelayedSettlement,
      })
      break
    }
  }

  const confRank = (c: string) => c === 'high' ? 0 : c === 'medium' ? 1 : c === 'bridge' ? 2 : 3
  return matches.sort((a, b) => confRank(a.confidence) - confRank(b.confidence) || a.deltaSecs - b.deltaSecs)
}

/**
 * Apply a single transfer match: mark both sides as transfer, cross-link wallet names.
 */
export async function applyMatch(m: TransferMatch): Promise<void> {
  await applyTransferPair(client, m)
}

/**
 * Auto-apply matches that meet the confidence threshold.
 *
 * Criteria for safe auto-apply:
 *   - 'high':   diffPct < 0.01 AND deltaSecs < 3600  → always safe
 *   - 'medium': diffPct < 1    AND deltaSecs < 14400 → safe if at least one side is on-chain (etherscan_sync)
 *   - 'bridge': diffPct ≤ 5    AND deltaSecs ≤ 7200  AND both on-chain → bridge transfer (non-taxable)
 *   - 'low':    never auto-apply
 *
 * Returns number of matches applied.
 */
export async function autoApplyMatches(
  matches: TransferMatch[],
  opts: { includeOnChainMedium?: boolean; includeBridge?: boolean } = {},
): Promise<number> {
  let applied = 0
  for (const m of matches) {
    if (!shouldAutoApply(m, opts)) continue
    try {
      await applyMatch(m)
      applied++
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message.includes('stale') || message.includes('changed concurrently')) continue
      throw error
    }
  }
  return applied
}
