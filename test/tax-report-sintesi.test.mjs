import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// buildSintesi vive in route.ts (TypeScript): se ne verifica il contratto dal sorgente e la formula con dashboardUnrealized.
import { dashboardUnrealized } from '../lib/dashboard-unrealized.mjs'

test('route exposes sintesi from already computed observed values only', async () => {
  const route = await readFile(new URL('../app/api/tax-report/route.ts', import.meta.url), 'utf8')
  assert.match(route, /sintesi: buildSintesi\(\{/)
  assert.match(route, /plusvalenze: cgProfitObserved, minusvalenze: cgLossObserved, futures: futuresMetric\.observed/)
  assert.match(route, /cashback: cashbackMetric\.observed, rewards: rewardMetric\.observed/)
  assert.match(route, /if \(date === endDate\) endPortfolio = j/)
})

test('unrealized formula = sum((price - avg cost) * qty) on open non-stable positions; missing price -> null', () => {
  const portfolio = { date: '2025-12-31', holdings: [
    { currency: 'BTC', qty: 2, costBasisEur: 100, lastPrice: 80, isSpam: false },
    { currency: 'ETH', qty: 1, costBasisEur: 50, lastPrice: 40, isSpam: false },
    { currency: 'EUR', qty: 500, costBasisEur: 500, lastPrice: 1, isSpam: false },
  ] }
  const ok = dashboardUnrealized({ date: '2025-12-31', today: '2025-12-31', portfolio, prices: { BTC: { price: 80 }, ETH: { price: 40 } } })
  assert.equal(ok.status, 'complete')
  assert.equal(ok.total, (80 * 2 - 100) + (40 - 50))
  const miss = dashboardUnrealized({ date: '2025-12-31', today: '2025-12-31', portfolio, prices: { BTC: { price: 80 } } })
  assert.equal(miss.total, null)
  assert.deepEqual(miss.missingCurrencies, ['ETH'])
})
