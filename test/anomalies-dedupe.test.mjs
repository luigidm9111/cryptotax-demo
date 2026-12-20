import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const source = path => readFile(new URL(path === 'app/api/anomalies/route.ts' ? 'lib/anomalies-response.ts' : path, root), 'utf8')

test('anomalies API uses canonical deduplicated wallet transactions for running balance', async () => {
  const src = await source('app/api/anomalies/route.ts')

  assert.match(src, /DEDUPLICATED_WALLET_TRANSACTIONS_CTE/)
  // Wallet archiviati (es. Nexo, conto chiuso) non compaiono tra i saldi né tra le anomalie:
  // coerente con portfolio e current-balance, che già filtrano archived.
  assert.match(src, /WHERE w\.user_id = \? AND \(w\.archived IS NULL OR w\.archived = 0\)/)
  assert.equal(src.match(/AND \(w\.archived IS NULL OR w\.archived = 0\)/g).length, 2)
  assert.match(src, /FROM deduplicated_wallet_transactions/)
  assert.match(src, /SUM\(delta\) OVER \(PARTITION BY wallet_id,currency ORDER BY julianday\(date\),id ROWS UNBOUNDED PRECEDING\)/)
  assert.match(src, /JOIN balance_history b ON b\.id=t\.id AND b\.wallet_id=t\.wallet_id AND b\.currency=t\.sent_currency/)
  assert.doesNotMatch(src, /JOIN deduplicated_wallet_transactions t2 ON/)
  // exchange/sell sono conversioni patrimonio-neutrali: solo prelievi inspiegati
  // custodial/exchange possono diventare anomalie di saldo. I wallet on-chain
  // usano il saldo live, perché storia parziale/pool/DeFi falsano il progressivo.
  assert.match(src, /AND w\.type = 'exchange'/)
  assert.match(src, /AND w\.user_id = \?/)
  assert.match(src, /AND t\.type = 'crypto_withdrawal'/)
  assert.match(src, /t\.source NOT IN \('manual_reconciliation', 'manual_fix'\)/)
  assert.match(src, /COALESCE\(t\.label,''\) NOT IN \('dismissed', 'futures_fee', 'realized_gain'\)/)
  assert.match(src, /w3\.user_id = w\.user_id/)
  assert.match(src, /julianday\(t3\.date\) = julianday\(t\.date\)/)
  assert.match(src, /t3\.received_currency = t\.sent_currency/)
  assert.doesNotMatch(src, /AND t\.type IN \('exchange','sell','crypto_withdrawal'\)[\s\S]*?AND NOT \$\{spendPattern\}/)
})

test('anomalies API excludes real spending (Nexo loan/card/CRV/payment, pool, burn) from negative balances', async () => {
  const src = await source('app/api/anomalies/route.ts')
  assert.match(src, /AND NOT \$\{spendPattern\}/)      // escluso dal running negative

  // spendPattern deve coprire: pool/burn + Nexo loan/card/credit line/repayment/CRV/payment
  assert.match(src, /LIKE '% to 0x%'/)
  assert.match(src, /LIKE '%to pool%'/)
  assert.match(src, /LIKE '%burn%'/)
  assert.match(src, /LIKE '%loan%'/)
  assert.match(src, /LIKE '%credit line%'/)
  assert.match(src, /LIKE '%repayment%'/)
  assert.match(src, /LIKE '%card%'/)
  assert.match(src, /LIKE '%crv\*%'/)
  assert.match(src, /LIKE '%payment%'/)
  assert.match(src, /LOWER\(COALESCE\(w\.chain,''\)\) = 'nexo' AND LOWER\(COALESCE\(t\.description,''\)\) LIKE '%withdrawal%'/)
  assert.doesNotMatch(src, /^\s*OR LOWER\(COALESCE\(t\.description,''\)\) LIKE '%withdrawal%'$/m)
  assert.match(src, /LIKE '%solo pnl storico%'/)
  assert.match(src, /LIKE '%transfer from%'/)
  assert.match(src, /LIKE '%transfer to%'/)
  assert.match(src, /LIKE '%savings wallet%'/)
  // poolSpend aggregato usa lo stesso pattern e continua a paginare
  assert.match(src, /AND \$\{spendPattern\}/)
})

test('anomalies poolSpend excludes yield-token artifacts (YIE-*/YO*)', async () => {
  const src = await source('app/api/anomalies/route.ts')
  assert.match(src, /sent_currency NOT LIKE 'YIE-%' AND t\.sent_currency NOT LIKE 'YO%'/)
})

test('all anomaly queries are scoped to the authenticated user', async () => {
  const src = await source('app/api/anomalies/route.ts')
  assert.equal((src.match(/args: \[user\.id\]/g) || []).length, 3)
  assert.match(src, /WHERE w\.user_id = \? AND \(w\.archived IS NULL OR w\.archived = 0\)\s+GROUP BY w\.id/)
  assert.match(src, /WHERE t\.sent_currency IS NOT NULL\s+AND w\.user_id = \?/)
})