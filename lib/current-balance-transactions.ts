export const CURRENT_BALANCE_TRANSACTIONS_CTE = `
latest_nexo_reconciliation AS (
  SELECT wallet_id, MAX(date) AS checkpoint_date
  FROM deduplicated_wallet_transactions
  WHERE source = 'manual_reconciliation'
  GROUP BY wallet_id
),
current_balance_transactions AS (
  SELECT t.*
  FROM deduplicated_wallet_transactions t
  JOIN wallets w ON w.id = t.wallet_id
  LEFT JOIN latest_nexo_reconciliation r ON r.wallet_id = t.wallet_id
  WHERE NOT (lower(w.chain) IN ('nexo', 'nexo_pro') AND lower(w.type) = 'exchange')
     OR (
       r.checkpoint_date IS NOT NULL
       AND datetime(t.date) > datetime(r.checkpoint_date)
       AND t.source IN ('csv_nexo', 'csv_nexo_pro')
       AND NOT (
         t.type = 'transfer'
         AND lower(COALESCE(t.description, '')) LIKE '%credit line wallet%'
         AND lower(COALESCE(t.description, '')) LIKE '%savings wallet%'
       )
     )
)`
