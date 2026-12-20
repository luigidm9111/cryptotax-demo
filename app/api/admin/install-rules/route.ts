import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { client, initDb } from '@/lib/db'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { derivedAdmin, adminCalculator } from '@/lib/precompute-admin'
registerDerivedBuilder('admin-rules',adminCalculator(async()=>calculate()))
import { CANONICAL_CASHBACK_RULES, DANGEROUS_RULE_IDS_TO_DELETE } from '@/lib/cashback-rules'

initDb()

interface InstallReport {
  wouldDelete: number[]
  deleted: number[]
  wouldInsert: number
  inserted: number
  wouldUpdate: number
  updated: number
  skippedExisting: number
  blocked: string[]
}

/**
 * POST /api/admin/install-rules
 *
 * Body: { dryRun?: boolean }
 *
 * Replaces the 132-rule soup with the small, audited CANONICAL_CASHBACK_RULES
 * set. The two notorious broad rules (#106 "any deposit → cashback" and
 * #109 "any deposit → reward") are explicitly deleted because they were the
 * root cause of the €100k+ cashback bug.
 *
 * Safety:
 *   - The endpoint is admin-only.
 *   - dryRun=true is the default if the request body is empty.
 *   - Per-currency "Cashback: ricevi X" rules (IDs 1-10) and "Reward: ricevi X"
 *     rules (11-18) are deleted because they match ANY deposit of that currency
 *     on ANY wallet with no amount guard, including legitimate income/transfers.
 *   - User-created rules (e.g. the 27 from_pool rules) are left alone.
 *   - Existing canonical rules (matched by name) are updated in place, not
 *     duplicated.
 */
export async function POST(req: NextRequest) {
  try {
    await requireAdmin()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const dryRun = body.dryRun !== false // default true

  const report: InstallReport = {
    wouldDelete: [],
    deleted: [],
    wouldInsert: 0,
    inserted: 0,
    wouldUpdate: 0,
    updated: 0,
    skippedExisting: 0,
    blocked: [],
  }

  // Sanity check: refuse to install if any rule in CANONICAL_CASHBACK_RULES
  // is itself broad (single condition, only `type`). This is a CI-style guard
  // so a future careless addition cannot re-introduce the 100k bug.
  for (const r of CANONICAL_CASHBACK_RULES) {
    if (r.conditions.length === 1 &&
        r.conditions[0].field === 'type' &&
        r.conditions[0].op === 'eq' &&
        ['cashback', 'reward', 'lending_interest'].includes(r.actionLabel)) {
      report.blocked.push(`Rule "${r.name}" is a broad single-condition rule — refusing to install.`)
    }
  }
  if (report.blocked.length > 0) {
    return NextResponse.json({ ok: false, error: 'blocked', report }, { status: 422 })
  }

  // ── 1. Resolve which DB rows we'd touch ─────────────────────────────
  const existingRes = await client.execute({
    sql: 'SELECT id, name FROM rules',
    args: [],
  })
  const existingByName = new Map<string, number>()
  for (const row of existingRes.rows) {
    existingByName.set(String(row[1]), Number(row[0]))
  }

  const toDelete = DANGEROUS_RULE_IDS_TO_DELETE.filter(id => {
    // only delete if it actually exists in DB
    return existingRes.rows.some(r => Number(r[0]) === id)
  })
  report.wouldDelete = toDelete

  let toInsert = 0
  let toUpdate = 0
  for (const r of CANONICAL_CASHBACK_RULES) {
    if (existingByName.has(r.name)) toUpdate++
    else toInsert++
  }
  report.wouldInsert = toInsert
  report.wouldUpdate = toUpdate
  report.skippedExisting = toUpdate

  if (dryRun) {
    return NextResponse.json({ ok: true, dryRun: true, report })
  }

  // ── 2. Delete dangerous rules ───────────────────────────────────────
  if (toDelete.length > 0) {
    const ph = toDelete.map(() => '?').join(',')
    const delRes = await client.execute({
      sql: `DELETE FROM rules WHERE id IN (${ph})`,
      args: toDelete,
    })
    report.deleted = toDelete.filter(id => delRes.rowsAffected > 0 || true)
    // We can't easily tell which exact IDs were deleted, so just report the list.
  }

  // ── 3. Insert / update canonical rules ──────────────────────────────
  for (const r of CANONICAL_CASHBACK_RULES) {
    const condJson = JSON.stringify(r.conditions)
    const existingId = existingByName.get(r.name)
    if (existingId) {
      await client.execute({
        sql: `UPDATE rules
              SET priority = ?, conditions = ?, action_label = ?, action_type = ?,
                  is_active = 1
              WHERE id = ?`,
        args: [r.priority, condJson, r.actionLabel, 'set_label', existingId],
      })
      report.updated++
    } else {
      await client.execute({
        sql: `INSERT INTO rules
              (name, priority, conditions, action_label, action_type, is_active)
              VALUES (?, ?, ?, ?, ?, 1)`,
        args: [r.name, r.priority, condJson, r.actionLabel, 'set_label'],
      })
      report.inserted++
    }
  }

  return NextResponse.json({ ok: true, dryRun: false, report })
}

/**
 * GET /api/admin/install-rules
 * Ritorna il diff tra le regole attuali e quelle canoniche.
 */
export async function GET(req:NextRequest) {
  const admin=await derivedAdmin()
  if(admin instanceof NextResponse) return admin
  return readDerivedResponse('admin-rules',admin.id,req.nextUrl.searchParams)
}
async function calculate() {
  initDb()

  const existingRes = await client.execute({
    sql: `SELECT id, name, priority, conditions, action_label, is_active
          FROM rules
          WHERE action_label IN ('cashback', 'reward', 'lending_interest')
          ORDER BY priority DESC, id`,
    args: [],
  })
  const existing = existingRes.rows.map(r => ({
    id: Number(r[0]),
    name: String(r[1]),
    priority: Number(r[2]),
    conditions: JSON.parse(String(r[3])),
    action_label: String(r[4]),
    is_active: Number(r[5]),
  }))

  const canonical = CANONICAL_CASHBACK_RULES.map(r => ({
    name: r.name,
    priority: r.priority,
    conditions: r.conditions,
    action_label: r.actionLabel,
    rationale: r.rationale,
    max_eur: r.maxEur,
  }))

  return NextResponse.json({
    existing: existing.length,
    active: existing.filter(r => r.is_active).length,
    canonical: canonical.length,
    dangerous_to_delete: DANGEROUS_RULE_IDS_TO_DELETE,
    broad_existing: existing.filter(r =>
      r.conditions.length === 1 &&
      r.conditions[0].field === 'type' &&
      r.conditions[0].op === 'eq' &&
      ['cashback', 'reward', 'lending_interest'].includes(r.action_label)
    ),
    sample_existing: existing.slice(0, 10),
    canonical_rules: canonical,
  })
}
