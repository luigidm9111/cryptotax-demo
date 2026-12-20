import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { computePnlSummary, PNL_TRANSACTION_TYPES, PNL_EXCLUDED_LABELS } from '../lib/pnl.ts'
import { computeLifo } from '../lib/lifo.ts'
import {
  aggregateNullable,
  aggregateFromSql,
  buildDeclarativeExportGate,
} from '../lib/tax-integrity.ts'
import {
  FISCAL_YEAR_MAX,
  FISCAL_YEAR_MIN,
  fiscalYearBounds,
  getTaxPolicy,
} from '../lib/tax-policy.ts'
import { assessPortfolioValuation } from '../lib/portfolio-valuation.ts'

const pdfRoute = await readFile(new URL('../app/api/tax-report/pdf/route.ts', import.meta.url), 'utf8')
const taxRoute = await readFile(new URL('../app/api/tax-report/route.ts', import.meta.url), 'utf8')
const dashboardRoute = await readFile(new URL('../lib/dashboard-response.ts', import.meta.url), 'utf8')

const tx = (id, date, values = {}) => ({
  id,
  date,
  type: 'exchange',
  label: null,
  source: 'audit_fixture',
  ...values,
})

test('income con received_value_eur è valorizzato; NULL assoluto resta parziale', () => {
  // Riga income con net_value null ma received_value_eur reale: valore derivato (86).
  // Non è zero certo, è il controvalore EUR prezzato reale. Una tx disposal reale
  // (pnl 100) rende il dataset osservato, evitando lo stato unavailable.
  const summary = computePnlSummary([
    tx(1, '2026-01-01', {
      type: 'exchange', pnlRealized: 100, receivedValueEur: 100, sentValueEur: 0,
    }),
    tx(2, '2026-01-01', {
      type: 'crypto_deposit',
      label: 'cashback',
      receivedCurrency: 'USDC',
      receivedAmount: 100,
      receivedValueEur: 86,
      netValue: null,
      pnlRealized: null,
    }),
  ])
  assert.equal(summary.cashback, 86)
  assert.equal(summary.integrity.status, 'complete')

  // Riga income senza alcun controvalore reale: resta null (mai zero inventato).
  const partial = computePnlSummary([
    tx(3, '2026-01-01', {
      type: 'exchange', pnlRealized: 100, receivedValueEur: 100, sentValueEur: 0,
    }),
    tx(4, '2026-01-01', {
      type: 'crypto_deposit',
      label: 'cashback',
      receivedCurrency: 'UNKNOWN',
      receivedAmount: 50,
      receivedValueEur: null,
      netValue: null,
      pnlRealized: null,
    }),
  ])
  assert.equal(partial.cashback, null)
  assert.equal(partial.taxDue, null)
  assert.equal(partial.integrity.status, 'partial')
  assert.ok(partial.integrity.warnings.length > 0)
})

test('policy fiscale e confini anno sono condivisi e deterministici', () => {
  assert.equal(FISCAL_YEAR_MIN, 2020)
  assert.equal(FISCAL_YEAR_MAX, 2100)
  assert.deepEqual(fiscalYearBounds(2026), {
    start: '2026-01-01',
    endExclusive: '2027-01-01',
  })
  assert.equal(getTaxPolicy(2025).capitalGainsRate, null)
  assert.equal(getTaxPolicy(2025).capitalGainsStatus, 'unsupported')
  assert.equal(getTaxPolicy(2025, 'ordinary_crypto').incomeTreatment, 'configured')
  assert.equal(getTaxPolicy(2026, 'ordinary_crypto').incomeTreatment, 'configured')
  assert.equal(getTaxPolicy(2025, 'qualified_eur_emoney').capitalGainsRate, 0.26)
  assert.equal(getTaxPolicy(2026, 'ordinary_crypto').capitalGainsRate, 0.33)
  assert.equal(getTaxPolicy(2022).threshold, 51645.69)
  assert.equal(getTaxPolicy(2022).thresholdStatus, 'legacy')
  assert.equal(getTaxPolicy(2023).threshold, 2000)
  assert.equal(getTaxPolicy(2023).thresholdStatus, 'legacy')
  assert.equal(getTaxPolicy(2024).threshold, 2000)
  assert.equal(getTaxPolicy(2024).thresholdStatus, 'legacy')
  assert.equal(getTaxPolicy(2025).threshold, 0)
  assert.equal(getTaxPolicy(2025).thresholdStatus, 'eliminated')
  assert.equal(getTaxPolicy(2026).threshold, 0)
  assert.equal(getTaxPolicy(2026).thresholdStatus, 'eliminated')
  assert.equal(getTaxPolicy(2026, 'qualified_eur_emoney').capitalGainsRate, 0.26)
  assert.equal(getTaxPolicy(2026).incomeTreatment, 'unsupported')
})

test('aggregate multi-asset 2026 qualificato come ordinary_crypto applica il 33%', () => {
  const summary = computePnlSummary([
    tx(1, '2026-01-01', { pnlRealized: 100, netValue: 100, receivedValueEur: 100 }),
  ], 2026)
  assert.equal(summary.integrity.status, 'complete')
  assert.equal(summary.netTaxable, 100)
  assert.equal(summary.taxDue, 33)
})

test('export dichiarativo si blocca su dati incompleti ma il raw resta disponibile', () => {
  const gate = buildDeclarativeExportGate({
    hasDeclaredSnapshot: false,
    missingMetrics: ['transactions.net_value'],
    portfolioStatus: 'partial',
    carryForwardComplete: true,
    policyReady: true,
  })
  assert.equal(gate.allowed, false)
  assert.equal(gate.rawExportAllowed, true)
  assert.ok(gate.reasons.some(reason => reason.includes('net_value')))

  const declared = buildDeclarativeExportGate({
    hasDeclaredSnapshot: true,
    missingMetrics: ['transactions.net_value'],
    portfolioStatus: 'partial',
    carryForwardComplete: false,
    policyReady: false,
  })
  assert.equal(declared.allowed, true)
  assert.equal(declared.source, 'declared_snapshot')
})

test('snapshot dichiarato parziale non bypassa il gate PDF finale', () => {
  const gate = buildDeclarativeExportGate({
    hasDeclaredSnapshot: true,
    declaredSnapshotComplete: false,
    missingMetrics: [],
    portfolioStatus: 'complete',
    carryForwardComplete: true,
    policyReady: false,
  })
  assert.equal(gate.allowed, false)
  assert.equal(gate.source, 'computed')
  assert.match(pdfRoute, /finalExport && draft/)
  assert.match(pdfRoute, /status: 409/)
})

test('swap LIFO trasferisce il costo e dispone prima di acquisire il wrapper', () => {
  const result = computeLifo([
    tx(1, '2026-01-01', {
      receivedCurrency: 'AAA', receivedAmount: 1, receivedValueEur: 100,
    }),
    tx(2, '2026-02-01', {
      label: 'swap',
      sentCurrency: 'AAA', sentAmount: 1, sentValueEur: 150,
      receivedCurrency: 'BBB', receivedAmount: 1, receivedValueEur: 150,
    }),
    tx(3, '2026-03-01', {
      sentCurrency: 'BBB', sentAmount: 1, sentValueEur: 180,
    }),
  ])
  assert.equal(result.sales.find(sale => sale.transactionId === 2)?.costBasis, 100)
  assert.equal(result.sales.find(sale => sale.transactionId === 3)?.costBasis, 100)
  assert.equal(result.capitalGainsNet, 80)
  assert.equal(result.incomplete, false)

  const wrapper = computeLifo([
    tx(1, '2026-01-01', {
      receivedCurrency: 'ETH', receivedAmount: 1, receivedValueEur: 100,
    }),
    tx(2, '2026-02-01', {
      label: 'swap',
      sentCurrency: 'WETH', sentAmount: 1, sentValueEur: 150,
      receivedCurrency: 'ETH', receivedAmount: 1, receivedValueEur: 150,
    }),
    tx(3, '2026-03-01', {
      sentCurrency: 'ETH', sentAmount: 1, sentValueEur: 180,
    }),
  ])
  assert.equal(wrapper.sales.find(sale => sale.transactionId === 2)?.costBasis, 100)
  assert.equal(wrapper.sales.find(sale => sale.transactionId === 3)?.costBasis, 100)
})

test('costo LIFO mancante produce warning e risultato non certificabile', () => {
  const result = computeLifo([
    tx(1, '2026-01-01', {
      receivedCurrency: 'ETH', receivedAmount: 1, receivedValueEur: null,
    }),
    tx(2, '2026-02-01', {
      sentCurrency: 'ETH', sentAmount: 1, sentValueEur: 2000,
    }),
  ])
  assert.equal(result.incomplete, true)
  assert.equal(result.capitalGainsNet, null)
  assert.ok(result.warnings.some(warning => warning.code === 'missing_cost_basis'))
})

test('valutazione senza prezzo affidabile non usa fallback e resta unavailable/partial', () => {
  const valuation = assessPortfolioValuation(
    [{ currency: 'UNPRICED', qty: 2 }],
    {},
  )
  assert.equal(valuation.total, null)
  assert.equal(valuation.status, 'unavailable')
  assert.equal(valuation.holdings[0].valueEur, null)
  assert.equal(valuation.holdings[0].priceSource, 'unavailable')
})

test('depositi e fee non pertinenti non rendono incompleto il PnL imponibile', () => {
  const summary = computePnlSummary([
    tx(1, '2026-01-01', { type: 'crypto_deposit', pnlRealized: null, netValue: null }),
    tx(2, '2026-01-02', { type: 'exchange', pnlRealized: 100 }),
    tx(3, '2026-01-03', { type: 'crypto_withdrawal', label: 'loan_fee', netValue: null, pnlRealized: null }),
  ], 2026)
  assert.equal(summary.pnlRealized, 100)
  assert.equal(summary.integrity.status, 'complete')
  assert.equal(summary.netTaxable, 100)
})

test('tipi PnL fiscali sono categorie di realizzo esplicite e allineate alla query', () => {
  assert.deepEqual(PNL_TRANSACTION_TYPES, ['exchange', 'sell'])
  for (const label of PNL_EXCLUDED_LABELS) assert.match(taxRoute, new RegExp(`'${label}'`))
  assert.match(taxRoute, /type IN \('exchange','sell'\)/)

  const summary = computePnlSummary([
    tx(1, '2026-01-01', { type: 'buy', pnlRealized: 900 }),
    tx(2, '2026-01-02', { type: 'crypto_withdrawal', pnlRealized: 700 }),
    tx(3, '2026-01-03', { type: 'transfer', pnlRealized: 500 }),
    tx(4, '2026-01-04', { type: 'crypto_deposit', pnlRealized: 300 }),
    tx(5, '2026-01-05', { type: 'exchange', pnlRealized: 100 }),
    tx(6, '2026-01-06', { type: 'sell', pnlRealized: -25 }),
  ], 2026)
  assert.equal(summary.pnlRealized, 75)
  assert.equal(summary.netTaxable, 75)
  assert.equal(summary.integrity.status, 'complete')
})

test('warning LIFO su lotto mai ceduto non invalida plusvalenze già determinate', () => {
  const result = computeLifo([
    tx(1, '2026-01-01', { receivedCurrency: 'AAA', receivedAmount: 1, receivedValueEur: 100 }),
    tx(2, '2026-02-01', { sentCurrency: 'AAA', sentAmount: 1, sentValueEur: 150 }),
    tx(3, '2026-03-01', { receivedCurrency: 'BBB', receivedAmount: 1, receivedValueEur: null }),
  ])
  assert.equal(result.capitalGainsNet, 50)
  assert.equal(result.totalProceeds, 150)
  assert.ok(result.warnings.some(warning => warning.code === 'missing_acquisition_value'))
})

test('conteggi SQL incoerenti vengono limitati al totale', () => {
  const metric = aggregateFromSql(10, 2, 9)
  assert.equal(metric.count, 2)
  assert.equal(metric.missingCount, 2)
  assert.equal(metric.presentCount, 0)
})

test('quantità portfolio non finite restano non disponibili', () => {
  const valuation = assessPortfolioValuation(
    [{ currency: 'BAD', qty: Number.NaN }],
    { BAD: { price: 2, source: 'fixture' } },
  )
  assert.equal(valuation.total, null)
  assert.equal(valuation.status, 'unavailable')
  assert.equal(valuation.holdings[0].valueEur, null)
})

test('dashboard fiscale applica sempre isolamento per user_id', () => {
  assert.match(dashboardRoute, /eq\(transactions\.userId, user\.id\)/)
  assert.equal((dashboardRoute.match(/eq\(transactions\.userId, user\.id\)/g) ?? []).length, 1)
})

test('export text e snapshot Quadro W incompleto producono bozza e falliscono solo final', () => {
  assert.match(taxRoute, /finalExport && !report\.exportGate\.allowed[\s\S]*status: 409/)
  assert.match(taxRoute, /formatObservedEvidence/)
  // For a declared Quadro W, impostaDovuta is derived from the declared
  // average value x patrimony rate when not stored explicitly (pre-hardening
  // behaviour) — it is never required as an additional snapshot field.
  assert.match(taxRoute, /declaredWImposta/)
  assert.doesNotMatch(taxRoute, /declW\.impostaDovuta\)[\s\S]{0,20}\?\?/)
})

test('CG senza pnl_realized ma con entrambi i controvalori è derivato (received-sent)', () => {
  const summary = computePnlSummary([
    tx(1, '2026-01-01', {
      type: 'exchange', pnlRealized: null,
      receivedValueEur: 150, sentValueEur: 100,
    }),
  ], 2026)
  assert.equal(summary.pnlRealized, 50)
  assert.equal(summary.netTaxable, 50)
  assert.equal(summary.integrity.status, 'complete')
})

test('CG senza controvalori reali resta null (fail-closed, mai zero)', () => {
  const summary = computePnlSummary([
    tx(1, '2026-01-01', { type: 'exchange', pnlRealized: null, receivedValueEur: null, sentValueEur: 100 }),
  ], 2026)
  assert.equal(summary.pnlRealized, null)
  assert.equal(summary.netTaxable, null)
  assert.equal(summary.integrity.status, 'partial')
})

test('report usa received_value_eur come fallback per income quando net_value null', () => {
  assert.match(taxRoute, /COALESCE\(net_value, received_value_eur, sent_value_eur\)/)
  assert.match(taxRoute, /CASE WHEN received_value_eur IS NOT NULL AND sent_value_eur IS NOT NULL[\s\S]{0,40}received_value_eur - sent_value_eur/)
})
