import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { execSync } from 'child_process'
import fs from 'fs'

export async function POST() {
  try {
    await requireAdmin()
  } catch (e: any) {
    const status = e?.message === 'UNAUTHORIZED' ? 401 : 403
    return NextResponse.json({ error: status === 401 ? 'Non autenticato' : 'Permesso negato' }, { status })
  }
  const BACKUP_DIR = '/home/ubuntu/crypto-tax-italy/backups'
  const DB_PATH = '/home/ubuntu/crypto-tax-italy/crypto-tax.db'
  const MAX_DAYS = 30

  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    const ts = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const out = `${BACKUP_DIR}/crypto-tax-${ts}.db.gz`

    execSync(`gzip -c "${DB_PATH}" > "${out}"`, { timeout: 30000 })
    const size = fs.statSync(out).size
    const sizeMB = (size / 1024 / 1024).toFixed(1)

    // Cleanup
    const files = fs.readdirSync(BACKUP_DIR)
    let removed = 0
    const cutoff = Date.now() - MAX_DAYS * 86400 * 1000
    for (const f of files) {
      if (!f.startsWith('crypto-tax-') || !f.endsWith('.db.gz')) continue
      const full = `${BACKUP_DIR}/${f}`
      const st = fs.statSync(full)
      if (st.mtimeMs < cutoff) {
        fs.unlinkSync(full)
        removed++
      }
    }

    return NextResponse.json({ ok: true, file: out, sizeMB, removed, ts })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}