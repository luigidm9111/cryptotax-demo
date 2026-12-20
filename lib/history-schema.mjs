// Additive, idempotent schema for the read-only archive (Koinly 2023-2025 reports/ledger + declared values).
// Deliberately NOT added to the table lists in precompute-store.mjs / dashboard-photo.mjs
// (epoch/revision triggers): archive writes must never invalidate current computations.
// ONE version only: crypto-import/migrate_all.py creates the very same DDL (keep them in sync).
export const HISTORY_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS hist_tax_year (
      year INTEGER NOT NULL,
      variant TEXT NOT NULL,            -- 'report_file' | 'xlsx_sheet' | 'report_old'
      role TEXT NOT NULL,               -- 'primary' (resoconto principale) | 'alternative'
      label TEXT NOT NULL,              -- etichetta mostrata (es. "Koinly fine anno")
      source_file TEXT NOT NULL,        -- file/foglio/cella di provenienza
      report_json TEXT NOT NULL,        -- JSON Koinly letterale
      net_capital_gain REAL, cashback REAL, income_total REAL, expenses_total REAL,
      cost_basis_method TEXT, imported_at TEXT NOT NULL,
      PRIMARY KEY (year, variant)
    );
    CREATE TABLE IF NOT EXISTS hist_transactions (
      id_koinly TEXT PRIMARY KEY, year INTEGER NOT NULL, date TEXT NOT NULL, type TEXT, label TEXT, description TEXT,
      sent_amount REAL, sent_currency TEXT, received_amount REAL, received_currency TEXT,
      net_value_eur REAL, fee_amount REAL, fee_currency TEXT, gain_eur REAL,
      tx_hash TEXT, wallet_from TEXT, wallet_to TEXT, source_file TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hist_declared (
      year INTEGER NOT NULL, section TEXT NOT NULL, key TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL,              -- etichetta letterale del foglio
      value_num REAL, value_text TEXT,
      note TEXT,                        -- annotazione letterale del foglio (es. "valore reale da inserire")
      source_ref TEXT NOT NULL,         -- file / foglio / cella
      PRIMARY KEY (year, section, key)
    );
    CREATE INDEX IF NOT EXISTS idx_hist_transactions_year ON hist_transactions(year);
    CREATE INDEX IF NOT EXISTS idx_hist_transactions_date ON hist_transactions(date);
    CREATE INDEX IF NOT EXISTS idx_hist_transactions_tx_hash ON hist_transactions(tx_hash);
    CREATE INDEX IF NOT EXISTS idx_hist_declared_year ON hist_declared(year);
`
export async function ensureHistorySchema(client) {
  await client.executeMultiple(HISTORY_SCHEMA_SQL)
}
