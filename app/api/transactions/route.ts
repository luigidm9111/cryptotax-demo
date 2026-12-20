import { NextRequest, NextResponse } from 'next/server'
import { db, initDb, client } from '@/lib/db'
import { transactions } from '@/lib/schema'
import { and, asc, desc, eq, gte, lte, like, or, sql, inArray } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'
import { upsertKoinlyAuthoritativeAnchors, applyKoinlyAuthoritativeLabels } from '@/lib/koinly-authoritative-labels.mjs'
import { registerDerivedBuilder } from '@/lib/derived-response'
import { derivedIdentity } from '@/lib/precompute-identity.mjs'
import { requestVariant, readOutput } from '@/lib/precompute-store.mjs'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'

registerDerivedBuilder('tx-columns', async (_req, userId) => {
  const running = await getRunningPnl(userId)
  const anomalies = await getAnomalies(userId)
  const columns = [...running].map(([id, values]) => ({ id, total: values.total, year: values.year, anomaly: anomalies.has(id) }))
  return NextResponse.json({ columns })
})

initDb()

// Running PnL (storico + annuale) per pagina via SQLite window function
async function getRunningPnl(userId: number): Promise<Map<number, { total: number; year: number }>> {
  const rows = (await client.execute({
    sql: `SELECT id,
        ROUND(SUM(
          COALESCE(pnl_realized, 0) +
          CASE WHEN label IN ('cashback','reward','lending_interest')
               THEN COALESCE(net_value, 0) ELSE 0 END
        ) OVER (PARTITION BY wallet_id ORDER BY julianday(date) ASC, id ASC ROWS UNBOUNDED PRECEDING), 2) AS running_pnl,
        ROUND(SUM(
          COALESCE(pnl_realized, 0) +
          CASE WHEN label IN ('cashback','reward','lending_interest')
               THEN COALESCE(net_value, 0) ELSE 0 END
        ) OVER (PARTITION BY wallet_id, strftime('%Y', date) ORDER BY julianday(date) ASC, id ASC ROWS UNBOUNDED PRECEDING), 2) AS running_pnl_year
      FROM transactions
      WHERE user_id=? AND (wallet_id IS NULL OR EXISTS (SELECT 1 FROM wallets w WHERE w.id=transactions.wallet_id AND w.user_id=?))
    `,
    args: [userId, userId],
  })).rows
  return new Map(rows.map(r => [Number(r[0]), { total: Number(r[1]), year: Number(r[2]) }]))
}

// Anomaly: compute each owned wallet/currency history once, with net legs per tx.
async function getAnomalies(userId: number): Promise<Set<number>> {
  const rows = (await client.execute({
    sql: `WITH owned_transactions AS MATERIALIZED (
        SELECT t.id,t.user_id,t.wallet_id,t.date,t.type,t.received_currency,t.received_amount,t.sent_currency,t.sent_amount
        FROM transactions t JOIN wallets w ON w.id=t.wallet_id AND w.user_id=?
        WHERE t.user_id=?
      ),
      candidates AS (
        SELECT id,user_id,wallet_id,date,sent_currency FROM owned_transactions
        WHERE sent_currency IS NOT NULL AND type IN ('exchange','sell','crypto_withdrawal')
      ),
      balance_legs AS (
        SELECT user_id,wallet_id,id,date,received_currency AS currency,
          COALESCE(received_amount,0)-CASE WHEN sent_currency=received_currency THEN COALESCE(sent_amount,0) ELSE 0 END AS delta
        FROM owned_transactions WHERE received_currency IS NOT NULL
        UNION ALL
        SELECT user_id,wallet_id,id,date,sent_currency AS currency,-COALESCE(sent_amount,0) AS delta
        FROM owned_transactions
        WHERE sent_currency IS NOT NULL AND (received_currency IS NULL OR sent_currency<>received_currency)
      ),
      balance_history AS (
        SELECT id,user_id,wallet_id,currency,
          SUM(delta) OVER (PARTITION BY user_id,wallet_id,currency ORDER BY julianday(date),id ROWS UNBOUNDED PRECEDING) AS running_balance
        FROM balance_legs WHERE julianday(date) IS NOT NULL
      )
      SELECT c.id FROM candidates c
      JOIN balance_history b ON b.id=c.id AND b.user_id=c.user_id AND b.wallet_id=c.wallet_id AND b.currency=c.sent_currency
      WHERE b.running_balance<0`,
    args: [userId,userId],
  })).rows
  return new Set(rows.map(r => Number(r[0])))
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (user instanceof NextResponse) return user
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const p = req.nextUrl.searchParams
  // Validazione robusta di paginazione: interi positivi con tetto, fallback di default
  const MAX_LIMIT = 500
  const toPositiveInt = (raw: string | null, fallback: number, max: number): number => {
    const n = Number.parseInt(raw ?? '', 10)
    if (Number.isNaN(n) || n < 1) return fallback
    return Math.min(n, max)
  }
  const page = toPositiveInt(p.get('page'), 1, 1_000_000)
  const limit = toPositiveInt(p.get('limit'), 50, MAX_LIMIT)
  // Support both offset param (direct) and page-based
  const offsetParam = p.get('offset')
  const offset = offsetParam != null ? Math.max(0, Number.parseInt(offsetParam, 10) || 0) : (page - 1) * limit

  const conditions = []
  conditions.push(eq(transactions.userId, user.id))
  conditions.push(sql`(${transactions.walletId} IS NULL OR EXISTS (SELECT 1 FROM wallets w WHERE w.id=${transactions.walletId} AND w.user_id=${user.id}))`)
  // Support comma-separated multi-value for type, label, wallet_id
  if (p.get('type')) {
    const types = p.get('type')!.split(',').map(s => s.trim()).filter(Boolean)
    conditions.push(types.length === 1 ? eq(transactions.type, types[0]) : inArray(transactions.type, types))
  }
  if (p.get('label')) {
    const labels = p.get('label')!.split(',').map(s => s.trim()).filter(Boolean)
    conditions.push(labels.length === 1 ? eq(transactions.label, labels[0]) : inArray(transactions.label, labels))
  }
  if (p.get('currency')) {
    const cur = p.get('currency')!
    conditions.push(or(eq(transactions.sentCurrency, cur), eq(transactions.receivedCurrency, cur))!)
  }
  if (p.get('from')) conditions.push(gte(transactions.date, p.get('from')!))
  if (p.get('to')) conditions.push(lte(transactions.date, p.get('to')! + 'T23:59:59'))
  if (p.get('q')) {
    const q = `%${p.get('q')}%`
    conditions.push(or(
      like(transactions.description, q),
      like(transactions.txHash, q),
    )!)
  }
  if (p.get('unlabeled') === '1') conditions.push(sql`${transactions.label} IS NULL`)
  if (p.get('wallet_id')) {
    const requested=p.get('wallet_id')!.split(',')
    if(requested.length>100||requested.some(s=>!/^\d+$/.test(s)||Number(s)<1)) return NextResponse.json({error:'wallet_id non valido'},{status:400})
    const groups=await Promise.all(requested.map(id=>ownedLogicalMembers(client,user.id,Number(id))))
    if(groups.some(group=>!group)) return NextResponse.json({error:'Wallet non trovato'},{status:404})
    const wids=[...new Set(groups.flatMap(group=>group!.ids))]
    conditions.push(wids.length === 1 ? eq(transactions.walletId, wids[0]) : inArray(transactions.walletId, wids))
  } else if (p.get('wallet')) {
    const w = `%${p.get('wallet')}%`
    conditions.push(or(
      like(transactions.walletSourceName, w),
      like(transactions.walletDestName, w),
    )!)
  }

  const where = conditions.length ? and(...conditions) : undefined

  // Sort support
  const sortBy = p.get('sortBy') ?? 'date'
  const sortDir = p.get('sortDir') === 'asc' ? 'asc' : 'desc'
  const SORTABLE = {
    date: transactions.date,
    pnl: transactions.pnlRealized,
    net: transactions.netValue,
    sent: transactions.sentAmount,
    received: transactions.receivedAmount,
  } as const
  const sortCol = (SORTABLE as Record<string, unknown>)[sortBy] ?? transactions.date
  const orderFn = sortDir === 'asc' ? asc : desc
  const orderExpr = orderFn(sortCol as Parameters<typeof asc>[0])
  // Secondary sort: always date asc for stability
  const orderExprs = sortBy === 'date'
    ? [orderExpr]
    : [orderExpr, sortDir === 'asc' ? asc(transactions.date) : desc(transactions.date)]

  const [rows, countRow] = await Promise.all([
    db.select().from(transactions).where(where).orderBy(...orderExprs).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)` }).from(transactions).where(where),
  ])

  const ids = rows.map(r => r.id)
  const identity = derivedIdentity('tx-columns')
  await requestVariant(client,user.id,identity)
  const snapshot = await readOutput(client,user.id,identity)
  const stored = ids.length ? (await client.execute({ sql: `SELECT tx_id,running_total,running_year,anomaly FROM precompute_tx_columns WHERE user_id=? AND tx_id IN (${ids.map(() => '?').join(',')})`, args: [user.id,...ids] })).rows : []
  const runningMap = new Map(stored.map(r => [Number(r[0]), { total: Number(r[1]), year: Number(r[2]) }]))
  const anomalySet = new Set(stored.filter(r => Number(r[3]) === 1).map(r => Number(r[0])))

  return NextResponse.json({
    data: rows.map(r => ({
      ...r,
      runningPnl: runningMap.get(r.id)?.total ?? null,
      runningPnlYear: runningMap.get(r.id)?.year ?? null,
      isAnomaly: anomalySet.has(r.id),
    })),
    total: countRow[0].count,
    photo: snapshot?.photo ?? { updating: true, unavailable: true },
    page,
    limit,
    pages: Math.ceil(countRow[0].count / limit),
  })
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body')
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Body JSON non valido' }, { status: 400 })
  }

  if (
    body.source === 'manual_reconciliation' ||
    body.source === 'onchain_snapshot' ||
    body.label === 'fix_balance'
  ) {
    return NextResponse.json(
      { error: 'Rettifiche sintetiche bloccate: importa una transazione verificabile o sincronizza la fonte primaria.' },
      { status: 422 },
    )
  }

  if (typeof body.date !== 'string' || Number.isNaN(Date.parse(body.date)) || typeof body.type !== 'string' || !body.type) {
    return NextResponse.json({ error: 'date (ISO) e type obbligatori' }, { status: 400 })
  }
  // Solo i campi consentiti: id, userId, pnlRealized derivato e simili non si impostano dal client.
  const ALLOWED = ['externalId', 'date', 'type', 'label', 'description', 'sentAmount', 'sentCurrency', 'sentValueEur',
    'receivedAmount', 'receivedCurrency', 'receivedValueEur', 'pnlRealized', 'txHash', 'walletSourceName', 'walletDestName', 'walletId'] as const
  const values: Record<string, unknown> = {}
  for (const k of ALLOWED) if (body[k] !== undefined) values[k] = body[k]
  if (values.walletId != null) {
    const wid = Number(values.walletId)
    const own = Number.isInteger(wid)
      ? await client.execute({ sql: 'SELECT 1 FROM wallets WHERE id = ? AND user_id = ?', args: [wid, guard.id] })
      : { rows: [] }
    if (!own.rows.length) return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
    values.walletId = wid
  }
  const result = await db.insert(transactions).values({
    ...(values as typeof transactions.$inferInsert),
    userId: guard.id,
    source: typeof body.source === 'string' && body.source ? body.source : 'manual',
  }).returning()
  const transaction = result[0]
  if (transaction?.label && transaction.walletId) {
    await upsertKoinlyAuthoritativeAnchors(client, {
      userId: guard.id,
      source: 'manual',
      reason: 'manual_label_update',
      rows: [{
        transactionId: transaction.id,
        walletId: transaction.walletId,
        label: transaction.label,
        koinlyId: transaction.externalId,
        txHash: transaction.txHash,
        sentAmount: transaction.sentAmount,
        sentCurrency: transaction.sentCurrency,
        receivedAmount: transaction.receivedAmount,
        receivedCurrency: transaction.receivedCurrency,
      }],
    })
    await applyKoinlyAuthoritativeLabels(client, { userId: guard.id, walletId: transaction.walletId })
  }
  return NextResponse.json(transaction, { status: 201 })
}
