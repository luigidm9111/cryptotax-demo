import { NextRequest, NextResponse } from 'next/server'
import { initDb, client as baseClient } from '@/lib/db'
import { computeCostBasis } from '@/lib/cost-basis'
import type { CostBasis, TxLeg } from '@/lib/cost-basis'
import { getLivePrices } from '@/lib/live-prices'
import { isCurrentPortfolioDate, portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import { tenantReadClient } from '@/lib/tenant-read-client.mjs'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'
import { parseOptionalPositiveInteger } from '@/lib/request-params.mjs'
import { mergeCurrentBalanceRows } from '@/lib/current-balance-snapshots.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { CURRENT_BALANCE_TRANSACTIONS_CTE } from '@/lib/current-balance-transactions'

initDb()

export type PortfolioCalculationContext = {
  userId: number
  date: string
  basisMap?: Promise<Map<string, CostBasis>>
  scopes?: Map<string, PortfolioCalculationContext>
  lastPrices: Map<string, number>
  pendingLastPrices: Map<string, Promise<void>>
  livePrices: Map<string, number | undefined>
  pendingLivePrices: Map<string, Promise<void>>
}
export function createPortfolioCalculationContext(userId: number, date: string): PortfolioCalculationContext {
  return { userId, date, lastPrices: new Map(), pendingLastPrices: new Map(), livePrices: new Map(), pendingLivePrices: new Map() }
}

async function getCachedLivePrices(context: PortfolioCalculationContext, currencies: string[]) {
  const missing = [...new Set(currencies)].filter(currency => !context.livePrices.has(currency) && !context.pendingLivePrices.has(currency))
  if (missing.length) {
    const pending = getLivePrices(missing).then(prices => {
      for (const currency of missing) context.livePrices.set(currency, prices[currency])
    }).finally(() => { for (const currency of missing) context.pendingLivePrices.delete(currency) })
    for (const currency of missing) context.pendingLivePrices.set(currency, pending)
  }
  await Promise.all(currencies.map(currency => context.pendingLivePrices.get(currency)))
  return Object.fromEntries(currencies.flatMap(currency => {
    const price = context.livePrices.get(currency)
    return price === undefined ? [] : [[currency, price]]
  }))
}

async function getCachedLastPrices(client: ReturnType<typeof tenantReadClient>, context: PortfolioCalculationContext, currencies: string[], dateUb: string, basisWalletFilter: string) {
  const missing = [...new Set(currencies)].filter(currency => !context.lastPrices.has(currency) && !context.pendingLastPrices.has(currency))
  if (missing.length) {
    const pending = (async () => {
      const ph = missing.map(() => '?').join(',')
      const priceRows = (await client.execute({
        sql: `WITH ranked_prices AS (
                SELECT received_currency, received_value_eur / received_amount AS last_price,
                  ROW_NUMBER() OVER (PARTITION BY received_currency ORDER BY julianday(date) DESC,id DESC) AS price_rank
                FROM transactions
                WHERE received_currency IN (${ph}) AND received_amount > 0 AND received_value_eur > 0 AND julianday(date) <= julianday(?) ${basisWalletFilter}
                  AND source != 'manual_reconciliation'
              )
              SELECT received_currency,last_price FROM ranked_prices WHERE price_rank=1`,
        args: [...missing, dateUb],
      })).rows
      for (const currency of missing) context.lastPrices.set(currency, 0)
      for (const row of priceRows) context.lastPrices.set(String(row[0]), Number(row[1] ?? 0))
    })().finally(() => { for (const currency of missing) context.pendingLastPrices.delete(currency) })
    for (const currency of missing) context.pendingLastPrices.set(currency, pending)
  }
  await Promise.all(currencies.map(currency => context.pendingLastPrices.get(currency)))
  return Object.fromEntries(currencies.map(currency => [currency, context.lastPrices.get(currency) ?? 0]))
}

export async function buildPortfolioResponse(userId: number, searchParams: URLSearchParams, calculationContext?: PortfolioCalculationContext) {
  const client = tenantReadClient(baseClient, userId)
  const date = searchParams.get('date') ?? portfolioTodayRome()
  if (calculationContext && (calculationContext.userId !== userId || calculationContext.date !== date)) {
    throw new Error('Portfolio calculation context must match tenant and exact date')
  }
  let context = calculationContext ?? createPortfolioCalculationContext(userId, date)
  // Upper bound inclusivo di tutto il giorno: le tx con timestamp 'YYYY-MM-DDT..'
  // (es. riconciliazioni datate 'T00:00:00.000Z') altrimenti sarebbero escluse da
  // `date <= 'YYYY-MM-DD'` per confronto stringa. Include sempre fino all'ultima tx del giorno.
  const dateUb = date.length === 10 ? date + 'T23:59:59.999Z' : date
  const walletIdRaw = searchParams.get('wallet_id')
  const parsedWalletId = parseOptionalPositiveInteger(walletIdRaw)
  if (parsedWalletId === undefined) {
    return NextResponse.json({ error: 'wallet_id non valido' }, { status: 400 })
  }
  const walletId = parsedWalletId === null ? null : String(parsedWalletId)
  const logicalMembers=walletId?await ownedLogicalMembers(baseClient,userId,Number(walletId)):null
  if (walletId && !(await client.execute({ sql: 'SELECT id FROM wallets WHERE id=?', args: [Number(walletId)] })).rows.length) {
    return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
  }
  const canonicalWalletId = walletId ? Number((await client.execute({
    sql: `SELECT COALESCE(MIN(candidate.id), selected.id)
          FROM wallets selected
          LEFT JOIN wallets candidate ON lower(selected.type) = 'onchain'
            AND lower(candidate.type) = 'onchain'
            AND (candidate.archived IS NULL OR candidate.archived = 0)
            AND selected.address IS NOT NULL
            AND lower(candidate.chain) = lower(selected.chain)
            AND lower(candidate.address) = lower(selected.address)
          WHERE selected.id = ?`,
    args: [Number(walletId)],
  })).rows[0]?.[0] ?? Number(walletId)) : null
  const includeSpam = searchParams.get('includeSpam') === '1'
  const isCurrentDate = isCurrentPortfolioDate(date)
  const balanceTransactionTable = isCurrentDate ? 'current_balance_transactions' : 'deduplicated_wallet_transactions'
  const liveCurrentFilter = isCurrentDate
    ? `AND EXISTS (
         SELECT 1 FROM wallets active_current_wallet
         WHERE active_current_wallet.id = t.wallet_id
           AND (active_current_wallet.archived IS NULL OR active_current_wallet.archived = 0)
       )
       AND NOT EXISTS (
         SELECT 1 FROM wallets tx_wallet
         JOIN wallets source_wallet ON (
           source_wallet.id = tx_wallet.id
           OR (
             lower(source_wallet.type) = 'onchain'
             AND lower(tx_wallet.type) = 'onchain'
             AND source_wallet.address IS NOT NULL
             AND lower(source_wallet.chain) = lower(tx_wallet.chain)
             AND lower(source_wallet.address) = lower(tx_wallet.address)
           )
         )
         WHERE tx_wallet.id = t.wallet_id
           AND (source_wallet.archived IS NULL OR source_wallet.archived = 0)
           AND (lower(source_wallet.type) != 'onchain' OR source_wallet.id = (
             SELECT MIN(canonical.id) FROM wallets canonical
             WHERE lower(canonical.type) = 'onchain'
               AND (canonical.archived IS NULL OR canonical.archived = 0)
               AND lower(canonical.chain) = lower(source_wallet.chain)
               AND lower(canonical.address) = lower(source_wallet.address)
           ))
           AND (
             lower(source_wallet.type) IN ('onchain', 'custodial_partial')
             OR (
               source_wallet.balance_eur_override IS NOT NULL
               AND NOT (lower(source_wallet.chain) IN ('nexo', 'nexo_pro')
                        AND lower(source_wallet.type) = 'exchange')
             )
             OR EXISTS (
               SELECT 1 FROM wallets override_wallet
               WHERE lower(source_wallet.type) = 'onchain' AND lower(override_wallet.type) = 'onchain'
                 AND lower(override_wallet.chain) = lower(source_wallet.chain)
                 AND lower(override_wallet.address) = lower(source_wallet.address)
                 AND override_wallet.balance_eur_override IS NOT NULL
             )
           )
       )`
    : ''

  const memberIds=logicalMembers?.ids??[]
  const selectedWalletIds=walletId?`(${memberIds.join(',')||'NULL'})`:null
  const walletFilter = selectedWalletIds
    ? `AND t.wallet_id IN ${selectedWalletIds} ${liveCurrentFilter}`
    : liveCurrentFilter
  const selectedTransactionWalletFilter = selectedWalletIds ? `AND t.wallet_id IN ${selectedWalletIds}` : ''
  const basisWalletFilter = selectedWalletIds ? `AND wallet_id IN ${selectedWalletIds}` : ''
  if (calculationContext && selectedWalletIds) {
    calculationContext.scopes ??= new Map()
    let scoped = calculationContext.scopes.get(selectedWalletIds)
    if (!scoped) {
      scoped = { ...createPortfolioCalculationContext(userId, date), livePrices: calculationContext.livePrices, pendingLivePrices: calculationContext.pendingLivePrices }
      calculationContext.scopes.set(selectedWalletIds, scoped)
    }
    context = scoped
  }

  const spamFilter = includeSpam ? '' : `AND currency NOT IN (SELECT symbol FROM spam_assets)`

  // Holdings = net quantity per currency at the given date
  let rows = (await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, ${CURRENT_BALANCE_TRANSACTIONS_CTE}
    SELECT currency, ROUND(SUM(qty), 8) as net_qty, ROUND(SUM(eur), 2) as net_eur
    FROM (
      SELECT received_currency AS currency,
             SUM(received_amount) AS qty,
             SUM(COALESCE(received_value_eur, 0)) AS eur
      FROM ${balanceTransactionTable} t
      WHERE julianday(t.date) <= julianday(?) ${walletFilter}
        AND t.wallet_id IS NOT NULL
        AND t.received_currency IS NOT NULL
        AND t.received_amount > 0
        AND NOT (t.source = 'onchain_snapshot' AND EXISTS (
          SELECT 1 FROM transactions synced
          WHERE synced.wallet_id = t.wallet_id
            AND synced.source LIKE '%_sync'
            AND (julianday(synced.date)<julianday(t.date) OR (julianday(synced.date)=julianday(t.date) AND synced.id<=t.id))
        ))
        AND NOT (COALESCE(label,'')='loan' AND received_currency IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON','EURE','DAI','SDAI','USDC','USDT','EURC','USDX','EURX'))
      GROUP BY received_currency

      UNION ALL

      SELECT sent_currency AS currency,
             -SUM(sent_amount) AS qty,
             -SUM(COALESCE(sent_value_eur, 0)) AS eur
      FROM ${balanceTransactionTable} t
      WHERE julianday(t.date) <= julianday(?) ${walletFilter}
        AND t.wallet_id IS NOT NULL
        AND t.sent_currency IS NOT NULL
        AND t.sent_amount > 0
        AND NOT (COALESCE(label,'') IN ('loan_repayment','loan_fee') AND sent_currency IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON','EURE','DAI','SDAI','USDC','USDT','EURC','USDX','EURX'))
      GROUP BY sent_currency
    ) x
    GROUP BY currency
    HAVING net_qty > 0.000001 ${spamFilter}
      AND currency NOT IN ('EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON')
    ORDER BY net_eur DESC`,
    args: [dateUb, dateUb],
  })).rows

  if (isCurrentDate) {
    const selectedWallet = selectedWalletIds ? `AND w.id IN ${selectedWalletIds} AND ? IS NOT NULL` : ''
    const snapshotRows = (await client.execute({
      sql: `WITH latest AS (
        SELECT w.id AS wallet_id,
               (SELECT s.id FROM wallet_balance_snapshots s
                WHERE s.wallet_id = w.id AND s.currency = '__TOTAL__'
                  AND datetime(s.fetched_at) >= datetime('now', '-24 hours')
                ORDER BY datetime(s.fetched_at) DESC, s.id DESC LIMIT 1) AS marker_id
        FROM wallets w
        WHERE lower(w.type) = 'onchain'
          AND w.balance_eur_override IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM wallets override_wallet
            WHERE lower(override_wallet.type) = 'onchain'
              AND lower(override_wallet.chain) = lower(w.chain)
              AND lower(override_wallet.address) = lower(w.address)
              AND override_wallet.balance_eur_override IS NOT NULL
          )
          AND (w.archived IS NULL OR w.archived = 0)
          AND NOT EXISTS (
            SELECT 1 FROM wallets canonical
            WHERE lower(canonical.type) = 'onchain'
              AND (canonical.archived IS NULL OR canonical.archived = 0)
              AND lower(canonical.chain) = lower(w.chain)
              AND lower(canonical.address) = lower(w.address)
              AND canonical.id < w.id
          )
          ${selectedWallet}
      )
      SELECT s.currency, ROUND(SUM(s.amount), 8), ROUND(SUM(COALESCE(s.value_eur, 0)), 8), 1 AS authoritative
      FROM latest l
      JOIN wallet_balance_snapshots marker ON marker.id = l.marker_id AND marker.value_eur IS NOT NULL
      JOIN wallet_balance_snapshots s ON s.wallet_id = l.wallet_id AND s.fetched_at = marker.fetched_at
      WHERE s.currency NOT IN ('__TOTAL__', '__UNPRICED__')
      GROUP BY s.currency
      HAVING ABS(SUM(s.amount)) > 0.000001
    `,
      args: canonicalWalletId ? [canonicalWalletId] : [],
    })).rows
    rows = [...rows, ...snapshotRows]
  }

  // Batch: last known price per currency in ONE query (fix N+1)
  const currencies = [...new Set(rows.map(r => r[0] as string))]
  const livePrices = isCurrentDate ? await getCachedLivePrices(context, currencies) : {}
  const lastPriceMap = currencies.length ? await getCachedLastPrices(client, context, currencies, dateUb, basisWalletFilter) : {}

  // Cost basis robusto: media mobile cronologica GLOBALE (tutti i wallet, fino a date).
  // Sostituisce il vecchio netEur (Σrecv−Σsent) che si corrompe con vendite/transfer.
  // Globale di proposito: i transfer tra wallet propri devono essere visti insieme.
  let basisMapPromise = context.basisMap
  if (!basisMapPromise) {
    basisMapPromise = (async () => {
      const basisRows = (await client.execute({
        sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
              SELECT type, label, source, sent_currency, sent_amount, sent_value_eur,
                     received_currency, received_amount, received_value_eur
              FROM deduplicated_wallet_transactions
              WHERE julianday(date) <= julianday(?) AND wallet_id IS NOT NULL ${basisWalletFilter}
              ORDER BY julianday(date) ASC, id ASC`,
        args: [dateUb],
      })).rows
      const legs: TxLeg[] = basisRows.map(r => ({
        type: r[0] as string | null,
        label: r[1] as string | null,
        source: r[2] as string | null,
        sentCurrency: r[3] as string | null,
        sentAmount: r[4] as number | null,
        sentValueEur: r[5] as number | null,
        receivedCurrency: r[6] as string | null,
        receivedAmount: r[7] as number | null,
        receivedValueEur: r[8] as number | null,
      }))
      return computeCostBasis(legs)
    })()
    context.basisMap = basisMapPromise
  }
  const basisMap = await basisMapPromise

  const STABLE_EUR = new Set(['EUR','EURE','EURe','EURX','EURC','USDX','USDS','XDAI','DAI','CEUR','CEURC','EURS','WEEUR','weEUR','WEUR','AEUR'])
  const STABLE_USD = new Set(['USD','USDC','USDT','USDC.E','USDCE','P1USD','USDT0','USDG'])
  const FIAT = new Set(['EUR','USD','GBP','CHF','JPY','CAD','AUD','PLN','CZK','HUF','RON'])

  const mergedCurrentRows = mergeCurrentBalanceRows(rows.map(r => ({
    currency: String(r[0]),
    qty: Number(r[1] ?? 0),
    netEur: Number(r[2] ?? 0),
    authoritative: Boolean(r[3]),
  })), (currency: string) => {
    const dbPrice = lastPriceMap[currency] ?? 0
    return isCurrentDate && livePrices[currency] !== undefined ? livePrices[currency]
      : dbPrice > 0 ? dbPrice
      : STABLE_EUR.has(currency) ? 1.0
      : STABLE_USD.has(currency) ? 0.92
      : 0
  })

  // AUSD is Wirex's USD-pegged Animus token only when every source leg proves
  // the canonical importer/chain identity; never infer stable status from ticker alone.
  const verifiedWirexAusd = currencies.includes('AUSD') && Number((await client.execute({
    sql: `SELECT CASE WHEN COUNT(*)>0 AND SUM(CASE WHEN w.chain='wirex_arc' AND t.source='arc_sync' THEN 0 ELSE 1 END)=0 THEN 1 ELSE 0 END
      FROM transactions t JOIN wallets w ON w.id=t.wallet_id
      WHERE (t.received_currency='AUSD' OR t.sent_currency='AUSD') ${selectedTransactionWalletFilter}`,
    args: [],
  })).rows[0][0]) === 1

  let holdings = mergedCurrentRows.map(row => {
    const { currency, qty, lastPrice, valueEur } = row
    const isStable = STABLE_EUR.has(currency) || STABLE_USD.has(currency)
    // costBasisEur = costo medio (media mobile) × qty detenuta.
    // Uso avgCost×qty (non il pool grezzo) per allinearmi alla qty del holdings query.
    // Stablecoin: cost basis = valore di mercato (pegged) — il pool media-mobile si gonfia
    // con l'alto churn (avgCost assurdo), ma per definizione una stable non ha PnL latente.
    // Se il motore non trova un costo storico affidabile (pool azzerato/negativo — gap
    // di dati storici), costBasisEur=0 → il frontend lo esclude dall'unrealized invece
    // di mostrare un numero fabbricato.
    const cb = basisMap.get(currency)
    const documentedQty = Math.max(0, Math.min(qty, cb?.qty ?? 0))
    const costBasisEur = isStable
      ? documentedQty * (lastPrice || 0)
      : cb && cb.avgCost > 0 ? cb.avgCost * documentedQty : 0
    return { currency, qty, lastPrice, valueEur, costBasisEur, isSpam: false, ...(currency === 'AUSD' && verifiedWirexAusd ? { unrealizedExcluded: true } : {}), priceFresh: isCurrentDate && livePrices[currency] !== undefined }
  })


  const withValue = holdings
    .filter(h => Math.abs(h.qty) > 0.000001 && (!isCurrentDate || !FIAT.has(h.currency)))
    .sort((a, b) => b.valueEur - a.valueEur)

  let totalEur = withValue.reduce((s, h) => s + h.valueEur, 0)

  if (isCurrentDate) {
    const selectedWallet = selectedWalletIds ? `AND w.id IN ${selectedWalletIds} AND ? IS NOT NULL` : ''
    const overrideRow = (await client.execute({
      sql: `SELECT COALESCE(SUM(COALESCE(
                    w.balance_eur_override,
                    (SELECT duplicate.balance_eur_override FROM wallets duplicate
                     WHERE lower(w.type) = 'onchain' AND lower(duplicate.type) = 'onchain'
                       AND lower(duplicate.chain) = lower(w.chain)
                       AND lower(duplicate.address) = lower(w.address)
                       AND duplicate.balance_eur_override IS NOT NULL
                     ORDER BY duplicate.id DESC LIMIT 1)
                  )), 0)
            FROM wallets w
            WHERE COALESCE(
                    w.balance_eur_override,
                    (SELECT duplicate.balance_eur_override FROM wallets duplicate
                     WHERE lower(w.type) = 'onchain' AND lower(duplicate.type) = 'onchain'
                       AND lower(duplicate.chain) = lower(w.chain)
                       AND lower(duplicate.address) = lower(w.address)
                       AND duplicate.balance_eur_override IS NOT NULL
                     ORDER BY duplicate.id DESC LIMIT 1)
                  ) IS NOT NULL
              AND lower(w.type) IN ('onchain', 'custodial_partial')
              AND (w.archived IS NULL OR w.archived = 0) ${selectedWallet}
              AND NOT EXISTS (
                SELECT 1 FROM wallets canonical
                WHERE lower(w.type) = 'onchain' AND lower(canonical.type) = 'onchain'
                  AND (canonical.archived IS NULL OR canonical.archived = 0)
                  AND lower(canonical.chain) = lower(w.chain)
                  AND lower(canonical.address) = lower(w.address)
                  AND canonical.id < w.id
              )`,
      args: canonicalWalletId ? [canonicalWalletId] : [],
    })).rows[0]
    totalEur += Number(overrideRow?.[0] ?? 0)
  }

  const importFallbackWallets: string[] = []
  let unavailableWallets: string[] = []
  let valuationIncompleteWallets: string[] = []
  if (isCurrentDate) {
      const selectedWallet = selectedWalletIds ? `AND w.id IN ${selectedWalletIds} AND ? IS NOT NULL` : ''
      // A materially-positive wallet whose live source fails must stay red; a
      // dust-only wallet (last known good total below DUST_EUR) that loses its
      // provider is immaterial and must not spam "Saldo non disponibile".
      const unavailableRows = (await client.execute({
        sql: `WITH last_good AS (
                SELECT s2.wallet_id AS wallet_id, s2.value_eur AS value_eur,
                  ROW_NUMBER() OVER (PARTITION BY s2.wallet_id ORDER BY s2.id DESC) AS rank_good
                FROM wallet_balance_snapshots s2
                WHERE s2.currency = '__TOTAL__' AND s2.value_eur IS NOT NULL
              )
              SELECT w.name FROM wallets w
              LEFT JOIN last_good lg ON lg.wallet_id = w.id AND lg.rank_good = 1
              WHERE (w.archived IS NULL OR w.archived = 0) ${selectedWallet}
                AND (
                  lower(w.type) IN ('onchain', 'custodial_partial')
                  AND w.balance_eur_override IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM wallets override_wallet
                    WHERE lower(w.type) = 'onchain' AND lower(override_wallet.type) = 'onchain'
                      AND lower(override_wallet.chain) = lower(w.chain)
                      AND lower(override_wallet.address) = lower(w.address)
                      AND override_wallet.balance_eur_override IS NOT NULL
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM wallet_balance_snapshots marker
                    WHERE marker.id = (
                      SELECT latest.id FROM wallet_balance_snapshots latest
                      WHERE latest.wallet_id = w.id AND latest.currency = '__TOTAL__'
                        AND datetime(latest.fetched_at) >= datetime('now', '-24 hours')
                      ORDER BY datetime(latest.fetched_at) DESC, latest.id DESC LIMIT 1
                    ) AND marker.value_eur IS NOT NULL
                  )
                  AND COALESCE(lg.value_eur, 0) >= 5
                )`,
        args: canonicalWalletId ? [canonicalWalletId] : [],
      })).rows
      unavailableWallets = unavailableRows.map(row => String(row[0]))

    const valuationRows = (await client.execute({
      sql: `SELECT w.name FROM wallets w
            JOIN wallet_balance_snapshots marker ON marker.id = (
              SELECT latest.id FROM wallet_balance_snapshots latest
              WHERE latest.wallet_id = w.id AND latest.currency = '__TOTAL__'
                AND datetime(latest.fetched_at) >= datetime('now', '-24 hours')
              ORDER BY datetime(latest.fetched_at) DESC, latest.id DESC LIMIT 1
            )
            WHERE lower(w.type) = 'onchain'
              AND (w.archived IS NULL OR w.archived = 0) ${selectedWallet}
              AND NOT EXISTS (
                SELECT 1 FROM wallets override_wallet
                WHERE lower(override_wallet.type) = 'onchain'
                  AND lower(override_wallet.chain) = lower(w.chain)
                  AND lower(override_wallet.address) = lower(w.address)
                  AND override_wallet.balance_eur_override IS NOT NULL
              )
              AND EXISTS (
                SELECT 1 FROM wallet_balance_snapshots unpriced
                WHERE unpriced.wallet_id = w.id
                  AND unpriced.currency = '__UNPRICED__'
                  AND unpriced.fetched_at = marker.fetched_at
                  AND unpriced.amount > 0
              )`,
      args: canonicalWalletId ? [canonicalWalletId] : [],
    })).rows
    valuationIncompleteWallets = valuationRows.map(row => String(row[0]))
  }

  return NextResponse.json(
    {
      date,
      holdings: withValue,
      totalEur: Math.round(totalEur * 100) / 100,
      balanceIncomplete: unavailableWallets.length > 0,
      unavailableWallets,
      importFallbackWallets,
      valuationIncomplete: valuationIncompleteWallets.length > 0,
      valuationIncompleteWallets,
    },
    { headers: { 'Cache-Control': 'private, no-cache' } }
  )
}
