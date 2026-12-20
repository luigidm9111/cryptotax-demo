import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { buildPortfolioResponse } from '@/lib/portfolio-response'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('tax-report', (req, userId) => calculate(req, { id: userId }))
import { calculateDeclaredCarryForward, applyCarryForward } from '@/lib/tax-carryforward.mjs'
import {
  FISCAL_YEAR_MAX,
  FISCAL_YEAR_MIN,
  fiscalYearBounds,
  getTaxPolicy,
  parseFiscalYear,
} from '@/lib/tax-policy'
import {
  aggregateFromSql,
  aggregateNullable,
  buildDeclarativeExportGate,
  mergeIntegrityStatuses,
  type IntegrityStatus,
  type NullableAggregate,
} from '@/lib/tax-integrity'
import { computeMissingPnlFallback } from '@/lib/missing-pnl-fallback'
import { dashboardUnrealized } from '@/lib/dashboard-unrealized.mjs'

// Righe identiche registrate due volte dalla sync on-chain (stesso conto, hash,
// tipo, etichetta, valute e importi): nel report fiscale contano una volta sola.
// Le righe senza hash (CSV/API exchange) non vengono mai toccate.
const DEDUP_TRANSACTIONS = `(SELECT * FROM (
  SELECT t.*, ROW_NUMBER() OVER (
    PARTITION BY CASE WHEN t.tx_hash IS NOT NULL AND t.tx_hash != ''
      THEN json_array(t.wallet_id, lower(t.tx_hash), t.type, t.label, t.sent_currency, t.received_currency,
                      COALESCE(t.sent_amount, 0), COALESCE(t.received_amount, 0))
      ELSE 'id:' || CAST(t.id AS TEXT) END
    ORDER BY t.id) AS dup_rank
  FROM transactions t WHERE t.user_id = ?
) WHERE dup_rank = 1)`

initDb()

// First authoritative crypto declaration stored by this application. Carry
// history is considered complete only when every year from this baseline is
// present; years before it are intentionally outside the declared ledger.
export const DECLARED_TAX_HISTORY_BASELINE_YEAR = 2025

/** Reference ordinary schedule; a report must still qualify its assets. */
export function taxRate(year: number): number {
  return getTaxPolicy(year, 'ordinary_crypto').ordinaryCapitalGainsRate
}

function finiteOrNull(value: unknown): number | null {
  if (value == null) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function finiteOrZero(value: unknown): number {
  return finiteOrNull(value) ?? 0
}

function sqlAggregate(
  row: Record<string, unknown>,
  valueKey: string,
  countKey: string,
  presentKey: string,
): NullableAggregate {
  const count = Math.max(0, Number(row[countKey] ?? 0) || 0)
  const present = Math.max(0, Number(row[presentKey] ?? 0) || 0)
  return aggregateFromSql(row[valueKey], count, Math.max(0, count - present))
}

function integrityForMetrics(metrics: Record<string, NullableAggregate>, observedData: boolean) {
  const missingFields = Object.entries(metrics)
    .filter(([, metric]) => metric.missingCount > 0)
    .map(([name]) => name)
  const warnings = missingFields.map(name => `${name}: dati mancanti; totale osservato non certificabile`)
  const status = mergeIntegrityStatuses(
    Object.values(metrics).map(metric => metric.status),
    observedData,
  )
  return { status, missingFields, warnings, metrics }
}

function nullableSum(values: Array<number | null>): number | null {
  return values.every(value => value != null)
    ? values.reduce((sum, value) => sum + (value as number), 0)
    : null
}

// Estratto in funzione riusabile: stessa identica fonte di calcolo per JSON,
// .txt, PDF ed Excel — nessuna interpretazione divergente tra i formati di export.
async function declaredCarryForwardForYear(year: number, userId: number) {
  const rows = (await client.execute({
    sql: `SELECT year, data FROM tax_snapshots
          WHERE CAST(year AS INTEGER) BETWEEN ? AND ? AND user_id = ?
          ORDER BY CAST(year AS INTEGER) ASC`,
    args: [DECLARED_TAX_HISTORY_BASELINE_YEAR, year - 1, userId],
  })).rows

  const annualResults = rows.flatMap(row => {
    try {
      const data = JSON.parse(String(row.data ?? '{}'))
      const diff = Number(data?.dichiarazione?.quadroT?.diff)
      return Number.isFinite(diff) ? [{ year: Number(row.year), diff }] : []
    } catch {
      return []
    }
  })
  if (year <= DECLARED_TAX_HISTORY_BASELINE_YEAR) {
    return { available: 0, sources: [], incomplete: false }
  }
  if (annualResults.length === 0) {
    return { available: 0, sources: [], incomplete: true }
  }
  const availableYears = new Set(annualResults.map(item => item.year))
  for (let required = DECLARED_TAX_HISTORY_BASELINE_YEAR; required < year; required++) {
    if (!availableYears.has(required)) {
      return { available: 0, sources: [], incomplete: true }
    }
  }
  return { ...calculateDeclaredCarryForward(year, annualResults), incomplete: false }
}

export async function computeTaxReport(year: number, userId: number, prevLossOverride?: number) {
  const { start, endExclusive } = fiscalYearBounds(year)
  const policy = getTaxPolicy(year, 'ordinary_crypto')
  const ordinaryRate = policy.ordinaryCapitalGainsRate
  const declaredCarryForward = await declaredCarryForwardForYear(year, userId)
  const carryForwardComplete = prevLossOverride != null || !declaredCarryForward.incomplete
  const prevLoss = prevLossOverride ?? declaredCarryForward.available
  const periodArgs = [start, endExclusive, userId]

  // ────────────────────────────────────────────────
  // 1. CALCOLO DAL DB — NULL resta NULL, mai zero dichiarativo
  // ────────────────────────────────────────────────
  const [cgResult, futuresResult, incomeResult, txCountResult] = await Promise.all([
      // Capital gains uses pnl_realized when the importer computed it; otherwise,
      // when both real countervalues are present, it derives received-sent (same
      // LIFO definition). A disposal with no real value stays NULL (not zero).
      client.execute({
        sql: `SELECT
          ROUND(SUM(CASE WHEN cg_val > 0 THEN cg_val ELSE 0 END), 2) AS profit,
          ROUND(SUM(CASE WHEN cg_val < 0 THEN cg_val ELSE 0 END), 2) AS loss,
          ROUND(SUM(cg_val), 2) AS net,
          COUNT(*) AS count,
          COUNT(cg_val) AS present
        FROM (
          SELECT
            pnl_realized AS base,
            COALESCE(pnl_realized,
              (CASE WHEN received_value_eur IS NOT NULL AND sent_value_eur IS NOT NULL
                THEN received_value_eur - sent_value_eur ELSE NULL END)) AS cg_val
          FROM ${DEDUP_TRANSACTIONS}
          WHERE date >= ? AND date < ? AND user_id = ? AND type IN ('exchange','sell')
            AND (label IS NULL OR label NOT IN ('cost','fix_balance','assimilation','unrealized_minus','loan_fee','swap','to_pool','from_pool','card_purchase','transfer'))
        )`,
        args: [userId, ...periodArgs],
      }),
      client.execute({
        sql: `SELECT ROUND(SUM(pnl_realized), 2) AS net,
                     COUNT(*) AS count,
                     COUNT(pnl_realized) AS present
              FROM transactions
              WHERE date >= ? AND date < ? AND user_id = ? AND label = 'realized_gain'`,
        args: periodArgs,
      }),
      client.execute({
        sql: `SELECT
          SUM(CASE WHEN label = 'cashback' THEN income_val END) AS cashback,
          COUNT(CASE WHEN label = 'cashback' THEN 1 END) AS cashback_count,
          COUNT(CASE WHEN label = 'cashback' AND income_val IS NOT NULL THEN 1 END) AS cashback_present,
          SUM(CASE WHEN label = 'reward' THEN income_val END) AS reward,
          COUNT(CASE WHEN label = 'reward' THEN 1 END) AS reward_count,
          COUNT(CASE WHEN label = 'reward' AND income_val IS NOT NULL THEN 1 END) AS reward_present,
          SUM(CASE WHEN label = 'lending_interest' THEN income_val END) AS lending,
          COUNT(CASE WHEN label = 'lending_interest' THEN 1 END) AS lending_count,
          COUNT(CASE WHEN label = 'lending_interest' AND income_val IS NOT NULL THEN 1 END) AS lending_present,
          SUM(CASE WHEN label = 'cost' THEN ABS(COALESCE(net_value, received_value_eur)) END) AS cost,
          COUNT(CASE WHEN label = 'cost' THEN 1 END) AS cost_count,
          COUNT(CASE WHEN label = 'cost' AND COALESCE(net_value, received_value_eur) IS NOT NULL THEN 1 END) AS cost_present,
          SUM(CASE WHEN label = 'lost' THEN ABS(COALESCE(net_value, received_value_eur)) END) AS lost,
          COUNT(CASE WHEN label = 'lost' THEN 1 END) AS lost_count,
          COUNT(CASE WHEN label = 'lost' AND COALESCE(net_value, received_value_eur) IS NOT NULL THEN 1 END) AS lost_present,
          SUM(CASE WHEN label = 'loan_fee' THEN ABS(COALESCE(net_value, received_value_eur)) END) AS loan_fee,
          COUNT(CASE WHEN label = 'loan_fee' THEN 1 END) AS loan_fee_count,
          COUNT(CASE WHEN label = 'loan_fee' AND COALESCE(net_value, received_value_eur) IS NOT NULL THEN 1 END) AS loan_fee_present
        FROM (
          SELECT *,
            COALESCE(net_value, received_value_eur, sent_value_eur) AS income_val
          FROM ${DEDUP_TRANSACTIONS}
        )
        WHERE date >= ? AND date < ? AND user_id = ?`,
        args: [userId, ...periodArgs],
      }),
    client.execute({
      sql: `SELECT
        COUNT(*) AS count,
        COUNT(CASE WHEN pnl_realized IS NOT NULL
          OR net_value IS NOT NULL
          OR sent_value_eur IS NOT NULL
          OR received_value_eur IS NOT NULL THEN 1 END) AS observed
        FROM ${DEDUP_TRANSACTIONS} WHERE date >= ? AND date < ? AND user_id = ?`,
      args: [userId, ...periodArgs],
    }),
  ])

  const cgRow = cgResult.rows[0] as unknown as Record<string, unknown>
  const futuresRow = futuresResult.rows[0] as unknown as Record<string, unknown>
  const incomeRow = incomeResult.rows[0] as unknown as Record<string, unknown>
  const txCountRow = txCountResult.rows[0] as unknown as Record<string, unknown>
  // Rebind (Gnosis) Earn: resa lifetime verificata da 29 depositi/379 prelievi
  // reali del vault, non un saldo stimato. Nota solo nell'anno REBIND_EARN_YEAR:
  // non esiste una ricostruzione mese-per-mese verificata per altri anni.
  //
  // Ether.fi Liquid EURC (weEUR→EURC) NON è incluso qui: il 15/12/2026 avevo
  // provato ad aggiungerlo sommando payout EURC − burn weEUR dalle transazioni
  // reali (buildEtherfiLiquidEurcRewardsQuery), ma 13 prelievi su 14 mostrano
  // un mint di weEUR dall'indirizzo zero NELLA STESSA transazione del burn —
  // esattamente il pattern che un test preesistente (test/etherfi-liquid-
  // rewards.test.mjs, "deposit routing... is not a reward") protegge come
  // NON reddito. Non sono riuscito a verificare con certezza se quel mint sia
  // un vero deposito/bridge-in (quindi giusto escluderlo) o un dettaglio
  // tecnico del vault che non cambia la sostanza economica (giusto includerlo).
  // Finché non è chiaro, meglio ometterlo che inventare un numero: il reddito
  // Ether.fi Liquid resta DA VERIFICARE, non incluso nel Quadro T.
  const verifiedYieldMetric = aggregateNullable([0])

  const cgSqlMetric = sqlAggregate(cgRow, 'net', 'count', 'present')
  // Plusvalenze che la query SQL non vede: quote Ether.fi Liquid riscattate o
  // spese (registro LIFO dalle tx on-chain) e vendite cripto importate senza
  // pnl_realized (LIFO dell'app). Le righe SQL coinvolte valgono 0 nella query,
  // quindi qui si aggiungono senza doppio conteggio.
  const etherfiLiquid = { profit: 0, loss: 0, net: 0, count: 0 }
  const missingPnl = await computeMissingPnlFallback(client, userId, start, endExclusive)
  const extraGainNet = etherfiLiquid.net + missingPnl.net
  const cgMetric: NullableAggregate = {
    ...cgSqlMetric,
    value: cgSqlMetric.value == null ? null : cgSqlMetric.value + extraGainNet,
    observed: cgSqlMetric.observed + extraGainNet,
  }
  const cgProfitObserved = finiteOrZero(cgRow.profit) + etherfiLiquid.profit + missingPnl.profit
  const cgLossObserved = finiteOrZero(cgRow.loss) + etherfiLiquid.loss + missingPnl.loss
  const futuresMetric = sqlAggregate(futuresRow, 'net', 'count', 'present')
  const cashbackMetric = sqlAggregate(incomeRow, 'cashback', 'cashback_count', 'cashback_present')
  const rewardMetric = sqlAggregate(incomeRow, 'reward', 'reward_count', 'reward_present')
  const lendingMetric = sqlAggregate(incomeRow, 'lending', 'lending_count', 'lending_present')
  const costMetric = sqlAggregate(incomeRow, 'cost', 'cost_count', 'cost_present')
  const lostMetric = sqlAggregate(incomeRow, 'lost', 'lost_count', 'lost_present')
  const loanFeeMetric = sqlAggregate(incomeRow, 'loan_fee', 'loan_fee_count', 'loan_fee_present')
  const metrics = {
    capitalGains: cgMetric,
    futures: futuresMetric,
    cashback: cashbackMetric,
    reward: rewardMetric,
    lendingInterest: lendingMetric,
    cost: costMetric,
    lost: lostMetric,
    verifiedYield: verifiedYieldMetric,
  }
  const observedTransactionValues = Number(txCountRow.observed ?? 0) > 0
  const integrity = integrityForMetrics(metrics, observedTransactionValues)
  const txCount = Number(txCountRow.count ?? 0) || 0

  const cg = {
    profit: cgMetric.value == null ? null : cgProfitObserved,
    loss: cgMetric.value == null ? null : cgLossObserved,
    net: cgMetric.value,
  }
  const futNet = futuresMetric.value
  const cashback = cashbackMetric.value
  const reward = rewardMetric.value
  const lending = lendingMetric.value
  const verifiedYield = verifiedYieldMetric.value
  const income = nullableSum([cashback, reward, lending, verifiedYield])
  const cost = costMetric.value
  const lost = lostMetric.value
  const loanFee = loanFeeMetric.value
  const observedIncome = cashbackMetric.observed + rewardMetric.observed + lendingMetric.observed
    + verifiedYieldMetric.observed
  // Unica riga "guadagni crypto": spot + Ether.fi + futures realizzati, netti.
  const tradingObserved = cgMetric.observed + futuresMetric.observed
  const observedNetTaxable = Math.max(0, tradingObserved) + observedIncome
    - Math.max(0, -tradingObserved) - costMetric.observed - lostMetric.observed

  // ────────────────────────────────────────────────
  // 2. SNAPSHOT DICHIARATO E QUADRO W
  // ────────────────────────────────────────────────
  const snapRow = (await client.execute({
    sql: `SELECT data FROM tax_snapshots WHERE CAST(year AS INTEGER) = ? AND user_id = ?`,
    args: [year, userId],
  })).rows[0] as unknown as Record<string, unknown> | undefined
  let snap: {
    koinly?: Record<string, unknown>
    dichiarazione?: {
      quadroT?: { col1: number; col2: number; diff: number; imposta?: number }
      quadroW?: { valoreIniziale: number; valoreFinale: number; impostaDovuta?: number }
    }
    portafoglio?: Record<string, number>
    source?: string
  } | null = null
  try {
    snap = snapRow?.data ? JSON.parse(String(snapRow.data)) : null
  } catch {
    snap = null
  }

  const declW = snap?.dichiarazione?.quadroW
    const declT = snap?.dichiarazione?.quadroT
    const hasDeclaredSnapshot = Boolean(declT || declW)

    // For a declared Quadro W we retain an explicit stored impostaDovuta when
    // present; otherwise it is derived from the declared average value and the
    // patrimony rate (0.2%). This is the fixed IVAFE calculation the application
    // performed before the hardening and matches how the snapshot was produced.
    const declaredWImposta = finiteOrNull(declW?.impostaDovuta)
      ?? (declW != null
        && finiteOrNull(declW.valoreIniziale) != null
        && finiteOrNull(declW.valoreFinale) != null
          ? ((declW.valoreIniziale + declW.valoreFinale) / 2) * policy.patrimonyRate
          : null)

    const declaredSnapshotComplete = Boolean(
      declT && declW
        && [declT.col1, declT.col2, declT.diff, declW.valoreIniziale, declW.valoreFinale]
          .every(value => finiteOrNull(value) != null)
        && finiteOrNull(declaredWImposta) != null
        && (declT.diff <= 0 || finiteOrNull(declT.imposta) != null),
    )
  // Anno in corso: il valore "finale" è quello di oggi (stima aggiornata a ogni calcolo notturno).
  const today = new Date().toISOString().slice(0, 10)
  const endDate = `${year}-12-31` > today ? today : `${year}-12-31`
  // Stessa fonte della vista Portfolio (saldi correnti + storico): somma di tutti i conti dell'app.
  // IVAFE sul valore lordo detenuto: i debiti (righe negative, es. "DEBT: EURC"
  // del prestito Ether.fi) NON si sottraggono. Il Portfolio resta netto.
  let endPortfolio: { date?: string; holdings?: Array<{ currency: string; lastPrice: number; priceFresh?: boolean }> } | null = null
  const totalAt = async (date: string) => {
    const j = await (await buildPortfolioResponse(userId, new URLSearchParams({ date }))).json()
    if (date === endDate) endPortfolio = j
    const debts = Array.isArray(j?.holdings)
      ? j.holdings.reduce((s: number, h: { valueEur?: number }) => s + (Number(h?.valueEur) < 0 ? Number(h.valueEur) : 0), 0)
      : 0
    return Number(j?.totalEur) - debts
  }
  const [autoInitial, autoFinal] = await Promise.all([totalAt(`${year}-01-01`), totalAt(endDate)])
  const portfolioStatus: IntegrityStatus = declW ? 'complete' : 'partial'
  const portfolioObserved = {
    valoreIniziale: declW?.valoreIniziale ?? autoInitial,
    valoreFinale: declW?.valoreFinale ?? autoFinal,
    fonte: declW ? 'declared_snapshot' : 'computed_observed',
    status: portfolioStatus,
  }

  // Senza snapshot dichiarato il Quadro W è una STIMA dai dati disponibili (fonte:'stima'):
  // il gate resta in bozza (portfolioStatus 'partial'), quindi nessun export dichiarativo.
  const quadroW = declW ? {
      valoreIniziale: declW.valoreIniziale,
      valoreFinale: declW.valoreFinale,
      valoreMedia: (declW.valoreIniziale + declW.valoreFinale) / 2,
      aliquota: policy.patrimonyRate,
      impostaDovuta: declaredWImposta,
      fonte: 'dichiarato',
    } : Number.isFinite(autoInitial) && Number.isFinite(autoFinal) ? {
      valoreIniziale: autoInitial,
      valoreFinale: autoFinal,
      valoreMedia: (autoInitial + autoFinal) / 2,
      aliquota: policy.patrimonyRate,
      impostaDovuta: ((autoInitial + autoFinal) / 2) * policy.patrimonyRate,
      fonte: 'stima',
    } : null
  // Stima Quadro T con i dati osservati fino a oggi; senza storico minus dichiarato si assume 0 (dichiarato in `ipotesiMinusPregresse`).
  // Risultato Quadro T = trading + cashback + reward + lending − costi − cripto perse (tutto sommato, come dichiarato 2025);
  // le minus dichiarate degli anni precedenti (snapshot) compensano il positivo.
  const stimaCarry = applyCarryForward(observedNetTaxable, carryForwardComplete ? (prevLoss ?? 0) : 0)
  const stima = {
    aggiornatoAl: new Date().toISOString(),
    finoAl: endDate,
    parziale: endDate < `${year}-12-31`,
    ipotesiMinusPregresse: !carryForwardComplete,
    quadroT: {
      plusvalenze: cgProfitObserved,
      minusvalenze: cgLossObserved,
      futures: futuresMetric.observed,
      incomeCashbackRewardLending: observedIncome,
      costi: costMetric.observed,
      criptoPerse: lostMetric.observed,
      col1: Math.max(0, tradingObserved) + observedIncome,
      col2: Math.max(0, -tradingObserved) + costMetric.observed + lostMetric.observed,
      netto: observedNetTaxable,
      minusPregresseDisponibili: stimaCarry.available,
      minusPregresseUsate: stimaCarry.used,
      imponibile: stimaCarry.taxable,
      imposta: stimaCarry.taxable * ordinaryRate,
      minusDaRiportare: stimaCarry.remaining,
      dettaglioCalcolo: {
        etherfiLiquidPlusvalenze: etherfiLiquid.net,
        etherfiLiquidUscite: etherfiLiquid.count,
        venditeSenzaPnlRicalcolate: missingPnl.count,
        venditeCostoMancantePrudenziale: missingPnl.prudentialCount,
        venditeSenzaStoricoNonRicalcolate: missingPnl.skippedNoHistory,
        venditeSenzaPnlPlusvalenze: missingPnl.net,
        rendimentoRebind: verifiedYieldMetric.observed,
      },
    },
    quadroW,
  }

  // Solo riferimento/riconciliazione (metodo di aggregazione interno Koinly,
  // diverso da "dichiarato"): non alimenta imposta/diff, mai fonte vincolante.
  const koinly = snap?.koinly ? {
    capitalGains: {
      profit: finiteOrNull(snap.koinly.cgProfit),
      loss: finiteOrNull(snap.koinly.cgLoss),
      net: finiteOrNull(snap.koinly.cgNet),
    },
    futuresNet: finiteOrNull(snap.koinly.futuresNet),
    income: finiteOrNull(snap.koinly.income),
    costs: finiteOrNull(snap.koinly.costs),
  } : null

  const dichiarato = declT ? {
    quadroT: {
      col1: declT.col1,
      col2: declT.col2,
      diff: declT.diff,
      // A negative declared difference authoritatively means no T tax. For a
      // positive difference, do not recreate an amount absent from the snapshot.
      imposta: finiteOrNull(declT.imposta) ?? (declT.diff > 0 ? null : 0),
    },
    quadroW: declW ? {
          valoreIniziale: declW.valoreIniziale,
          valoreFinale: declW.valoreFinale,
          valoreMedia: (declW.valoreIniziale + declW.valoreFinale) / 2,
          impostaDovuta: declaredWImposta,
        } : null,
  } : null

  // ────────────────────────────────────────────────
  // 3. CARRY-FORWARD E SCENARI — niente imposta se policy/dati non pronti
  // ────────────────────────────────────────────────
  const priorLossForCalculation = carryForwardComplete ? prevLoss : null
  const conservativeCarry = cg.net != null && priorLossForCalculation != null
    ? applyCarryForward(cg.net, priorLossForCalculation)
    : null
  const conservativeIncomeTax = policy.incomeTreatment === 'configured' && income != null && policy.capitalGainsRate != null
    ? Math.max(0, income) * policy.capitalGainsRate
    : null
  const conservativeTradingTax = conservativeCarry && policy.capitalGainsRate != null
    ? conservativeCarry.taxable * policy.capitalGainsRate
    : null
  const conservativeTaxTotal = conservativeTradingTax != null && conservativeIncomeTax != null && quadroW?.impostaDovuta != null
    ? conservativeTradingTax + conservativeIncomeTax + quadroW.impostaDovuta
    : null

  const nettingGross = cg.net != null && income != null ? cg.net + income : null
  const nettingCarry = nettingGross != null && priorLossForCalculation != null
    ? applyCarryForward(nettingGross, priorLossForCalculation)
    : null
  const nettingTax = nettingCarry && policy.capitalGainsRate != null
    ? nettingCarry.taxable * policy.capitalGainsRate
    : null
  const nettingTaxTotal = nettingTax != null && quadroW?.impostaDovuta != null ? nettingTax + quadroW.impostaDovuta : null

  const declaredTaxDue = dichiarato?.quadroT?.imposta == null && dichiarato?.quadroW?.impostaDovuta == null
    ? null
    : (dichiarato?.quadroT?.imposta ?? 0) + (dichiarato?.quadroW?.impostaDovuta ?? 0)
  const taxDue = hasDeclaredSnapshot ? declaredTaxDue : null
  const policyReady = policy.capitalGainsStatus === 'configured' && policy.incomeTreatment === 'configured'
  const exportGate = buildDeclarativeExportGate({
    hasDeclaredSnapshot,
    declaredSnapshotComplete,
    missingMetrics: integrity.missingFields,
    portfolioStatus,
    carryForwardComplete,
    policyReady,
  })

  return {
    year: String(year),
    // Reference schedule only. `policy.capitalGainsRate` is deliberately null
    // for this unqualified multi-asset aggregate.
    taxRate: ordinaryRate,
    taxDue,
    transactions: txCount,
    generatedAt: new Date().toISOString(),
    policy,
    integrity,
    exportGate,
    observed: {
      transactions: txCount,
      relevantTransactions: Number(txCountRow.observed ?? 0) || 0,
      capitalGains: {
        profit: finiteOrZero(cgRow.profit),
        loss: finiteOrZero(cgRow.loss),
        net: cgMetric.observed,
      },
      futuresNet: futuresMetric.observed,
      cashback: cashbackMetric.observed,
      reward: rewardMetric.observed,
      lending: lendingMetric.observed,
      income: observedIncome,
      cost: costMetric.observed,
      lost: lostMetric.observed,
      loanFee: loanFeeMetric.observed,
      netTaxable: observedNetTaxable,
      portfolio: portfolioObserved,
    },
    computed: { cg, futNet, cashback, reward, lending, income, cost, lost, loanFee },
    // Riquadro "Sintesi" della pagina: SOLO lettura dei valori già calcolati sopra (nessun totale fiscale dipende da qui).
    sintesi: buildSintesi({
      plusvalenze: cgProfitObserved, minusvalenze: cgLossObserved, futures: futuresMetric.observed,
      cashback: cashbackMetric.observed, rewards: rewardMetric.observed,
      portfolio: endPortfolio, partial: endDate < `${year}-12-31`,
    }),
    prevLossInput: priorLossForCalculation,
    priorCarryForward: {
      available: priorLossForCalculation,
      source: prevLossOverride == null ? 'dichiarazioni_precedenti' : 'override',
      sources: prevLossOverride == null ? declaredCarryForward.sources : [],
      incomplete: !carryForwardComplete,
    },
    scenari: {
      conservativo: {
        tradingNet: cg.net,
        incomeTotale: income,
        prevLossUsed: conservativeCarry?.used ?? null,
        taxableTrading: conservativeCarry?.taxable ?? null,
        impostaTrading: conservativeTradingTax,
        impostaIncome: conservativeIncomeTax,
        carryForward: conservativeCarry?.remaining ?? null,
        impostaTotale: conservativeTaxTotal,
      },
      netting: {
        tradingNet: cg.net,
        incomeTotale: income,
        nettoLordo: nettingGross,
        prevLossUsed: nettingCarry?.used ?? null,
        nettoTotale: nettingCarry?.taxable ?? null,
        impostaQuadroT: nettingTax,
        carryForward: nettingCarry?.remaining ?? null,
        impostaTotale: nettingTaxTotal,
      },
    },
    quadroW,
    stima,
    koinly,
    dichiarato,
    portafoglio: snap?.portafoglio ?? null,
  }
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const year = parseFiscalYear(req.nextUrl.searchParams.get('year') ?? String(new Date().getFullYear()))
  if (year == null) return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  const loss = req.nextUrl.searchParams.get('prevLoss')
  if (loss != null && (!Number.isFinite(Number(loss)) || Number(loss) < 0)) return NextResponse.json({ error: 'Minusvalenza pregressa non valida' }, { status: 400 })
  return readDerivedResponse('tax-report', user.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, user: { id: number }) {
  const yearParam = req.nextUrl.searchParams.get('year') ?? String(new Date().getFullYear())
  const year = parseFiscalYear(yearParam)
  if (year == null || year < FISCAL_YEAR_MIN || year > FISCAL_YEAR_MAX) {
    return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  }
  const prevLossParam = req.nextUrl.searchParams.get('prevLoss')
  let prevLoss: number | undefined
  if (prevLossParam != null) {
    const parsed = Number(prevLossParam)
    if (!Number.isFinite(parsed) || parsed < 0) {
      return NextResponse.json({ error: 'Minusvalenza pregressa non valida' }, { status: 400 })
    }
    prevLoss = parsed
  }
  const report = await computeTaxReport(year, user.id, prevLoss)

  const fmtParam = req.nextUrl.searchParams.get('format')
  const finalExport = req.nextUrl.searchParams.get('final') === '1'
  if (fmtParam === 'text') {
    if (finalExport && !report.exportGate.allowed) {
      return NextResponse.json({ error: 'Export dichiarativo bloccato', status: report.exportGate.status, reasons: report.exportGate.reasons }, { status: 409 })
    }
    return new NextResponse(formatText(report, req.nextUrl.searchParams.get('netting') === 'true'), {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="report_fiscale_${year}.txt"`,
      },
    })
  }
  return NextResponse.json(report)
}

export function f(n: number | null | undefined) {
  return n == null ? 'non disponibile' : n.toFixed(2).replace('.', ',')
}

function formatObservedEvidence(r: Record<string, any>): string {
  const observed = (r.observed ?? {}) as Record<string, any>
  const metrics = ((r.integrity as Record<string, any> | undefined)?.metrics ?? {}) as Record<string, any>
  const rows = [
    { label: 'Cashback', observed: observed.cashback, metric: metrics.cashback },
    { label: 'Reward', observed: observed.reward, metric: metrics.reward },
    { label: 'Lending interest', observed: observed.lending, metric: metrics.lendingInterest },
  ]
  const lines = rows.map(({ label, observed: observedValue, metric }) => {
    const count = Number(metric?.count ?? 0) || 0
    const presentCount = Number(metric?.presentCount ?? 0) || 0
    const missingCount = Number(metric?.missingCount ?? Math.max(0, count - presentCount)) || 0
    return `${label}: osservato € ${f(observedValue)} · certificabile € ${f(metric?.value)} · presenti ${presentCount}/${count} · mancanti ${missingCount} · stato ${metric?.status ?? 'non disponibile'}`
  })
  const reasons = Array.isArray(r.exportGate?.reasons) && r.exportGate.reasons.length > 0
    ? `Motivi blocco: ${(r.exportGate.reasons as string[]).join('; ')}`
    : 'Nessun motivo di blocco dichiarativo.'
  const heading = r.exportGate?.status === 'blocked'
    ? 'BOZZA / STIMA NON DICHIARATIVA'
    : 'EVIDENZA DI COPERTURA (metrica separata dal certificabile)'
  return [
    heading,
    'I valori osservati includono dati importati/etichettati; il valore certificabile resta non disponibile se la copertura è incompleta.',
    ...lines,
    reasons,
  ].join('\n')
}

function formatText(r: Record<string, any>, netting: boolean): string {
  const rate = Math.round(Number(r.taxRate ?? 0.26) * 100)
  const c = r.computed as Record<string, any>
  const s = (r.scenari as Record<string, Record<string, any>>)[netting ? 'netting' : 'conservativo']
  const w = r.quadroW as Record<string, any> | null
  const k = r.koinly as Record<string, any> | null
  const d = r.dichiarato as { quadroT?: { col1: number; col2: number; diff: number; imposta: number | null }; quadroW?: { valoreIniziale: number; valoreFinale: number; valoreMedia: number; impostaDovuta: number | null } | null } | null
  const year = r.year as string
  const mode = netting ? 'Netting (Art. 67 c.1 c-ter — redditi diversi unificati)' : 'Conservativo (trading e income separati)'
  const draft = r.exportGate?.status === 'blocked'
  const observedEvidence = formatObservedEvidence(r)

  if (d?.quadroT) {
    return `
===================================================
REPORT FISCALE CRYPTO — ANNO ${year}${draft ? '  [BOZZA / STIMA NON DICHIARATIVA]' : '  [DICHIARATO]'}
Generato: ${new Date().toLocaleString('it-IT')}
${draft ? 'Fonte: dati osservati/importati; export dichiarativo non autorizzato' : 'Fonte autorevole: valori della dichiarazione presentata'}
===================================================
${observedEvidence}

QUADRO T — Sezione II (Art. 67 c.1 c-ter TUIR)
Plusvalenze/Minusvalenze da valute virtuali
---------------------------------------------------
Col. 1 — Corrispettivi/Plusvalenze:  € ${f(d.quadroT.col1)}
Col. 2 — Costo riconosciuto:         € ${f(d.quadroT.col2)}
────────────────────────────────────────────
Differenza (plus/minus netta):       € ${f(d.quadroT.diff)}
Imposta dovuta:                      € ${f(d.quadroT.imposta)}

QUADRO W — Monitoraggio patrimoniale (IVAFE 0,2%)
---------------------------------------------------
${d.quadroW ? `Valore al 01/01/${year}:              € ${f(d.quadroW.valoreIniziale)}
Valore al 31/12/${year}:              € ${f(d.quadroW.valoreFinale)}
Valore medio:                        € ${f(d.quadroW.valoreMedia)}
Imposta patrimoniale (0,2%):         € ${f(d.quadroW.impostaDovuta)}` : '(non disponibile)'}

---------------------------------------------------
VERIFICA ALGORITMO (ricalcolo dal DB, non vincolante)
Capital gains osservati: € ${f((r.observed as Record<string, any>).capitalGains.net)}
${k ? `Capital gains Koinly:               € ${f((k.capitalGains as Record<string, any>).net)}` : ''}
⚠ I valori dichiarati sopra sono la fonte ufficiale dell'export.
`.trim()
  }

  return `
===================================================
REPORT FISCALE CRYPTO — ANNO ${year}
Generato: ${new Date().toLocaleString('it-IT')}
Aliquota ordinaria di riferimento: ${rate}% · Soglia eliminata dal 2025
Modalità: ${mode}
Policy aggregate: ${r.policy?.capitalGainsStatus ?? 'unsupported'}
===================================================
${observedEvidence}

QUADRO T — Sezione II (Art. 67 c.1 c-ter TUIR)
Plusvalenze/Minusvalenze da valute virtuali
---------------------------------------------------
Capital gains (exchange/sell):  € ${f(s.tradingNet)}
${r.priorCarryForward && (r.priorCarryForward as { available: number | null }).available != null
  ? `Minus dichiarate precedenti:     € ${f((r.priorCarryForward as { available: number }).available)}\nMinus compensate:                 € ${f(s.prevLossUsed)}\n`
  : ''}
${netting ? `+ Income (cashback/reward/lending): € ${f(s.incomeTotale)}
────────────────────────────────────────────
Imponibile dopo compensazione:  € ${f(s.nettoTotale)}
` : ''}Imposta dovuta:                  € ${f(netting ? s.impostaQuadroT : s.impostaTrading)}

${!netting ? `REDDITI DA CRIPTO (dichiarati separatamente)
---------------------------------------------------
Cashback:                       € ${f(c.cashback as number | null)}
Reward / Staking:               € ${f(c.reward as number | null)}
Lending Interest:               € ${f(c.lending as number | null)}
Totale income:                  € ${f(c.income as number | null)}
Imposta income:                 € ${f(s.impostaIncome)}
` : ''}
QUADRO W — Monitoraggio patrimoniale
(Art. 4 D.L. 167/1990 — 0,2% sul valore cripto)
---------------------------------------------------
Valore al 01/01/${year}:              € ${f(w?.valoreIniziale)}
Valore al 31/12/${year}:              € ${f(w?.valoreFinale)}
Valore medio:                   € ${f(w?.valoreMedia)}
Imposta patrimoniale (0,2%):    € ${f(w?.impostaDovuta)}

RIEPILOGO IMPOSTE ${year}
===================================================
TOTALE IMPOSTE DOVUTE:          € ${f(s.impostaTotale)}
===================================================
${r.exportGate?.status === 'blocked' ? `⚠ Export dichiarativo bloccato: ${(r.exportGate.reasons as string[]).join('; ')}` : ''}
⚠ Valori da verificare con commercialista specializzato in cripto
`.trim()
}

// PnL non realizzato = Σ (prezzo − costo medio) × qty sulle posizioni aperte alla data di fine periodo
// (stessa funzione e stessi filtri del riquadro "PnL non realizzato" della Dashboard: niente spam, stable/fiat,
// posizioni senza costo documentato). Anno in corso: prezzi live della fotografia di oggi; anni chiusi: ultimo prezzo
// registrato nel DB alla data di fine anno (il DB non ha serie storiche di mercato). Se manca un prezzo → null (mai 0 inventato).
export function buildSintesi(i: {
  plusvalenze: number; minusvalenze: number; futures: number; cashback: number; rewards: number
  portfolio: { date?: string; holdings?: Array<{ currency: string; lastPrice: number; priceFresh?: boolean }> } | null
  partial: boolean
}) {
  let nonRealizzato: { totale: number | null; stato: string; data: string | null; mancanti: string[] } =
    { totale: null, stato: 'unavailable', data: null, mancanti: [] }
  try {
    const p = i.portfolio
    if (p?.date && Array.isArray(p.holdings)) {
      const prices = Object.fromEntries(p.holdings
        .filter(h => Number.isFinite(h.lastPrice) && h.lastPrice > 0 && (!i.partial || h.priceFresh === true))
        .map(h => [h.currency, { price: h.lastPrice, source: 'snapshot' }]))
      const u = dashboardUnrealized({ date: p.date, today: p.date, portfolio: p, prices }) as { total: number | null; status: string; missingCurrencies?: string[] }
      nonRealizzato = { totale: u.total, stato: u.status, data: p.date, mancanti: u.missingCurrencies ?? [] }
    }
  } catch { /* resta non disponibile */ }
  return {
    realizzato: { plusvalenze: i.plusvalenze, minusvalenze: i.minusvalenze, futures: i.futures, totale: i.plusvalenze + i.minusvalenze + i.futures },
    nonRealizzato,
    cashback: i.cashback,
    rewards: i.rewards,
  }
}
