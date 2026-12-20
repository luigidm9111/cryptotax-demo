/**
 * POST /api/import/seed
 * Full import of Koinly wallets CSV with:
 * - optional wipe of existing transactions
 * - auto-creation of wallet entries
 * - rule extraction from imported labels
 */
import { NextRequest, NextResponse } from 'next/server'
import { db, initDb, client } from '@/lib/db'
import { transactions, wallets, rules } from '@/lib/schema'
import { parse } from 'csv-parse/sync'
import { eq } from 'drizzle-orm'
import { requireUserOr401 } from '@/lib/api-auth'
import {
  isWalletsFormat, extractWalletNames, detectWalletMeta, parseKoinlyWalletsRow,
} from '@/lib/csv-parsers/koinly-wallets'
import { parseKoinlyCsvRow } from '@/lib/csv-parsers/koinly'
import { parseNexoCsvRow } from '@/lib/csv-parsers/nexo'
import { koinlyRulesToDb } from '@/lib/koinly-default-rules'
import { parseNexoProCsvRow } from '@/lib/csv-parsers/nexo-pro'
import { filterIncrementalRows, rowContentIdentity } from '@/lib/incremental-import.mjs'
import { upsertKoinlyAuthoritativeAnchors, applyKoinlyAuthoritativeLabels } from '@/lib/koinly-authoritative-labels.mjs'

export async function GET(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  await initDb()
  const info = await client.execute('PRAGMA table_info(transactions)')
  return NextResponse.json({ columns: info.rows.map(r => r.name) })
}

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()
  const userId = guard.id

  const formData = await req.formData()
  const file = formData.get('file') as File | null
  const wipe = formData.get('wipe') === 'true'
  const seedDefaultRules = formData.get('seedRules') !== 'false'

  if (!file) return NextResponse.json({ error: 'No file' }, { status: 400 })

  const text = await file.text()
  let rows: Record<string, string>[]
  try {
    rows = parse(text, { columns: true, skip_empty_lines: true, trim: true })
  } catch {
    return NextResponse.json({ error: 'CSV non valido' }, { status: 400 })
  }
  if (!rows.length) return NextResponse.json({ error: 'CSV vuoto' }, { status: 400 })

  const headers = Object.keys(rows[0])
  const isWallets = isWalletsFormat(headers)
  const isNexo = headers.some(h => h.toLowerCase().includes('date and time') || h.toLowerCase().includes('date / time (utc)'))
  const isNexoPro = headers.some(h => h.toLowerCase().includes('simbolo asset'))

  // ── 1. Wipe existing data if requested ──────────────────────────────────
  if (wipe) {
    await client.execute({
      sql: `DELETE FROM rule_applications
            WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)`,
      args: [userId],
    })
    await client.execute({
      sql: `DELETE FROM tax_lots
            WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)`,
      args: [userId],
    })
    await client.execute({ sql: 'DELETE FROM transactions WHERE user_id = ?', args: [userId] })
    await client.execute({ sql: 'DELETE FROM wallets WHERE user_id = ?', args: [userId] })
  }

  // ── 2. Create wallets from CSV ───────────────────────────────────────────
  const walletMap = new Map<string, number>() // name → id

  if (isWallets) {
    const walletNames = extractWalletNames(rows)
    const existing = (await db.select().from(wallets)).filter(w => w.userId === userId)
    for (const w of existing) walletMap.set(w.name, w.id)

    for (const name of walletNames) {
      if (walletMap.has(name)) continue
      const meta = detectWalletMeta(name)
      const [w] = await db.insert(wallets).values({
        name,
        address: meta.address ?? undefined,
        chain: meta.chain,
        type: meta.type,
        userId,
      }).returning()
      walletMap.set(name, w.id)
    }
  } else if (!isNexo) {
    // Plain Koinly import → ensure "Koinly Import" wallet exists
    const existing = (await db.select().from(wallets)).filter(w => w.userId === userId)
    let kw = existing.find(w => w.name === 'Koinly Import')
    if (!kw) {
      const [w] = await db.insert(wallets).values({ name: 'Koinly Import', chain: 'multi', type: 'exchange', userId }).returning()
      kw = w
    } else if (kw.userId === null) {
      await db.update(wallets).set({ userId }).where(eq(wallets.id, kw.id))
      kw = { ...kw, userId }
    }
    walletMap.set('Koinly Import', kw.id)
  } else {
    // Nexo
    const existing = (await db.select().from(wallets)).filter(w => w.userId === userId)
    let nw = existing.find(w => w.name === 'Nexo')
    if (!nw) {
      const [w] = await db.insert(wallets).values({ name: 'Nexo', chain: 'nexo', type: 'exchange', userId }).returning()
      nw = w
    } else if (nw.userId === null) {
      await db.update(wallets).set({ userId }).where(eq(wallets.id, nw.id))
      nw = { ...nw, userId }
    }
    walletMap.set('Nexo', nw.id)
  }

  // ── 3. Parse and insert transactions ────────────────────────────────────
  let inserted = 0
  let skipped = 0
  let skippedOld = 0
  let errors = 0

  const parsedTransactions = rows.map(row => {
    if (isWallets) return parseKoinlyWalletsRow(row, walletMap)
    if (isNexoPro) return parseNexoProCsvRow(row, walletMap.get('Nexo Pro') ?? undefined)
    if (isNexo) return parseNexoCsvRow(row, walletMap.get('Nexo') ?? undefined)
    return parseKoinlyCsvRow(row, walletMap.get('Koinly Import') ?? undefined)
  }).filter((tx): tx is NonNullable<typeof tx> => tx !== null)

  if (!isNexo && !isNexoPro) {
    // Persist provenance before incremental filtering: a skipped duplicate
    // still needs to restore its official Koinly label.
    await upsertKoinlyAuthoritativeAnchors(client, { userId, rows: parsedTransactions })
  }

  let transactionsToInsert = parsedTransactions
  if (isNexo && !wipe) {
    const nexoWalletId = walletMap.get('Nexo')!
    const maxDateResult = await client.execute({
      sql: `SELECT date FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo'
            ORDER BY datetime(date) DESC, id DESC LIMIT 1`,
      args: [nexoWalletId],
    })
    const latestImportedDate = maxDateResult.rows[0]?.[0]
      ? String(maxDateResult.rows[0][0])
      : null
    const existingIdsResult = await client.execute({
      sql: `SELECT external_id FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo' AND external_id IS NOT NULL`,
      args: [nexoWalletId],
    })
    const existingExternalIds = new Set(existingIdsResult.rows.map(row => String(row[0])))
    const legacyRows = await client.execute({
      sql: `SELECT date, type, label, description, sent_amount, sent_currency, sent_value_eur,
                   received_amount, received_currency, received_value_eur, pnl_realized, net_value,
                   tx_hash, wallet_id, source
            FROM transactions
            WHERE wallet_id = ? AND source = 'csv_nexo' AND external_id IS NULL`,
      args: [nexoWalletId],
    })
    const existingContentIdentities = new Set(legacyRows.rows.map(row => rowContentIdentity({
      date: row[0], type: row[1], label: row[2], description: row[3], sentAmount: row[4],
      sentCurrency: row[5], sentValueEur: row[6], receivedAmount: row[7], receivedCurrency: row[8],
      receivedValueEur: row[9], pnlRealized: row[10], netValue: row[11], txHash: row[12],
      walletId: row[13], source: row[14],
    })))
    const delta = filterIncrementalRows(
      parsedTransactions, latestImportedDate, existingExternalIds, existingContentIdentities,
    )
    transactionsToInsert = delta.kept
    skippedOld = delta.skippedOld
    skipped += delta.skippedDuplicate
  }

  const BATCH = 200
  for (let i = 0; i < transactionsToInsert.length; i += BATCH) {
    const batch = transactionsToInsert.slice(i, i + BATCH)
    const stmts = batch.map(tx => {
      const r = tx as Record<string, unknown>
      return {
        sql: `INSERT OR IGNORE INTO transactions (
          external_id, date, type, label, description,
          sent_amount, sent_currency, sent_value_eur,
          received_amount, received_currency, received_value_eur,
          pnl_realized, net_value, tx_hash,
          wallet_source_name, wallet_dest_name, wallet_id, source, user_id
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: ([
          tx.externalId ?? null,
          tx.date, tx.type,
          tx.label ?? null,
          tx.description ?? null,
          tx.sentAmount ?? null,
          tx.sentCurrency ?? null,
          tx.sentValueEur ?? null,
          tx.receivedAmount ?? null,
          tx.receivedCurrency ?? null,
          tx.receivedValueEur ?? null,
          tx.pnlRealized ?? null,
          tx.netValue ?? null,
          tx.txHash ?? null,
          (r.walletSourceName as string | null) ?? null,
          (r.walletDestName as string | null) ?? null,
          tx.walletId ?? null,
          tx.source ?? 'manual',
          userId,
        ] as (string | number | null)[]),
      }
    })

    if (!stmts.length) continue
    try {
      const results = await client.batch(stmts, 'write')
      for (const result of results) {
        if (result.rowsAffected > 0) inserted++
        else skipped++
      }
    } catch (e) {
      console.error('[seed] batch insert error:', e)
      errors += stmts.length
    }
  }

  const authoritativeLabelsApplied = !isNexo && !isNexoPro
    ? await applyKoinlyAuthoritativeLabels(client, { userId })
    : null

  // ── 4. Seed default Koinly rules ────────────────────────────────────────
  let rulesSeeded = 0
  if (seedDefaultRules) {
    const defaultRules = koinlyRulesToDb()
    for (const r of defaultRules) {
      try {
        await client.execute({
          sql: `INSERT OR IGNORE INTO rules (name, priority, conditions, action_label, action_type, is_active, user_id)
                VALUES (?,?,?,?,?,?,?)`,
          args: [r.name, r.priority, r.conditions, r.actionLabel, r.actionType, r.isActive, userId],
        })
        rulesSeeded++
      } catch { /* already exists */ }
    }
  }

  // ── 5. Extract implicit rules from imported labels ───────────────────────
  const combos = await client.execute({
    sql: `
      SELECT type, label, COUNT(*) as cnt
      FROM transactions
      WHERE user_id = ? AND label IS NOT NULL AND label != ''
        AND label NOT IN ('transfer','loan','loan_repayment')
      GROUP BY type, label
      HAVING cnt >= 2
      ORDER BY cnt DESC
    `,
    args: [userId],
  })
  let autoRules = 0
  for (const row of combos.rows) {
    const name = `Auto: type=${row.type} → ${row.label}`
    const conds = JSON.stringify([{ field: 'type', op: 'eq', value: row.type }])
    try {
      await client.execute({
        sql: `INSERT OR IGNORE INTO rules (name, priority, conditions, action_label, action_type, is_active, user_id)
              VALUES (?,?,?,?,'set_label',1,?)`,
        args: [name, Number(row.cnt), conds, row.label, userId],
      })
      autoRules++
    } catch { /* duplicate */ }
  }

  return NextResponse.json({
    ok: true,
    format: isWallets ? 'koinly-wallets' : isNexo ? 'nexo' : 'koinly-excel',
    walletsCreated: walletMap.size,
    inserted,
    skipped,
    skippedOld,
    errors,
    authoritativeLabelsApplied: authoritativeLabelsApplied?.applied ?? 0,
    rulesSeeded,
    autoRulesExtracted: autoRules,
    wiped: wipe,
  })
}
