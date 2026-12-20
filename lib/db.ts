import type { Client } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from './schema'
import { canonicalizeLegacyNexoUtcDates } from './nexo-time.mjs'
import { backfillLegacyDismissedMatches } from './dismissed-transfer-migration.mjs'
import { ensureKoinlyAuthoritativeSchema } from './koinly-authoritative-labels.mjs'
import { ensureDashboardPhotoSchema } from './dashboard-photo.mjs'
import { ensurePrecomputeSchema } from './precompute-store.mjs'
import { ensureHistorySchema } from './history-schema.mjs'
import sqliteShim from './shim-node.js'
import path from 'path'

const INITIAL_SPAM: { symbol: string; reason: string }[] = [
  { symbol: 'SCAM', reason: 'nome ovviamente spam' },
  { symbol: '(T.ME/S/US_POOL) *CLAIM UNTIL 25.01.26', reason: 'telegram spam airdrop' },
  { symbol: '(T.ME/S/US_POOL) *CLAIM UNTIL 05.02.26', reason: 'telegram spam airdrop' },
  { symbol: '(T.ME/S/US_POOL) *CLAIM UNTIL 02.02.26', reason: 'telegram spam airdrop' },
  { symbol: '$AB', reason: 'spam airdrop' },
  { symbol: 'SBORE', reason: 'spam airdrop' },
  { symbol: 'IMOUT', reason: 'spam airdrop' },
  { symbol: 'TOBRUT', reason: 'spam airdrop' },
  { symbol: 'YO', reason: 'spam airdrop token' },
  { symbol: 'YIE-EURE-AAVE-V3', reason: 'fake Aave yield token (miliardi di unità)' },
  { symbol: 'VIDOR GALAXY', reason: 'spam airdrop' },
  { symbol: 'ERC-1155', reason: 'raw token standard name = spam' },
  { symbol: 'GNFT', reason: 'spam NFT token' },
  { symbol: 'DAD', reason: 'spam airdrop' },
  { symbol: 'ASOR', reason: 'spam airdrop' },
  { symbol: 'PRINT', reason: 'spam airdrop' },
  { symbol: 'NATO', reason: 'spam airdrop' },
  { symbol: 'LOKI', reason: 'spam airdrop' },
  { symbol: 'DOG', reason: 'spam airdrop' },
  { symbol: 'DCASH', reason: 'spam airdrop' },
  { symbol: 'MIRROR', reason: 'spam/dead protocol' },
  { symbol: 'TREE', reason: 'spam airdrop' },
  { symbol: 'GAS', reason: 'spam airdrop' },
  { symbol: 'ITA', reason: 'codice paese importato come valuta' },
  { symbol: 'PORNHUB', reason: 'spam airdrop' },
  { symbol: 'VVV', reason: 'spam airdrop' },
  { symbol: 'BASEAI', reason: 'spam airdrop' },
  { symbol: 'ACHIVX', reason: 'spam airdrop' },
  { symbol: 'REDEEM', reason: 'spam airdrop' },
  { symbol: 'BRETT', reason: 'spam airdrop' },
  { symbol: '1', reason: 'token id grezzo = spam' },
  { symbol: 'XTONIC', reason: 'Tectonic staking token phantom 27M' },
  { symbol: 'TBOOST', reason: 'Tectonic boost token phantom' },
  { symbol: 'CORGIAI', reason: 'CDC App meme/dead token' },
  { symbol: 'NC-ELIGIBLE', reason: 'scam NodeCo eligibility token' },
  { symbol: 'UNISOCKS', reason: 'spam airdrop' },
  { symbol: 'OSGNO', reason: 'Gnosis staking token, non detenuto' },
  { symbol: 'AGNOEURE', reason: 'Agave Gnosis lending token, posizione chiusa' },
  { symbol: 'AGNOSDAI', reason: 'Agave Gnosis debt token, posizione chiusa' },
]

const databaseUrl = process.env.DATABASE_URL ?? `file:${path.join(process.cwd(), 'crypto-tax.db')}`
if (!databaseUrl.startsWith('file:')) throw new Error('Application database must be file-backed SQLite')
const client = sqliteShim({ url: databaseUrl }) as unknown as Client

export const db = drizzle(client, { schema })

let tablesCreated = false

let initialization: Promise<void> | undefined
export function initDb(): Promise<void> {
  return initialization ??= initializeDb().catch(error => {
    initialization = undefined
    tablesCreated = false
    throw error
  })
}
async function initializeDb() {
  if (!tablesCreated) {
    tablesCreated = true

    // Performance pragmas — run before DDL
    await client.execute('PRAGMA journal_mode=WAL')        // concurrent reads+writes
    await client.execute('PRAGMA synchronous=NORMAL')      // safe with WAL, much faster than FULL
    await client.execute('PRAGMA cache_size=-65536')       // 64MB page cache
    await client.execute('PRAGMA mmap_size=134217728')     // 128MB memory-mapped I/O
    await client.execute('PRAGMA temp_store=MEMORY')       // temp tables in RAM
    await client.execute('PRAGMA busy_timeout=5000')       // avoid SQLITE_BUSY errors

    await client.executeMultiple(`
    CREATE TABLE IF NOT EXISTS wallets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      address TEXT,
      chain TEXT NOT NULL DEFAULT 'manual',
      type TEXT NOT NULL DEFAULT 'manual',
      last_synced_block INTEGER,
      last_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_id TEXT,
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      label TEXT,
      description TEXT,
      sent_amount REAL,
      sent_currency TEXT,
      sent_value_eur REAL,
      received_amount REAL,
      received_currency TEXT,
      received_value_eur REAL,
      pnl_realized REAL,
      net_value REAL,
      tx_hash TEXT,
      wallet_source_name TEXT,
      wallet_dest_name TEXT,
      wallet_id INTEGER REFERENCES wallets(id),
      source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
    CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
    CREATE INDEX IF NOT EXISTS idx_tx_label ON transactions(label);
    CREATE INDEX IF NOT EXISTS idx_tx_wallet_src ON transactions(wallet_source_name);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_external ON transactions(external_id) WHERE external_id IS NOT NULL;
    DROP INDEX IF EXISTS idx_tx_external_id;
    CREATE INDEX IF NOT EXISTS idx_tx_wallet_id ON transactions(wallet_id);
    CREATE INDEX IF NOT EXISTS idx_tx_recv_cur ON transactions(received_currency);
    CREATE INDEX IF NOT EXISTS idx_tx_sent_cur ON transactions(sent_currency);
    CREATE INDEX IF NOT EXISTS idx_tx_date_wallet ON transactions(date, wallet_id);
    CREATE INDEX IF NOT EXISTS idx_tx_recv_price ON transactions(received_currency, date DESC, received_value_eur, received_amount) WHERE received_amount > 0 AND received_value_eur > 0;
    CREATE INDEX IF NOT EXISTS idx_tx_wid_recv ON transactions(wallet_id, received_currency, received_amount) WHERE received_currency IS NOT NULL AND received_amount > 0;
    CREATE INDEX IF NOT EXISTS idx_tx_wid_sent ON transactions(wallet_id, sent_currency, sent_amount) WHERE sent_currency IS NOT NULL AND sent_amount > 0;
    CREATE INDEX IF NOT EXISTS idx_tx_hash ON transactions(tx_hash) WHERE tx_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_tx_date_recv ON transactions(date, received_currency) WHERE received_currency IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_tx_date_sent ON transactions(date, sent_currency) WHERE sent_currency IS NOT NULL;

    CREATE TABLE IF NOT EXISTS spam_assets (
      symbol TEXT PRIMARY KEY,
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS token_price_overrides (
      symbol TEXT PRIMARY KEY,
      price_eur REAL NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      conditions TEXT NOT NULL DEFAULT '[]',
      action_label TEXT NOT NULL,
      action_type TEXT NOT NULL DEFAULT 'set_label',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rule_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id INTEGER REFERENCES rules(id),
      transaction_id INTEGER REFERENCES transactions(id),
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS price_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      date TEXT NOT NULL,
      price_eur REAL NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(symbol, date)
    );

    CREATE TABLE IF NOT EXISTS tax_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      currency TEXT NOT NULL,
      acquired_date TEXT NOT NULL,
      quantity REAL NOT NULL,
      cost_basis_eur REAL NOT NULL,
      remaining_qty REAL NOT NULL,
      transaction_id INTEGER REFERENCES transactions(id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      user_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS daily_sync_runs (
      run_date TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed')),
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      lease_token TEXT
    );

    CREATE TABLE IF NOT EXISTS dismissed_transfer_matches (
      user_id INTEGER NOT NULL,
      send_id INTEGER NOT NULL,
      recv_id INTEGER NOT NULL,
      currency TEXT NOT NULL,
      recv_currency TEXT NOT NULL,
      delta_secs INTEGER NOT NULL,
      diff_pct REAL NOT NULL,
      confidence TEXT NOT NULL,
      cross_currency INTEGER NOT NULL,
      delayed_settlement INTEGER NOT NULL DEFAULT 0,
      send_previous_label TEXT,
      recv_previous_label TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, send_id, recv_id)
    );
  `)
  }

  // Auth tables
  await client.executeMultiple(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      trial_tx_limit INTEGER NOT NULL DEFAULT 100,
      trial_expires_at TEXT NOT NULL,
      is_premium INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL
    );
  `)

  // Migrations always run (idempotent via try/catch)
  for (const col of [
    'ALTER TABLE transactions ADD COLUMN wallet_source_name TEXT',
    'ALTER TABLE transactions ADD COLUMN wallet_dest_name TEXT',
    'ALTER TABLE wallets ADD COLUMN balance_eur_override REAL',
    'ALTER TABLE wallets ADD COLUMN koinly_id TEXT',
    'ALTER TABLE wallets ADD COLUMN user_id INTEGER',
    'ALTER TABLE transactions ADD COLUMN user_id INTEGER',
    'ALTER TABLE rules ADD COLUMN user_id INTEGER',
    'ALTER TABLE tax_snapshots ADD COLUMN user_id INTEGER',
    'ALTER TABLE wallets ADD COLUMN sync_from_date TEXT',
    'ALTER TABLE wallets ADD COLUMN last_synced_signature TEXT',
    'ALTER TABLE wallets ADD COLUMN archived INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE wallets ADD COLUMN earn_enabled INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE daily_sync_runs ADD COLUMN lease_token TEXT',
    'ALTER TABLE dismissed_transfer_matches ADD COLUMN send_previous_label TEXT',
    'ALTER TABLE dismissed_transfer_matches ADD COLUMN recv_previous_label TEXT',
  ]) {
    try { await client.execute(col) } catch { /* already exists */ }
  }
  for (const idx of [
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_koinly_id ON wallets(koinly_id) WHERE koinly_id IS NOT NULL',
    'CREATE INDEX IF NOT EXISTS idx_wallets_user ON wallets(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_tx_user ON transactions(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date)',
    'CREATE INDEX IF NOT EXISTS idx_rules_user ON rules(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)',
    'CREATE INDEX IF NOT EXISTS idx_tax_snapshots_user ON tax_snapshots(user_id)',
  ]) {
    try { await client.execute(idx) } catch { /* already exists */ }
  }

  // One-time migration: assign unowned legacy rows to default user_id=1
  for (const stmt of [
    `UPDATE wallets SET user_id = 1 WHERE user_id IS NULL`,
    `UPDATE transactions SET user_id = 1 WHERE user_id IS NULL`,
    `UPDATE rules SET user_id = 1 WHERE user_id IS NULL`,
    `UPDATE tax_snapshots SET user_id = 1 WHERE user_id IS NULL`,
  ]) {
    try { await client.execute(stmt) } catch { /* table may not have user_id yet or no rows */ }
  }

  // Canonicalize legacy Nexo export timestamps. Nexo declares UTC; old imports
  // stored the clock value without a zone, causing browsers in Europe/Rome to
  // reinterpret it as local time. Appending Z preserves the real UTC instant.
  await canonicalizeLegacyNexoUtcDates(client)
  await backfillLegacyDismissedMatches(client)

  // Tables added in later versions — idempotent
  await client.executeMultiple(`
    CREATE TABLE IF NOT EXISTS wallet_balance_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_id INTEGER REFERENCES wallets(id),
      currency TEXT NOT NULL,
      amount REAL,
      value_eur REAL,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_wallet_balance_snapshots_lookup
      ON wallet_balance_snapshots(wallet_id, currency, fetched_at, id);
    DROP INDEX IF EXISTS idx_wbs_wallet_cur_fetched;

    CREATE TABLE IF NOT EXISTS tax_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year TEXT NOT NULL UNIQUE,
      data TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS token_price_overrides (
      symbol TEXT PRIMARY KEY,
      price_eur REAL NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS earn_balance_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_id INTEGER NOT NULL REFERENCES wallets(id),
      value_eur REAL NOT NULL,
      principal_eur REAL NOT NULL,
      earned_eur REAL NOT NULL,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_earn_balance_snapshots_wallet_time
      ON earn_balance_snapshots(wallet_id, fetched_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS etherfi_classification_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_id INTEGER NOT NULL REFERENCES wallets(id),
      user_id INTEGER NOT NULL,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id),
      external_id TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      tx_hash TEXT NOT NULL,
      log_index INTEGER NOT NULL,
      contract_address TEXT NOT NULL,
      from_address TEXT NOT NULL,
      to_address TEXT NOT NULL,
      amount_raw TEXT NOT NULL,
      old_label TEXT,
      new_label TEXT NOT NULL,
      classification_kind TEXT NOT NULL,
      reason TEXT,
      evidence TEXT NOT NULL,
      action TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(wallet_id, external_id, chain_id, tx_hash, log_index,
             contract_address, from_address, to_address, amount_raw, new_label)
    );

    CREATE INDEX IF NOT EXISTS idx_etherfi_audit_wallet
      ON etherfi_classification_audit(wallet_id, user_id, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_etherfi_audit_idempotency
      ON etherfi_classification_audit(idempotency_key);

    CREATE TABLE IF NOT EXISTS etherfi_reconcile_budget (
      user_id INTEGER NOT NULL,
      wallet_id INTEGER NOT NULL REFERENCES wallets(id),
      sync_epoch TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('dry-run', 'apply')),
      requests_used INTEGER NOT NULL DEFAULT 0 CHECK(requests_used >= 0),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(user_id, wallet_id, sync_epoch, mode)
    );
  `)

  // Authoritative Koinly/manual label provenance. This is schema-only and
  // intentionally performs no automatic data backfill during app startup.
  await ensureKoinlyAuthoritativeSchema(client)
  await ensureDashboardPhotoSchema(client)
  await ensurePrecomputeSchema(client)
  // Archivio Koinly 2023-2024 in sola lettura (additivo; NON in trigger/precompute)
  await ensureHistorySchema(client)
  for (const asset of INITIAL_SPAM) await client.execute({
    sql: 'INSERT OR IGNORE INTO spam_assets(symbol,reason) VALUES(?,?)',
    args: [asset.symbol, asset.reason],
  })

}

export { client }
