/**
 * The deduplicated transaction CTE already derives the effective tenant from
 * the transaction owner first and the wallet owner as the legacy fallback.
 * Every read-side chart/reward aggregate must start from this scoped view.
 */
export const TENANT_SCOPED_TRANSACTIONS_CTE = `
  tenant_scoped_transactions AS (
    SELECT t.*
    FROM deduplicated_wallet_transactions t
    JOIN wallets w ON w.id = t.wallet_id
    WHERE t.effective_user_id = ?
      AND w.user_id = ?
  )`
