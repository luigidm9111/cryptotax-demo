import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import {
  answerLocally,
  collectAssistantContext,
  detectAssistantProvider,
  runTaxAssistant,
} from '../lib/tax-assistant.mjs'

function makeTestDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE wallets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      chain TEXT NOT NULL,
      type TEXT NOT NULL,
      last_synced_at TEXT,
      user_id INTEGER,
      archived INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      wallet_source_name TEXT,
      user_id INTEGER
    );
    CREATE TABLE rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      priority INTEGER DEFAULT 0,
      action_label TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      user_id INTEGER
    );
    CREATE TABLE tax_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year TEXT NOT NULL,
      data TEXT,
      user_id INTEGER
    );
    CREATE TABLE precompute_outputs (
      user_id INTEGER NOT NULL,
      cache_key TEXT NOT NULL,
      status INTEGER NOT NULL,
      body TEXT NOT NULL,
      fetched_at TEXT
    );
  `)

  const insertWallet = db.prepare('INSERT INTO wallets (name, chain, type, user_id) VALUES (?, ?, ?, ?)')
  insertWallet.run('Main EVM Wallet', 'eth', 'onchain', 1)
  insertWallet.run('Base DeFi Wallet', 'base', 'onchain', 1)
  insertWallet.run('Other User Wallet', 'eth', 'onchain', 2)

  const insertTx = db.prepare(`
    INSERT INTO transactions
      (date, type, label, sent_amount, sent_currency, sent_value_eur, received_amount, received_currency, received_value_eur, pnl_realized, wallet_source_name, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  insertTx.run('2026-04-12T10:00:00Z', 'sell', null, 0.5, 'ETH', 1200, 1600, 'EUR', 1600, 400, 'Main EVM Wallet', 1)
  insertTx.run('2026-05-10T10:00:00Z', 'crypto_deposit', 'cashback', null, null, null, 50, 'USDC', 46, null, 'Main EVM Wallet', 1)
  insertTx.run('2026-06-01T10:00:00Z', 'crypto_withdrawal', null, 250, 'USDC', 230, null, null, null, null, 'Main EVM Wallet', 1)
  insertTx.run('2026-06-01T10:04:00Z', 'crypto_deposit', null, null, null, null, 249.5, 'USDC', 229.54, null, 'Base DeFi Wallet', 1)
  // User 2 data (must NEVER leak to User 1)
  insertTx.run('2026-06-02T10:00:00Z', 'sell', null, 10, 'BTC', 500000, 600000, 'EUR', 600000, 100000, 'Other User Wallet', 2)

  db.prepare('INSERT INTO rules (name, priority, action_label, is_active, user_id) VALUES (?, ?, ?, 1, ?)').run('Card cashback', 900, 'cashback', 1)
  db.prepare('INSERT INTO tax_snapshots (year, data, user_id) VALUES (?, ?, ?)').run(
    '2025',
    JSON.stringify({
      dichiarazione: {
        quadroT: { col1: 1000, col2: 1420.5, diff: -420.5, imposta: 0 },
        quadroW: { valoreIniziale: 6000, valoreFinale: 9000, impostaDovuta: 15 },
      },
    }),
    1,
  )

  const encode = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  const insertPre = db.prepare('INSERT INTO precompute_outputs (user_id, cache_key, status, body, fetched_at) VALUES (?, ?, 200, ?, ?)')
  insertPre.run(1, JSON.stringify(['transfer-match', {}]), encode({
    matches: [{
      sendId: 3, recvId: 4, currency: 'USDC', recvCurrency: 'USDC',
      sendDate: '2026-06-01T10:00:00Z', sendAmount: 250, sendEur: 230,
      sendWallet: 'Main EVM Wallet', recvWallet: 'Base DeFi Wallet',
      deltaSecs: 240, diffPct: 0.2, confidence: 'medium',
    }],
  }), '2026-12-20T10:00:00Z')
  insertPre.run(1, JSON.stringify(['anomalies', {}]), encode({
    walletBalances: [
      { wallet_id: 1, name: 'Main EVM Wallet', totalEur: 5400, holdings: [{ currency: 'ETH', qty: 1.5, valueEur: 5400 }] },
    ],
    negativeBalances: [],
    suspectWallets: [],
    unknownPriceHoldings: [],
    poolSpend: [],
  }), '2026-12-20T10:00:00Z')

  const queryAll = async (sql, args = []) => db.prepare(sql).all(...args)
  return { db, queryAll }
}

test('detectAssistantProvider defaults to local-demo and detects LLM env vars', () => {
  const local = detectAssistantProvider({})
  assert.equal(local.mode, 'local-demo')
  assert.equal(local.configured, false)

  const hermes = detectAssistantProvider({
    HERMES_API_BASE: 'http://127.0.0.1:8642/v1/',
    HERMES_API_KEY: 'test-key-not-real',
    HERMES_MODEL: 'demo-model',
  })
  assert.equal(hermes.mode, 'llm')
  assert.equal(hermes.baseUrl, 'http://127.0.0.1:8642/v1')
  assert.equal(hermes.model, 'demo-model')

  const openai = detectAssistantProvider({ OPENAI_API_KEY: 'sk-test-placeholder' })
  assert.equal(openai.mode, 'llm')
  assert.equal(openai.baseUrl, 'https://api.openai.com/v1')
})

test('collectAssistantContext enforces user_id isolation and computes carry-forward', async () => {
  const { queryAll } = makeTestDb()
  const ctx = await collectAssistantContext(queryAll, 1, 2026)

  assert.equal(ctx.walletCount, 2)
  assert.equal(ctx.txCount, 4)
  assert.equal(ctx.tax.quadroT.plusvalenze, 400)
  assert.equal(ctx.tax.quadroT.cashback, 46)
  assert.equal(ctx.tax.priorCarryForward.available, 420.5)
  assert.equal(ctx.anomalies.counts.transferMatchesPending, 1)
  assert.ok(!ctx.wallets.some((w) => w.name === 'Other User Wallet'))
})

test('answerLocally answers Italian and English tax/anomalies/losses/rules questions', async () => {
  const { queryAll } = makeTestDb()
  const ctx = await collectAssistantContext(queryAll, 1, 2026)

  const taxRes = answerLocally({ message: 'Riassumi Quadro T e W', context: ctx })
  assert.equal(taxRes.mode, 'local-demo')
  assert.match(taxRes.reply, /Quadro T/)
  assert.match(taxRes.reply, /420,50/)
  assert.match(taxRes.reply, /33%/)

  const anomRes = answerLocally({ message: 'Quali anomalie devo correggere?', context: ctx })
  assert.match(anomRes.reply, /1 transfer match/i)
  assert.match(anomRes.reply, /Main EVM Wallet/)
  assert.match(anomRes.reply, /Base DeFi Wallet/)

  const lossRes = answerLocally({ message: 'Analizza le minusvalenze', context: ctx })
  assert.match(lossRes.reply, /420,50/)
  assert.match(lossRes.reply, /2029/)

  const rulesRes = answerLocally({ message: 'Spiegami L. 199/2025 e 33% MiCA', context: ctx })
  assert.match(rulesRes.reply, /199\/2025/)
  assert.match(rulesRes.reply, /26%/)

  const enRes = answerLocally({ message: 'Please summarize my tax losses and report', context: ctx })
  assert.match(enRes.reply, /Loss Carry-Forward|Fiscal Summary/)
  assert.match(enRes.disclaimer, /does not constitute tax/i)
})

test('runTaxAssistant uses LLM when configured and falls back cleanly on error', async () => {
  const { queryAll } = makeTestDb()
  const okResult = await runTaxAssistant({
    message: 'Riassumi Quadro T',
    year: 2026,
    queryAll,
    userId: 1,
    env: { HERMES_API_BASE: 'http://127.0.0.1:9999/v1', HERMES_API_KEY: 'dummy' },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Risposta LLM sintetica verificata.' } }] }),
    }),
  })
  assert.equal(okResult.mode, 'llm')
  assert.equal(okResult.reply, 'Risposta LLM sintetica verificata.')

  const fallbackResult = await runTaxAssistant({
    message: 'Riassumi Quadro T',
    year: 2026,
    queryAll,
    userId: 1,
    env: { HERMES_API_BASE: 'http://127.0.0.1:9999/v1', HERMES_API_KEY: 'dummy' },
    fetchImpl: async () => { throw new Error('network down') },
  })
  assert.equal(fallbackResult.mode, 'local-demo')
  assert.ok(fallbackResult.notice)
  assert.match(fallbackResult.reply, /Quadro T/)
})
