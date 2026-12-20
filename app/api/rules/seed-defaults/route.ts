import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { koinlyRulesToDb } from '@/lib/koinly-default-rules'
import { requireUserOr401 } from '@/lib/api-auth'

initDb()

export async function POST(req: NextRequest) {
  const guard = await requireUserOr401(req)
  if (guard instanceof NextResponse) return guard
  await initDb()
  const defaults = koinlyRulesToDb()
  let inserted = 0

  for (const r of defaults) {
    try {
      const res = await client.execute({
        sql: `INSERT OR IGNORE INTO rules (name, priority, conditions, action_label, action_type, is_active)
              VALUES (?,?,?,?,?,?)`,
        args: [r.name, r.priority, r.conditions, r.actionLabel, r.actionType, r.isActive],
      })
      if (res.rowsAffected > 0) inserted++
    } catch { /* skip */ }
  }

  return NextResponse.json({ inserted, total: defaults.length })
}
