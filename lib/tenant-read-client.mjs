// Closed read boundary: every wallet identity, overlay, snapshot and cost-basis
// subquery sees the same tenant. NULL-owned wallets are never shared implicitly.
import { chainAwareWalletSql } from './wallet-chain-identity.mjs'
export function tenantReadClient(base, userId) {
  if (!Number.isSafeInteger(userId) || userId < 1) throw new TypeError('Invalid tenant')
  return {
    async execute(input) {
      const sql = chainAwareWalletSql(typeof input === 'string' ? input : input.sql)
      const args = typeof input === 'string' ? [] : (input.args ?? [])
      if (!/^\s*(SELECT|WITH)\b/i.test(sql) || /\bmain\s*\./i.test(sql)) throw new Error('Tenant client accepts unqualified reads only')
      const scope = `wallets AS (SELECT * FROM main.wallets WHERE user_id = ?),
        transactions AS (SELECT t.* FROM main.transactions t WHERE (t.user_id = ?
          OR (t.user_id IS NULL AND EXISTS (SELECT 1 FROM wallets owned WHERE owned.id=t.wallet_id)))
          AND (t.wallet_id IS NULL OR EXISTS (SELECT 1 FROM wallets w WHERE w.id=t.wallet_id))),
        wallet_balance_snapshots AS (SELECT s.* FROM main.wallet_balance_snapshots s JOIN wallets w ON w.id=s.wallet_id),
        earn_balance_snapshots AS (SELECT s.* FROM main.earn_balance_snapshots s JOIN wallets w ON w.id=s.wallet_id)`
      const scopedSql = /^\s*WITH\b/i.test(sql)
        ? sql.replace(/^\s*WITH\s+/i, `WITH ${scope}, `)
        : `WITH ${scope} ${sql}`
      return base.execute({ sql: scopedSql, args: [userId, userId, ...args] })
    },
  }
}
