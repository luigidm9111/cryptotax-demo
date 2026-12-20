import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateDeclaredCarryForward,
  applyCarryForward,
} from '../lib/tax-carryforward.mjs'
import { readFile } from 'node:fs/promises'

const taxRoute = await readFile(new URL('../app/api/tax-report/route.ts', import.meta.url), 'utf8')

test('minus dichiarata 2025 compensa la plus 2026 e lascia residuo', () => {
  const carry = calculateDeclaredCarryForward(2026, [
    { year: 2025, diff: -9436.32 },
  ])
  assert.equal(carry.available, 9436.32)
  assert.deepEqual(carry.sources, [
    { year: 2025, amount: 9436.32, expiresAfterYear: 2029 },
  ])

  const result = applyCarryForward(3555.58, carry.available)
  assert.equal(result.taxable, 0)
  assert.equal(result.used, 3555.58)
  assert.equal(result.remaining, 5880.74)
})

test('plus intermedia consuma prima le minus più vecchie', () => {
  const carry = calculateDeclaredCarryForward(2027, [
    { year: 2023, diff: -1000 },
    { year: 2024, diff: -500 },
    { year: 2025, diff: 1200 },
    { year: 2026, diff: -300 },
  ])
  assert.equal(carry.available, 600)
  assert.deepEqual(carry.sources, [
    { year: 2024, amount: 300, expiresAfterYear: 2028 },
    { year: 2026, amount: 300, expiresAfterYear: 2030 },
  ])
})

test('minus scaduta dopo quattro anni non viene usata', () => {
  const carry = calculateDeclaredCarryForward(2030, [
    { year: 2025, diff: -9436.32 },
    { year: 2029, diff: -100 },
  ])
  assert.equal(carry.available, 100)
  assert.deepEqual(carry.sources, [
    { year: 2029, amount: 100, expiresAfterYear: 2033 },
  ])
})

test('nuova perdita si somma al residuo senza imponibile', () => {
  assert.deepEqual(applyCarryForward(-250, 1000), {
    gross: -250,
    available: 1000,
    used: 0,
    taxable: 0,
    remaining: 1250,
  })
})

test('una perdita più vecchia consuma prima la plus intermedia e preserva il lotto valido', () => {
  const carry = calculateDeclaredCarryForward(2029, [
    { year: 2024, diff: -100 },
    { year: 2025, diff: -100 },
    { year: 2026, diff: 100 },
    { year: 2027, diff: 0 },
    { year: 2028, diff: 0 },
  ])
  assert.equal(carry.available, 100)
  assert.deepEqual(carry.sources, [{ year: 2025, amount: 100, expiresAfterYear: 2029 }])
})

test('la completezza parte dalla baseline fiscale autorevole 2025', () => {
  assert.match(taxRoute, /DECLARED_TAX_HISTORY_BASELINE_YEAR = 2025/)
  assert.match(taxRoute, /BETWEEN \? AND \? AND user_id = \?/)
  assert.match(taxRoute, /args: \[DECLARED_TAX_HISTORY_BASELINE_YEAR, year - 1, userId\]/)
  assert.match(taxRoute, /for \(let required = DECLARED_TAX_HISTORY_BASELINE_YEAR; required < year; required\+\+\)/)
})
