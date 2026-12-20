import { NextRequest, NextResponse } from 'next/server'
import { db, initDb, client } from '@/lib/db'
import { transactions, wallets } from '@/lib/schema'
import { parseKoinlyCsvRow } from '@/lib/csv-parsers/koinly'
import { parseKoinlyWalletsRow, extractWalletNames, detectWalletMeta } from '@/lib/csv-parsers/koinly-wallets'
import { parseNexoCsvRow } from '@/lib/csv-parsers/nexo'
import { parseNexoProCsvRow } from '@/lib/csv-parsers/nexo-pro'
import { parse } from 'csv-parse/sync'
import { eq } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'
import { compatibleContentIdentities, filterIncrementalRows } from '@/lib/incremental-import.mjs'
import { commitNexoImport } from '@/lib/nexo-import-write.mjs'
import { upsertKoinlyAuthoritativeAnchors, applyKoinlyAuthoritativeLabels } from '@/lib/koinly-authoritative-labels.mjs'

initDb()

// Nexo represents fiat as a wrapped stablecoin ticker; Koinly (and our own
// records) use the plain fiat ticker. Normalize so cross-source dedup matches.
const CURRENCY_ALIASES: Record<string, string> = { EURX: 'EUR', USDX: 'USD', GBPX: 'GBP' }
function normCurrency(cur: string | null | undefined): string | null {
  if (!cur) return null
  return CURRENCY_ALIASES[cur] ?? cur
}

/** Dedup: skip rows that match an existing transaction in the same wallet
 *  (same currency + amount ±1% + date ±window), regardless of type/label —
 *  the same economic event is often classified differently across sources
 *  (e.g. Koinly's "transfer" vs Nexo's "fiat_deposit", or Koinly aggregating
 *  a day's interest into one row vs Nexo splitting it per underlying asset).
 *  Also enforces a date floor: by default, rows dated at/before the wallet's
 *  latest existing transaction are treated as re-imported history, not a
 *  fresh delta, and are skipped unless the caller opts into a full re-import. */
async function filterDupes<T extends {
  date?: string; sentCurrency?: string | null; sentAmount?: number | null;
  receivedCurrency?: string | null; receivedAmount?: number | null; externalId?: string | null
}>(rows: T[], walletId: number, fullHistory: boolean): Promise<{ kept: T[]; skipped: number; skippedOld: number }> {
  if (!rows.length) return { kept: rows, skipped: 0, skippedOld: 0 }

  // 1. Dedup by external_id (fast path)
  const extIds = rows.map(r => r.externalId).filter(Boolean) as string[]
  let existingExtIds = new Set<string>()
  if (extIds.length) {
    const ph = extIds.map(() => '?').join(',')
    const res = (await client.execute({
      sql: `SELECT external_id FROM transactions WHERE external_id IN (${ph})`,
      args: extIds,
    })).rows
    existingExtIds = new Set(res.map(r => String(r[0])))
  }

  // 2. Date-floor: skip rows that fall within (or before) the wallet's
  //    already-imported history, unless the caller explicitly wants a full re-import.
  let dateFloor: string | null = null
  if (!fullHistory) {
    const maxRes = (await client.execute({
      sql: `SELECT max(date) FROM transactions WHERE wallet_id = ?`,
      args: [walletId],
    })).rows
    const existingMax = maxRes[0]?.[0] as string | null
    if (existingMax) {
      // small negative buffer so same-day boundary transactions still get
      // a chance to be caught by the fuzzy matcher below instead of silently
      // re-appearing as "new" once they cross the exact-timestamp floor
      dateFloor = new Date(new Date(existingMax).getTime() - 24 * 3600 * 1000).toISOString()
    }
  }

  // 3. Load existing transactions in this wallet for fuzzy date-window check.
  //    Extend the window well before the incoming CSV to catch old import dates.
  const minDate = rows.reduce((m, r) => r.date && r.date < m ? r.date : m, '9999')
  const maxDate = rows.reduce((m, r) => r.date && r.date > m ? r.date : m, '0000')
  const loadFrom = new Date(new Date(minDate).getTime() - 30 * 24 * 3600 * 1000).toISOString()
  const existingRows = (await client.execute({
    sql: `SELECT date, sent_currency, sent_amount, received_currency, received_amount
          FROM transactions
          WHERE wallet_id = ? AND date >= ? AND date <= ?`,
    args: [walletId, loadFrom.slice(0, 10) + 'T00:00:00', maxDate.slice(0, 10) + 'T23:59:59'],
  })).rows

  const existing = existingRows.map(r => ({
    ts: new Date(r[0] as string).getTime(),
    sentCur: normCurrency(r[1] as string | null),
    sentAmt: r[2] as number | null,
    recvCur: normCurrency(r[3] as string | null),
    recvAmt: r[4] as number | null,
  }))

  // Extended window: Nexo timestamps daily interest/rewards at 05:00 while
  //    Koinly imports use 00:00 — 5h diff would slip past a 4h window.
  //    Also some CSV exports round seconds differently.
  const WINDOW_MS = 25 * 3600 * 1000
  const kept: T[] = []
  let skipped = 0
  let skippedOld = 0

  for (const row of rows) {
    // Skip if external_id already exists
    if (row.externalId && existingExtIds.has(row.externalId)) { skipped++; continue }

    const rowTs = row.date ? new Date(row.date).getTime() : 0
    const cur = normCurrency(row.sentCurrency ?? row.receivedCurrency)
    const amt = row.sentAmount ?? row.receivedAmount ?? 0

    // Skip if matches an existing transaction in this wallet, any type
    const matchesExisting = existing.some(t => {
      if (Math.abs(t.ts - rowTs) > WINDOW_MS) return false
      const tCur = t.sentCur ?? t.recvCur
      const tAmt = t.sentAmt ?? t.recvAmt ?? 0
      if (tCur !== cur || !amt || !tAmt) return false
      return Math.abs(amt - tAmt) / Math.max(amt, tAmt) < 0.01
    })
    if (matchesExisting) { skipped++; continue }

    // Date floor: outside the fuzzy-match window and older than what we
    // already hold for this wallet — almost certainly re-imported history.
    if (dateFloor && row.date && row.date <= dateFloor) { skippedOld++; continue }

    kept.push(row)
  }

  return { kept, skipped, skippedOld }
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const userId = guard.id
  const formData = await req.formData()
  const file = formData.get('file') as File | null
  const format = (formData.get('format') as string) ?? 'auto'
  const fullHistory = formData.get('fullHistory') === 'true'

  if (!file) return NextResponse.json({ error: 'No file' }, { status: 400 })

  const text = await file.text()
  let rows: Record<string, string>[]
  try {
    rows = parse(text, { columns: true, skip_empty_lines: true, trim: true })
  } catch {
    return NextResponse.json({ error: 'Invalid CSV' }, { status: 400 })
  }

  if (rows.length === 0) return NextResponse.json({ error: 'Empty CSV' }, { status: 400 })

  const headers = Object.keys(rows[0]).map(h => h.toLowerCase())
  const headersLower = headers.map(h => h.toLowerCase())
  const hasWalletColumns = headersLower.includes('wallet_sorgente') || headersLower.includes('wallet_destinazione')

  const detectedFormat = format !== 'auto' ? format
    : headers.includes('date and time') || headers.includes('date / time (utc)') ? 'nexo'
    : headers.includes('simbolo asset') ? 'nexo_pro'
    : hasWalletColumns ? 'koinly_wallets'
    : 'koinly'

  // Koinly plain format: walletName from formData (user selects which wallet)
  // Koinly wallets format: auto-create wallets from CSV wallet names
  // Nexo/Nexo Pro: auto-create 'Nexo'/'Nexo Pro' wallets
  const userWalletName = (formData.get('walletName') as string) || null
  const userWalletId = formData.get('walletId') ? Number(formData.get('walletId')) : null

  const existingWallets = await db.select().from(wallets).where(eq(wallets.userId, userId))

  let wallet: typeof existingWallets[number] | null = null
  let walletMap = new Map<string, number>()
  let newWallets: string[] = []

  if (detectedFormat === 'nexo') {
    wallet = existingWallets.find(w => w.name === 'Nexo' && w.chain === 'nexo' && w.userId === userId)
      ?? existingWallets.find(w => w.name === 'Nexo' && w.chain === 'nexo'
        && w.userId === null && guard.role === 'owner')
      ?? null
  } else if (detectedFormat === 'nexo_pro') {
    wallet = existingWallets.find(w => w.name === 'Nexo Pro' && w.chain === 'nexo_pro'
      && (w.userId === userId || (w.userId === null && guard.role === 'owner'))) ?? null
    if (!wallet) {
      const [created] = await db.insert(wallets).values({
        name: 'Nexo Pro', chain: 'nexo_pro', type: 'exchange', userId,
      }).returning()
      wallet = created
    }
  } else if (detectedFormat === 'koinly_wallets') {
    // Auto-create wallets from CSV wallet names
    const csvWalletNames = extractWalletNames(rows)
    for (const name of csvWalletNames) {
      let w = existingWallets.find(w => w.name === name
        && (w.userId === userId || (w.userId === null && guard.role === 'owner')))
      if (!w) {
        const meta = detectWalletMeta(name)
        const [created] = await db.insert(wallets).values({
          name,
          chain: meta.chain,
          type: meta.type,
          address: meta.address || undefined,
          userId,
        }).returning()
        w = created
        newWallets.push(name)
      } else if (w.userId === null) {
        await db.update(wallets).set({ userId }).where(eq(wallets.id, w.id))
        w = { ...w, userId }
      }
      walletMap.set(name, w.id)
    }
    // Use first wallet as primary for filterDupes (each row will override with its own walletId)
    wallet = csvWalletNames[0] ? (existingWallets.find(w => w.name === csvWalletNames[0]
      && (w.userId === userId || (w.userId === null && guard.role === 'owner'))) ?? null) : null
  } else {
    // Plain Koinly: must specify walletName or walletId
    if (userWalletName) {
      wallet = existingWallets.find(w => w.name === userWalletName
        && (w.userId === userId || (w.userId === null && guard.role === 'owner'))) ?? null
      if (!wallet) {
        const [w] = await db.insert(wallets).values({
          name: userWalletName,
          chain: 'manual',
          type: 'manual',
          userId,
        }).returning()
        wallet = w
      } else if (wallet.userId === null) {
        await db.update(wallets).set({ userId }).where(eq(wallets.id, wallet.id))
        wallet = { ...wallet, userId }
      }
    } else if (userWalletId) {
      wallet = existingWallets.find(w => w.id === userWalletId
        && (w.userId === userId || (w.userId === null && guard.role === 'owner'))) ?? null
    }
    if (!wallet) {
      return NextResponse.json({
        error: 'Per i CSV Koinly serve selezionare un wallet. Usa walletName o walletId.',
        existingWallets: existingWallets.map(w => ({ id: w.id, name: w.name, chain: w.chain })),
      }, { status: 400 })
    }
  }

  if (detectedFormat === 'nexo' && !wallet) {
    return NextResponse.json({ error: 'Wallet Nexo non configurato' }, { status: 400 })
  }

  // Parse rows
  if (detectedFormat === 'koinly_wallets') {
    const parsed = rows
      .map(row => parseKoinlyWalletsRow(row, walletMap))
      .filter((r): r is NonNullable<typeof r> => r !== null)

    // Anchor before deduplication: a duplicate CSV row still carries an
    // authoritative label that must be reapplied to the existing transaction.
    await upsertKoinlyAuthoritativeAnchors(client, { userId, rows: parsed })

    // Different wallets may have different dedup results — process per wallet
    let allKept: typeof parsed = []
    let totalSkipped = 0
    let totalSkippedOld = 0

    const byWallet = new Map<number, typeof parsed>()
    for (const r of parsed) {
      if (!r.walletId) continue
      const list = byWallet.get(r.walletId) || []
      list.push(r)
      byWallet.set(r.walletId, list)
    }

    for (const [wId, wRows] of byWallet) {
      const { kept, skipped, skippedOld } = await filterDupes(wRows, wId, fullHistory)
      allKept = allKept.concat(kept)
      totalSkipped += skipped
      totalSkippedOld += skippedOld
    }

    const CHUNK = 200
    let inserted = 0
    let errors = 0
    for (let i = 0; i < allKept.length; i += CHUNK) {
      const chunk = allKept.slice(i, i + CHUNK)
      try {
        const dbChunk = chunk.map(({ koinlyId: _koinlyId, providerEventId: _providerEventId, ...transaction }) => ({
          ...transaction,
          userId,
        }))
        await db.insert(transactions).values(dbChunk as any).onConflictDoNothing()
        inserted += chunk.length
      } catch { errors += chunk.length }
    }

    const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId })

    return NextResponse.json({
      inserted, skipped: totalSkipped, skippedOld: totalSkippedOld, errors,
      total: rows.length, format: detectedFormat,
      newWallets,
      authoritativeLabelsApplied: authoritativeLabelsApplied.applied,
    })
  }

  // Nexo/Nexo Pro/Plain Koinly: all rows belong to same wallet
  const parser = detectedFormat === 'nexo' ? parseNexoCsvRow
    : detectedFormat === 'nexo_pro' ? parseNexoProCsvRow
    : parseKoinlyCsvRow
  const importWalletId = wallet?.id ?? 0
  const parsedRaw = rows
    .map(row => parser(row, importWalletId))
    .filter((r): r is NonNullable<typeof r> => r !== null)
  if (detectedFormat === 'nexo' && parsedRaw.length === 0) {
    return NextResponse.json({ error: 'Il file non contiene transazioni Nexo valide' }, { status: 400 })
  }
  const nexoExternalPrefix = `nexo:${userId}:`
  const parsed = detectedFormat === 'nexo'
    ? parsedRaw.map(row => ({
        ...row,
        externalId: row.externalId ? `${nexoExternalPrefix}${row.externalId}` : null,
      }))
    : parsedRaw

  if (detectedFormat === 'koinly') {
    // Persist provenance before filterDupes: onConflictDoNothing is allowed to
    // skip the row, but never allowed to skip its official label anchor.
    await upsertKoinlyAuthoritativeAnchors(client, { userId, rows: parsed })
  }

  let toInsert = parsed
  let skipped = 0
  let skippedOld = 0
  if (detectedFormat === 'nexo') {
    const latestResult = await client.execute({
      sql: `SELECT date FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo'
            ORDER BY datetime(date) DESC, id DESC LIMIT 1`,
      args: [importWalletId],
    })
    const latestImportedDate = latestResult.rows[0]?.[0]
      ? String(latestResult.rows[0][0])
      : null
    const existingIdsResult = await client.execute({
      sql: `SELECT external_id FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo' AND external_id IS NOT NULL`,
      args: [importWalletId],
    })
    const existingExternalIds = new Set<string>()
    for (const row of existingIdsResult.rows) {
      const id = String(row[0])
      existingExternalIds.add(id)
      if (!id.startsWith(nexoExternalPrefix)) existingExternalIds.add(`${nexoExternalPrefix}${id}`)
    }
    const legacyRows = await client.execute({
      sql: `SELECT date, type, label, description, sent_amount, sent_currency, sent_value_eur,
                   received_amount, received_currency, received_value_eur, pnl_realized, net_value,
                   tx_hash, wallet_id, source
            FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo' AND external_id IS NULL`,
      args: [importWalletId],
    })
    const existingContentIdentities = new Set<string>()
    for (const row of legacyRows.rows) {
      const legacy = {
        date: row[0], type: row[1], label: row[2], description: row[3], sentAmount: row[4],
        sentCurrency: row[5], sentValueEur: row[6], receivedAmount: row[7], receivedCurrency: row[8],
        receivedValueEur: row[9], pnlRealized: row[10], netValue: row[11], txHash: row[12],
        walletId: row[13], source: row[14],
      }
      for (const identity of compatibleContentIdentities(legacy)) existingContentIdentities.add(identity)
    }
    const delta = filterIncrementalRows(
      parsed, fullHistory ? null : latestImportedDate, existingExternalIds, existingContentIdentities,
    )
    toInsert = delta.kept
    skipped = delta.skippedDuplicate
    skippedOld = delta.skippedOld
  } else {
    const filtered = await filterDupes(parsed, importWalletId, fullHistory)
    toInsert = filtered.kept
    skipped = filtered.skipped
    skippedOld = filtered.skippedOld
  }

  let inserted = 0
  let errors = 0
  if (detectedFormat === 'nexo') {
    try {
      const result = await commitNexoImport(client, {
        walletId: wallet!.id,
        userId,
        rows: toInsert,
      })
      inserted = result.inserted
    } catch {
      return NextResponse.json({ error: 'Import Nexo non applicato' }, { status: 500 })
    }
  } else {
    const CHUNK = 200
    for (let i = 0; i < toInsert.length; i += CHUNK) {
      const chunk = toInsert.slice(i, i + CHUNK)
      try {
        const dbChunk = detectedFormat === 'koinly'
          ? chunk.map(transaction => {
              const row = transaction as typeof transaction & { koinlyId?: string; providerEventId?: string }
              const { koinlyId: _koinlyId, providerEventId: _providerEventId, ...dbTransaction } = row
              return { ...dbTransaction, userId }
            })
          : chunk
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await db.insert(transactions).values(dbChunk as any).onConflictDoNothing()
        inserted += chunk.length
      } catch {
        errors += chunk.length
      }
    }
  }

  const authoritativeLabelsApplied = detectedFormat === 'koinly'
    ? await applyKoinlyAuthoritativeLabels(client, { userId, walletId: importWalletId })
    : null

  return NextResponse.json({
    inserted, skipped, skippedOld, errors, total: rows.length, format: detectedFormat,
    ...(authoritativeLabelsApplied ? { authoritativeLabelsApplied: authoritativeLabelsApplied.applied } : {}),
  })
}
