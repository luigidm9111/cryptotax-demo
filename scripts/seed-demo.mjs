/**
 * Deterministic synthetic demo dataset generator for cryptotax-demo.
 * Populates SQLite with clearly fake wallets, synthetic EUR prices,
 * transactions across 2024-2026, classification rules, and a 2025 declared snapshot.
 *
 * Usage:
 *   node scripts/seed-demo.mjs
 *   DATABASE_URL=file:./crypto-tax.db node scripts/seed-demo.mjs
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const rawUrl = process.env.DATABASE_URL ?? `file:${path.join(ROOT, 'crypto-tax.db')}`
const dbPath = rawUrl.replace(/^file:/, '')

function createRng(seed = 20261220) {
  let state = seed >>> 0
  return () => {
    state |= 0
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashPassword(password) {
  const salt = crypto.createHash('sha256').update('cryptotax-demo-salt').digest('hex').slice(0, 32)
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `$scrypt$${salt}$${hash}`
}

const r2 = (n) => Math.round(n * 100) / 100
const r6 = (n) => Math.round(n * 1e6) / 1e6
const rng = createRng(20261220)

console.log(`Seeding synthetic demo database at: ${dbPath}`)
const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = OFF')

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    trial_tx_limit INTEGER NOT NULL DEFAULT 10000,
    trial_expires_at TEXT NOT NULL,
    is_premium INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wallets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    address TEXT,
    chain TEXT NOT NULL DEFAULT 'manual',
    type TEXT NOT NULL DEFAULT 'manual',
    last_synced_block INTEGER,
    last_synced_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER,
    archived INTEGER NOT NULL DEFAULT 0,
    balance_eur_override REAL,
    koinly_id TEXT,
    sync_from_date TEXT,
    last_synced_signature TEXT,
    earn_enabled INTEGER NOT NULL DEFAULT 0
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
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    conditions TEXT NOT NULL DEFAULT '[]',
    action_label TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'set_label',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER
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
  CREATE TABLE IF NOT EXISTS token_price_overrides (
    symbol TEXT PRIMARY KEY,
    price_eur REAL NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS spam_assets (
    symbol TEXT PRIMARY KEY,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
  CREATE TABLE IF NOT EXISTS tax_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    year TEXT NOT NULL UNIQUE,
    data TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS wallet_balance_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id INTEGER REFERENCES wallets(id),
    currency TEXT NOT NULL,
    amount REAL,
    value_eur REAL,
    fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS earn_balance_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id INTEGER NOT NULL REFERENCES wallets(id),
    value_eur REAL NOT NULL,
    principal_eur REAL NOT NULL,
    earned_eur REAL NOT NULL,
    fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    user_id INTEGER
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

for (const tbl of [
  'rule_applications', 'rules', 'tax_lots', 'transactions',
  'wallet_balance_snapshots', 'earn_balance_snapshots',
  'tax_snapshots', 'price_cache', 'token_price_overrides',
  'notifications', 'dismissed_transfer_matches', 'wallets', 'sessions', 'users',
]) {
  db.exec(`DELETE FROM ${tbl}`)
}

const userInfo = db.prepare(`
  INSERT INTO users (id, email, password_hash, name, role, trial_tx_limit, trial_expires_at, is_premium)
  VALUES (1, ?, ?, ?, 'owner', 10000, '2099-12-31T00:00:00.000Z', 1)
`).run('demo@example.invalid', hashPassword('DemoPassword2026!'), 'Demo User')
const USER_ID = Number(userInfo.lastInsertRowid)

const WALLETS = [
  { id: 1, name: 'Main EVM Wallet', address: '0xde00000000000000000000000000000000000001', chain: 'eth', type: 'onchain', earn: 0 },
  { id: 2, name: 'Arbitrum L2 Vault', address: '0xde00000000000000000000000000000000000002', chain: 'arbitrum', type: 'onchain', earn: 1 },
  { id: 3, name: 'Base DeFi Wallet', address: '0xde00000000000000000000000000000000000003', chain: 'base', type: 'onchain', earn: 0 },
  { id: 4, name: 'Euro Exchange Demo', address: null, chain: 'nexo', type: 'exchange', earn: 0 },
  { id: 5, name: 'Cold Storage BTC', address: 'bc1qdemoaddress000000000000000000000000001', chain: 'bitcoin', type: 'onchain', earn: 0 },
]

const insertWallet = db.prepare(`
  INSERT INTO wallets (id, name, address, chain, type, last_synced_at, user_id, archived, earn_enabled)
  VALUES (?, ?, ?, ?, ?, '2026-12-19T08:00:00.000Z', ?, 0, ?)
`)
for (const w of WALLETS) {
  insertWallet.run(w.id, w.name, w.address, w.chain, w.type, USER_ID, w.earn)
}

const PRICES_NOW = {
  BTC: 82500.0,
  ETH: 3120.0,
  SOL: 178.0,
  ARB: 0.95,
  OP: 1.85,
  USDC: 0.92,
  EURC: 1.0,
  EUR: 1.0,
}

const insertOverride = db.prepare(`
  INSERT OR REPLACE INTO token_price_overrides (symbol, price_eur, updated_at)
  VALUES (?, ?, '2026-12-20T09:00:00.000Z')
`)
const insertPriceCache = db.prepare(`
  INSERT OR REPLACE INTO price_cache (symbol, date, price_eur) VALUES (?, ?, ?)
`)
for (const [sym, price] of Object.entries(PRICES_NOW)) {
  if (sym !== 'EUR') insertOverride.run(sym, price)
  for (const d of ['2024-01-01', '2025-01-01', '2025-12-31', '2026-01-01', '2026-12-20']) {
    const factor = d.startsWith('2024') ? 0.68 : d.startsWith('2025-01') ? 0.85 : d.startsWith('2025-12') ? 0.94 : 1.0
    const p = sym === 'EUR' || sym === 'EURC' ? 1.0 : sym === 'USDC' ? 0.92 : r2(price * factor)
    insertPriceCache.run(sym, d, p)
  }
}

let txSeq = 1
const fakeHash = (i) => '0xde' + String(i).padStart(62, '0')

const insertTx = db.prepare(`
  INSERT INTO transactions (
    external_id, date, type, label, description,
    sent_amount, sent_currency, sent_value_eur,
    received_amount, received_currency, received_value_eur,
    pnl_realized, net_value, tx_hash,
    wallet_source_name, wallet_dest_name, wallet_id, source, user_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

function addTx(row) {
  const id = txSeq++
  insertTx.run(
    `demo_${id}`,
    row.date,
    row.type,
    row.label ?? null,
    row.description,
    row.sentAmount ?? null,
    row.sentCurrency ?? null,
    row.sentValueEur ?? null,
    row.receivedAmount ?? null,
    row.receivedCurrency ?? null,
    row.receivedValueEur ?? null,
    row.pnlRealized ?? null,
    row.netValue ?? null,
    row.txHash ?? null,
    row.walletSourceName ?? null,
    row.walletDestName ?? null,
    row.walletId,
    row.source ?? 'demo_seed',
    USER_ID,
  )
  return id
}

addTx({ date: '2024-02-10T10:15:00Z', type: 'fiat_deposit', description: 'SEPA Deposit EUR', receivedAmount: 8000, receivedCurrency: 'EUR', receivedValueEur: 8000, netValue: 8000, walletDestName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2024-02-12T11:30:00Z', type: 'buy', description: 'Buy BTC spot', sentAmount: 4500, sentCurrency: 'EUR', sentValueEur: 4500, receivedAmount: 0.085, receivedCurrency: 'BTC', receivedValueEur: 4500, pnlRealized: 0, netValue: 4500, walletSourceName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2024-03-04T14:20:00Z', type: 'buy', description: 'Buy ETH spot', sentAmount: 2600, sentCurrency: 'EUR', sentValueEur: 2600, receivedAmount: 1.0, receivedCurrency: 'ETH', receivedValueEur: 2600, pnlRealized: 0, netValue: 2600, walletSourceName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2024-03-10T09:00:00Z', type: 'transfer', label: 'transfer', description: 'Withdraw BTC to Cold Storage', sentAmount: 0.085, sentCurrency: 'BTC', sentValueEur: 4550, receivedAmount: 0.0848, receivedCurrency: 'BTC', receivedValueEur: 4540, pnlRealized: 0, txHash: fakeHash(10), walletSourceName: 'Euro Exchange Demo', walletDestName: 'Cold Storage BTC', walletId: 5 })
addTx({ date: '2024-04-18T16:45:00Z', type: 'transfer', label: 'transfer', description: 'Bridge ETH to Main EVM', sentAmount: 0.6, sentCurrency: 'ETH', sentValueEur: 1620, receivedAmount: 0.598, receivedCurrency: 'ETH', receivedValueEur: 1615, pnlRealized: 0, txHash: fakeHash(11), walletSourceName: 'Euro Exchange Demo', walletDestName: 'Main EVM Wallet', walletId: 1 })
addTx({ date: '2024-06-22T12:00:00Z', type: 'buy', description: 'Buy SOL spot', sentAmount: 900, sentCurrency: 'EUR', sentValueEur: 900, receivedAmount: 7.5, receivedCurrency: 'SOL', receivedValueEur: 900, pnlRealized: 0, netValue: 900, walletSourceName: 'Euro Exchange Demo', walletId: 4 })

addTx({ date: '2025-01-15T10:00:00Z', type: 'fiat_deposit', description: 'SEPA Deposit EUR', receivedAmount: 4000, receivedCurrency: 'EUR', receivedValueEur: 4000, netValue: 4000, walletDestName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2025-01-18T11:00:00Z', type: 'buy', description: 'Buy ETH spot', sentAmount: 2200, sentCurrency: 'EUR', sentValueEur: 2200, receivedAmount: 0.72, receivedCurrency: 'ETH', receivedValueEur: 2200, pnlRealized: 0, netValue: 2200, walletSourceName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2025-02-05T13:10:00Z', type: 'buy', description: 'Buy ARB on L2', sentAmount: 1500, sentCurrency: 'EUR', sentValueEur: 1500, receivedAmount: 1875, receivedCurrency: 'ARB', receivedValueEur: 1500, pnlRealized: 0, netValue: 1500, walletSourceName: 'Arbitrum L2 Vault', walletId: 2 })
addTx({ date: '2025-04-09T15:20:00Z', type: 'sell', description: 'Sell ARB partial (realized loss)', sentAmount: 1000, sentCurrency: 'ARB', sentValueEur: 800, receivedAmount: 379.5, receivedCurrency: 'EUR', receivedValueEur: 379.5, pnlRealized: -420.5, netValue: 379.5, walletSourceName: 'Arbitrum L2 Vault', walletId: 2 })
addTx({ date: '2025-06-14T18:05:00Z', type: 'exchange', description: 'Swap ETH to USDC', sentAmount: 0.25, sentCurrency: 'ETH', sentValueEur: 680, receivedAmount: 740, receivedCurrency: 'USDC', receivedValueEur: 680, pnlRealized: 0, netValue: 680, txHash: fakeHash(20), walletSourceName: 'Main EVM Wallet', walletId: 1 })
addTx({ date: '2025-09-20T08:00:00Z', type: 'crypto_deposit', label: 'lending_interest', description: 'EURC lending interest', receivedAmount: 48.2, receivedCurrency: 'EURC', receivedValueEur: 48.2, netValue: 48.2, txHash: fakeHash(21), walletDestName: 'Base DeFi Wallet', walletId: 3 })
addTx({ date: '2025-11-11T10:30:00Z', type: 'crypto_deposit', label: 'cashback', description: 'Card Cashback rebate', receivedAmount: 34.5, receivedCurrency: 'USDC', receivedValueEur: 31.74, netValue: 31.74, walletDestName: 'Euro Exchange Demo', walletId: 4 })

addTx({ date: '2026-01-12T09:15:00Z', type: 'fiat_deposit', description: 'SEPA Deposit EUR', receivedAmount: 5000, receivedCurrency: 'EUR', receivedValueEur: 5000, netValue: 5000, walletDestName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2026-01-14T11:45:00Z', type: 'buy', description: 'Buy ETH accumulation', sentAmount: 2800, sentCurrency: 'EUR', sentValueEur: 2800, receivedAmount: 0.95, receivedCurrency: 'ETH', receivedValueEur: 2800, pnlRealized: 0, netValue: 2800, walletSourceName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2026-01-20T14:10:00Z', type: 'buy', description: 'Buy SOL accumulation', sentAmount: 1400, sentCurrency: 'EUR', sentValueEur: 1400, receivedAmount: 9.0, receivedCurrency: 'SOL', receivedValueEur: 1400, pnlRealized: 0, netValue: 1400, walletSourceName: 'Euro Exchange Demo', walletId: 4 })
addTx({ date: '2026-02-04T10:00:00Z', type: 'transfer', label: 'transfer', description: 'Bridge ETH to Arbitrum L2 Vault', sentAmount: 0.5, sentCurrency: 'ETH', sentValueEur: 1480, receivedAmount: 0.499, receivedCurrency: 'ETH', receivedValueEur: 1477, pnlRealized: 0, txHash: fakeHash(30), walletSourceName: 'Euro Exchange Demo', walletDestName: 'Arbitrum L2 Vault', walletId: 2 })
addTx({ date: '2026-02-19T16:30:00Z', type: 'buy', description: 'Buy OP on Base DeFi', sentAmount: 800, sentCurrency: 'USDC', sentValueEur: 736, receivedAmount: 480, receivedCurrency: 'OP', receivedValueEur: 736, pnlRealized: 0, netValue: 736, txHash: fakeHash(31), walletSourceName: 'Base DeFi Wallet', walletId: 3 })

const monthlyDisposals = [
  { m: '02', cur: 'ETH', amt: 0.15, proceeds: 465, cost: 410, wid: 1, wname: 'Main EVM Wallet' },
  { m: '03', cur: 'SOL', amt: 2.5, proceeds: 445, cost: 325, wid: 4, wname: 'Euro Exchange Demo' },
  { m: '05', cur: 'BTC', amt: 0.015, proceeds: 1210, cost: 805, wid: 5, wname: 'Cold Storage BTC' },
  { m: '06', cur: 'ARB', amt: 400, proceeds: 360, cost: 410, wid: 2, wname: 'Arbitrum L2 Vault' },
  { m: '08', cur: 'ETH', amt: 0.22, proceeds: 710, cost: 590, wid: 2, wname: 'Arbitrum L2 Vault' },
  { m: '10', cur: 'SOL', amt: 3.0, proceeds: 540, cost: 390, wid: 4, wname: 'Euro Exchange Demo' },
  { m: '11', cur: 'OP', amt: 180, proceeds: 342, cost: 276, wid: 3, wname: 'Base DeFi Wallet' },
]

for (let monthIdx = 1; monthIdx <= 12; monthIdx++) {
  const mm = String(monthIdx).padStart(2, '0')
  const cbAmt = r2(12 + rng() * 24)
  const cbEur = r2(cbAmt * 0.92)
  addTx({
    date: `2026-${mm}-08T12:15:00Z`,
    type: 'crypto_deposit',
    label: 'cashback',
    description: 'Card Cashback rebate',
    receivedAmount: cbAmt,
    receivedCurrency: 'USDC',
    receivedValueEur: cbEur,
    netValue: cbEur,
    walletDestName: 'Euro Exchange Demo',
    walletId: 4,
  })
  const lendEur = r2(18 + rng() * 16)
  addTx({
    date: `2026-${mm}-15T06:00:00Z`,
    type: 'crypto_deposit',
    label: 'lending_interest',
    description: 'Interest Earned on EURC vault',
    receivedAmount: lendEur,
    receivedCurrency: 'EURC',
    receivedValueEur: lendEur,
    netValue: lendEur,
    txHash: fakeHash(100 + monthIdx),
    walletDestName: 'Base DeFi Wallet',
    walletId: 3,
  })
  if (monthIdx % 2 === 0) {
    const rwEth = r6(0.012 + rng() * 0.008)
    const rwEur = r2(rwEth * PRICES_NOW.ETH)
    const rwDay = monthIdx === 12 ? '18' : '22'
    addTx({
      date: `2026-${mm}-${rwDay}T18:00:00Z`,
      type: 'reward',
      label: 'reward',
      description: 'L2 staking reward distribution',
      receivedAmount: rwEth,
      receivedCurrency: 'ETH',
      receivedValueEur: rwEur,
      netValue: rwEur,
      txHash: fakeHash(200 + monthIdx),
      walletDestName: 'Arbitrum L2 Vault',
      walletId: 2,
    })
  }
}

for (const d of monthlyDisposals) {
  const pnl = r2(d.proceeds - d.cost)
  addTx({
    date: `2026-${d.m}-25T15:30:00Z`,
    type: 'sell',
    description: `Spot sell ${d.cur} -> EUR`,
    sentAmount: d.amt,
    sentCurrency: d.cur,
    sentValueEur: d.cost,
    receivedAmount: d.proceeds,
    receivedCurrency: 'EUR',
    receivedValueEur: d.proceeds,
    pnlRealized: pnl,
    netValue: d.proceeds,
    walletSourceName: d.wname,
    walletId: d.wid,
  })
}

addTx({
  date: '2026-07-03T11:20:00Z',
  type: 'crypto_withdrawal',
  label: 'cost',
  description: 'On-chain gas & protocol fee',
  sentAmount: 0.008,
  sentCurrency: 'ETH',
  sentValueEur: 24.96,
  netValue: -24.96,
  txHash: fakeHash(301),
  walletSourceName: 'Main EVM Wallet',
  walletId: 1,
})

addTx({
  date: '2026-12-05T14:00:00Z',
  type: 'crypto_withdrawal',
  description: 'Send USDC to Base DeFi',
  sentAmount: 250,
  sentCurrency: 'USDC',
  sentValueEur: 230,
  walletSourceName: 'Main EVM Wallet',
  walletId: 1,
})
addTx({
  date: '2026-12-05T14:04:00Z',
  type: 'crypto_deposit',
  description: 'Receive USDC from EVM',
  receivedAmount: 249.5,
  receivedCurrency: 'USDC',
  receivedValueEur: 229.54,
  walletDestName: 'Base DeFi Wallet',
  walletId: 3,
})

const RULES = [
  { name: 'Card: Cashback rebate', priority: 930, conditions: [{ field: 'description', op: 'contains', value: 'Card Cashback' }], actionLabel: 'cashback' },
  { name: 'Lending: Interest Earned', priority: 880, conditions: [{ field: 'description', op: 'contains', value: 'Interest Earned' }], actionLabel: 'lending_interest' },
  { name: 'Staking: L2 reward distribution', priority: 850, conditions: [{ field: 'description', op: 'contains', value: 'staking reward' }], actionLabel: 'reward' },
  { name: 'Network gas & protocol fee', priority: 800, conditions: [{ field: 'description', op: 'contains', value: 'gas & protocol fee' }], actionLabel: 'cost' },
  { name: 'Internal transfer bridge', priority: 750, conditions: [{ field: 'type', op: 'eq', value: 'transfer' }], actionLabel: 'transfer' },
]
const insRule = db.prepare(`
  INSERT INTO rules (name, priority, conditions, action_label, action_type, is_active, user_id)
  VALUES (?, ?, ?, ?, 'set_label', 1, ?)
`)
for (const r of RULES) {
  insRule.run(r.name, r.priority, JSON.stringify(r.conditions), r.actionLabel, USER_ID)
}

db.prepare(`
  INSERT INTO tax_snapshots (year, data, user_id) VALUES (?, ?, ?)
`).run('2025', JSON.stringify({
  dichiarazione: {
    quadroT: { col1: 4250.0, col2: 4670.5, diff: -420.5, imposta: 0 },
    quadroW: { valoreIniziale: 6200.0, valoreFinale: 9850.0, impostaDovuta: 16.05 },
  },
  source: 'demo_declared_snapshot',
}), USER_ID)

const insSnap = db.prepare(`
  INSERT INTO wallet_balance_snapshots (wallet_id, currency, amount, value_eur, fetched_at)
  VALUES (?, ?, ?, ?, ?)
`)
const walletHoldings = [
  { wid: 1, items: [['ETH', 0.44, 1372.8], ['USDC', 490, 450.8]] },
  { wid: 2, items: [['ETH', 0.32, 998.4], ['ARB', 475, 451.25]] },
  { wid: 3, items: [['EURC', 860, 860.0], ['OP', 300, 555.0], ['USDC', 249.5, 229.54]] },
  { wid: 4, items: [['ETH', 0.87, 2714.4], ['SOL', 11.0, 1958.0], ['USDC', 260, 239.2]] },
  { wid: 5, items: [['BTC', 0.0698, 5758.5]] },
]
for (const wh of walletHoldings) {
  let total = 0
  for (const [cur, amt, val] of wh.items) {
    insSnap.run(wh.wid, cur, amt, val, '2026-12-20T08:00:00.000Z')
    total += val
  }
  insSnap.run(wh.wid, '__TOTAL__', null, r2(total), '2026-12-20T08:00:00.000Z')
}

db.prepare(`
  INSERT INTO earn_balance_snapshots (wallet_id, value_eur, principal_eur, earned_eur, fetched_at)
  VALUES (2, 1449.65, 1380.00, 69.65, '2026-12-20T08:00:00.000Z')
`).run()

db.prepare(`INSERT INTO notifications (type, message, read, user_id) VALUES (?, ?, 0, ?)`).run(
  'info',
  'Dataset demo sintetico inizializzato (dati fittizi per dimostrazione).',
  USER_ID,
)
db.prepare(`INSERT INTO notifications (type, message, read, user_id) VALUES (?, ?, 0, ?)`).run(
  'transfer_match',
  '1 potenziale trasferimento interno rilevato tra Main EVM Wallet e Base DeFi Wallet.',
  USER_ID,
)

console.log(`Seeded user=${USER_ID}, wallets=${WALLETS.length}, transactions=${txSeq - 1}, rules=${RULES.length}.`)
db.close()
