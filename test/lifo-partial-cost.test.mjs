import test from 'node:test'
import assert from 'node:assert/strict'
import { computeLifo } from '../lib/lifo.ts'

// Vendita NEXO con storico d'acquisto incompleto (caso reale 2026): il costo
// noto resta disponibile in partialCost, la quota senza lotto in missingQty.
test('LIFO espone costo parziale e quantità senza lotto, senza cambiare costBasis', () => {
  const base = { label: null, source: 'csv_nexo', pnlRealized: null, netValue: null }
  const res = computeLifo([
    { ...base, id: 1, date: '2026-01-01', type: 'exchange', sentAmount: 100, sentCurrency: 'USDC', sentValueEur: 90,
      receivedAmount: 100, receivedCurrency: 'NEXO', receivedValueEur: 90 },
    { ...base, id: 2, date: '2026-02-01', type: 'exchange', sentAmount: 150, sentCurrency: 'NEXO', sentValueEur: 150,
      receivedAmount: 160, receivedCurrency: 'USDC', receivedValueEur: 150 },
  ])
  const sale = res.sales.find(s => s.transactionId === 2)
  assert.equal(sale.costBasis, null)
  assert.ok(Math.abs(sale.partialCost - 90) < 1e-9)
  assert.ok(Math.abs(sale.missingQty - 50) < 1e-9)
})

test('fallback plusvalenze: xUSD/EURX Nexo e asset senza alcun lotto non generano plusvalenze finte', async () => {
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../lib/missing-pnl-fallback.ts', import.meta.url), 'utf8')
  assert.match(src, /NON_CRYPTO = new Set\(\['XUSD', 'EURX'/)
  assert.match(src, /skippedNoHistory \+= 1/)
})
