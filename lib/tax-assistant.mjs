import { calculateDeclaredCarryForward } from './tax-carryforward.mjs'

export const ASSISTANT_DISCLAIMER_IT =
  'Non costituisce consulenza fiscale, legale o contabile. Verifica sempre dati e adempimenti con un commercialista abilitato.'

export const ASSISTANT_DISCLAIMER_EN =
  'This does not constitute tax, legal, or accounting advice. Always verify figures and filings with a qualified tax advisor.'

export const DEFAULT_SUGGESTIONS_IT = [
  'Riassumi Quadro T e W',
  'Quali anomalie devo correggere?',
  'Analizza le minusvalenze',
  'Riepilogo wallet e PnL',
]

const SUGGESTIONS_BY_INTENT = {
  tax: [
    'Analizza le minusvalenze',
    'Quali anomalie devo correggere?',
    'Come funziona l’aliquota 33% / 26% nel 2026?',
  ],
  anomalies: [
    'Riassumi Quadro T e W',
    'Mostra le ultime operazioni',
    'Riepilogo wallet e PnL',
  ],
  losses: [
    'Riassumi Quadro T e W',
    'Come funziona l’aliquota 33% / 26% nel 2026?',
    'Riepilogo wallet e PnL',
  ],
  portfolio: [
    'Mostra le ultime operazioni',
    'Riassumi Quadro T e W',
    'Quali anomalie devo correggere?',
  ],
  recent: [
    'Quali anomalie devo correggere?',
    'Riassumi Quadro T e W',
    'Riepilogo wallet e PnL',
  ],
  rules: [
    'Riassumi Quadro T e W',
    'Analizza le minusvalenze',
    'Quali anomalie devo correggere?',
  ],
  general: DEFAULT_SUGGESTIONS_IT,
}

const fmtEur = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return 'n.d.'
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(n))
}

const fmtQty = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return '0'
  const num = Number(n)
  const digits = Math.abs(num) >= 10 ? 2 : Math.abs(num) >= 1 ? 4 : 6
  return new Intl.NumberFormat('it-IT', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(num)
}

const fmtDate = (iso) => {
  if (!iso) return 'n.d.'
  return String(iso).slice(0, 10)
}

const safeJsonParse = (raw, fallback = null) => {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

const decodePrecomputeBody = (body) => {
  if (!body || typeof body !== 'string') return null
  try {
    return JSON.parse(Buffer.from(body, 'base64').toString('utf8'))
  } catch {
    return null
  }
}

const toNum = (v, fallback = null) => {
  if (v == null || v === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function detectAssistantProvider(env = process.env) {
  const hermesBase = String(env.HERMES_API_BASE || '').trim().replace(/\/+$/, '')
  const hermesKey = String(env.HERMES_API_KEY || '').trim()
  if (hermesBase && hermesKey) {
    return {
      configured: true,
      mode: 'llm',
      providerLabel: 'LLM collegato (Hermes)',
      baseUrl: hermesBase,
      apiKey: hermesKey,
      model: String(env.HERMES_MODEL || 'hermes-tax-assistant').trim(),
    }
  }

  const openaiKey = String(env.OPENAI_API_KEY || '').trim()
  const openaiBase = String(env.OPENAI_API_BASE || '').trim().replace(/\/+$/, '')
  if (openaiKey) {
    return {
      configured: true,
      mode: 'llm',
      providerLabel: 'LLM collegato (OpenAI-compat)',
      baseUrl: openaiBase || 'https://api.openai.com/v1',
      apiKey: openaiKey,
      model: String(env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
    }
  }

  return {
    configured: false,
    mode: 'local-demo',
    providerLabel: 'Modalità demo locale (dati DB)',
  }
}

export async function collectAssistantContext(queryAll, userId, requestedYear = 2026) {
  const yearNum = Number(requestedYear)
  const year = Number.isInteger(yearNum) && yearNum >= 2020 && yearNum <= 2100 ? yearNum : 2026
  const yearStr = String(year)

  const wallets = await queryAll(
    `SELECT id, name, chain, type, last_synced_at
     FROM wallets
     WHERE user_id = ? AND COALESCE(archived, 0) = 0
     ORDER BY id ASC`,
    [userId],
  )

  const txTotalsRows = await queryAll(
    `SELECT
       COUNT(*) AS totalCount,
       MIN(date) AS minDate,
       MAX(date) AS maxDate,
       SUM(CASE WHEN substr(date,1,4) = ? THEN 1 ELSE 0 END) AS yearCount,
       SUM(CASE WHEN label IS NULL AND type IN ('crypto_deposit','crypto_withdrawal','transfer','sell','exchange') THEN 1 ELSE 0 END) AS unlabeledCount,
       SUM(CASE WHEN (sent_amount > 0 AND sent_value_eur IS NULL) OR (received_amount > 0 AND received_value_eur IS NULL) THEN 1 ELSE 0 END) AS missingEurCount,
       SUM(CASE WHEN type = 'sell' AND pnl_realized IS NULL THEN 1 ELSE 0 END) AS missingPnlSellCount
     FROM transactions
     WHERE user_id = ?`,
    [yearStr, userId],
  )
  const txStats = txTotalsRows[0] || {}

  const yearAggRows = await queryAll(
    `SELECT
       SUM(CASE WHEN pnl_realized > 0 THEN pnl_realized ELSE 0 END) AS gains,
       SUM(CASE WHEN pnl_realized < 0 THEN pnl_realized ELSE 0 END) AS losses,
       SUM(COALESCE(pnl_realized, 0)) AS pnlNet,
       SUM(CASE WHEN label = 'cashback' THEN COALESCE(received_value_eur, net_value, 0) ELSE 0 END) AS cashback,
       SUM(CASE WHEN label = 'reward' OR (type = 'reward' AND label IS NULL) THEN COALESCE(received_value_eur, net_value, 0) ELSE 0 END) AS reward,
       SUM(CASE WHEN label = 'lending_interest' THEN COALESCE(received_value_eur, net_value, 0) ELSE 0 END) AS lending,
       SUM(CASE WHEN label = 'cost' THEN COALESCE(sent_value_eur, ABS(COALESCE(net_value, 0)), 0) ELSE 0 END) AS cost
     FROM transactions
     WHERE user_id = ? AND substr(date,1,4) = ?`,
    [userId, yearStr],
  )
  const yearAgg = yearAggRows[0] || {}

  const unlabeledRows = await queryAll(
    `SELECT id, date, type, label, sent_amount, sent_currency, sent_value_eur,
            received_amount, received_currency, received_value_eur, wallet_source_name
     FROM transactions
     WHERE user_id = ? AND label IS NULL AND type IN ('crypto_deposit','crypto_withdrawal')
     ORDER BY date DESC
     LIMIT 6`,
    [userId],
  )

  const recentTx = await queryAll(
    `SELECT id, date, type, label, description, sent_amount, sent_currency, sent_value_eur,
            received_amount, received_currency, received_value_eur, pnl_realized, wallet_source_name
     FROM transactions
     WHERE user_id = ?
     ORDER BY date DESC
     LIMIT 8`,
    [userId],
  )

  const availableYearsRows = await queryAll(
    `SELECT DISTINCT substr(date,1,4) AS yr
     FROM transactions
     WHERE user_id = ? AND date IS NOT NULL
     ORDER BY yr ASC`,
    [userId],
  )

  const activeRules = await queryAll(
    `SELECT id, name, priority, action_label
     FROM rules
     WHERE user_id = ? AND COALESCE(is_active, 1) = 1
     ORDER BY priority DESC`,
    [userId],
  )

  const snapshotsRaw = await queryAll(
    `SELECT year, data
     FROM tax_snapshots
     WHERE user_id = ?
     ORDER BY CAST(year AS INTEGER) ASC`,
    [userId],
  )
  const snapshots = snapshotsRaw.map((row) => ({
    year: Number(row.year),
    data: safeJsonParse(row.data, {}),
  }))

  let precomputeRows = []
  try {
    precomputeRows = await queryAll(
      `SELECT cache_key, body, fetched_at
       FROM precompute_outputs
       WHERE user_id = ? AND status = 200
         AND (
           cache_key = ?
           OR cache_key = '["anomalies",{}]'
           OR cache_key = '["transfer-match",{}]'
           OR cache_key LIKE '["dashboard",%'
           OR cache_key LIKE '["tax-report",%'
         )`,
      [userId, JSON.stringify(['tax-report', { year: yearStr }])],
    )
  } catch {
    precomputeRows = []
  }

  let taxReport = null
  const taxReportsByYear = {}
  let anomalies = null
  let transferMatches = []
  let latestDashboard = null
  let latestDashboardDate = ''

  for (const row of precomputeRows) {
    const key = safeJsonParse(row.cache_key, null)
    if (!Array.isArray(key)) continue
    const [view, opts] = key
    if (view === 'tax-report' && opts?.year) {
      const parsed = decodePrecomputeBody(row.body)
      if (parsed) {
        taxReportsByYear[String(opts.year)] = parsed
        if (String(opts.year) === yearStr) taxReport = parsed
      }
    } else if (view === 'anomalies') {
      anomalies = decodePrecomputeBody(row.body)
    } else if (view === 'transfer-match') {
      const parsed = decodePrecomputeBody(row.body)
      if (Array.isArray(parsed?.matches)) transferMatches = parsed.matches
    } else if (view === 'dashboard' && opts?.date) {
      const dStr = String(opts.date)
      if (String(opts.year) === yearStr && dStr >= latestDashboardDate) {
        const parsed = decodePrecomputeBody(row.body)
        if (parsed) {
          latestDashboard = parsed
          latestDashboardDate = dStr
        }
      } else if (!latestDashboard && dStr >= latestDashboardDate) {
        const parsed = decodePrecomputeBody(row.body)
        if (parsed) {
          latestDashboard = parsed
          latestDashboardDate = dStr
        }
      }
    }
  }

  const annualDeclaredResults = snapshots
    .map((s) => ({
      year: s.year,
      diff: toNum(s.data?.dichiarazione?.quadroT?.diff, null),
    }))
    .filter((item) => item.diff != null)

  const computedCarry = year > 2025
    ? calculateDeclaredCarryForward(year, annualDeclaredResults.filter((r) => r.year < year))
    : { available: 0, sources: [] }

  const priorCarry = taxReport?.priorCarryForward
    ? {
        available: toNum(taxReport.priorCarryForward.available, 0),
        sources: Array.isArray(taxReport.priorCarryForward.sources) ? taxReport.priorCarryForward.sources : [],
        incomplete: Boolean(taxReport.priorCarryForward.incomplete),
      }
    : {
        available: computedCarry.available,
        sources: computedCarry.sources,
        incomplete: false,
      }

  const fallbackRate = year >= 2026 ? 0.33 : 0.26
  const stimaT = taxReport?.stima?.quadroT || null
  const declaredT = taxReport?.dichiarato?.quadroT || null
  const qW = taxReport?.quadroW || taxReport?.stima?.quadroW || null
  const scenari = taxReport?.scenari || null
  const integrity = taxReport?.integrity || null

  const gains = toNum(stimaT?.plusvalenze ?? taxReport?.computed?.cg?.profit ?? yearAgg.gains, 0)
  const losses = toNum(stimaT?.minusvalenze ?? taxReport?.computed?.cg?.loss ?? yearAgg.losses, 0)
  const pnlNet = toNum(taxReport?.computed?.cg?.net ?? (gains + losses), 0)
  const cashback = toNum(taxReport?.computed?.cashback ?? yearAgg.cashback, 0)
  const reward = toNum(taxReport?.computed?.reward ?? yearAgg.reward, 0)
  const lending = toNum(taxReport?.computed?.lending ?? yearAgg.lending, 0)
  const incomeTotal = toNum(stimaT?.incomeCashbackRewardLending ?? (cashback + reward + lending), 0)
  const costs = toNum(stimaT?.costi ?? taxReport?.computed?.cost ?? yearAgg.cost, 0)
  const rate = toNum(taxReport?.taxRate ?? taxReport?.policy?.capitalGainsRate, fallbackRate)

  const quadroT = {
    plusvalenze: gains,
    minusvalenze: losses,
    pnlNetto: pnlNet,
    incomeTotale: incomeTotal,
    cashback,
    reward,
    lending,
    costi: costs,
    col1: toNum(stimaT?.col1 ?? declaredT?.col1 ?? (gains + incomeTotal), 0),
    col2: toNum(stimaT?.col2 ?? declaredT?.col2 ?? (Math.abs(losses) + costs), 0),
    netto: toNum(stimaT?.netto ?? declaredT?.diff ?? (pnlNet + incomeTotal - costs), 0),
    minusPregresseDisponibili: toNum(stimaT?.minusPregresseDisponibili ?? priorCarry.available, 0),
    minusPregresseUsate: toNum(stimaT?.minusPregresseUsate ?? Math.min(Math.max(0, pnlNet + incomeTotal - costs), priorCarry.available), 0),
    imponibile: toNum(stimaT?.imponibile ?? Math.max(0, pnlNet + incomeTotal - costs - priorCarry.available), 0),
    impostaStima: toNum(
      stimaT?.imposta ?? declaredT?.imposta ?? (Math.max(0, pnlNet + incomeTotal - costs - priorCarry.available) * rate),
      0,
    ),
    minusDaRiportare: toNum(stimaT?.minusDaRiportare, 0),
    dichiarato: Boolean(declaredT),
    rate,
  }

  const quadroW = qW
    ? {
        valoreIniziale: toNum(qW.valoreIniziale, 0),
        valoreFinale: toNum(qW.valoreFinale, 0),
        valoreMedia: toNum(qW.valoreMedia, 0),
        aliquota: toNum(qW.aliquota, 0.002),
        impostaDovuta: toNum(qW.impostaDovuta, 0),
        fonte: qW.fonte || 'stima',
      }
    : null

  const holdingsRaw = latestDashboard?.portfolio?.holdings || []
  const topHoldings = holdingsRaw
    .filter((h) => toNum(h.valueEur, 0) > 0)
    .sort((a, b) => toNum(b.valueEur, 0) - toNum(a.valueEur, 0))
    .slice(0, 8)
    .map((h) => ({
      currency: h.currency,
      qty: toNum(h.qty, 0),
      lastPrice: toNum(h.lastPrice, null),
      valueEur: toNum(h.valueEur, 0),
    }))

  const dashboardWalletMap = new Map(
    (latestDashboard?.wallets || []).map((w) => [Number(w.id), w]),
  )
  const anomalyWalletMap = new Map(
    (anomalies?.walletBalances || []).map((w) => [Number(w.wallet_id), w]),
  )
  const walletSummaries = wallets.map((w) => {
    const dw = dashboardWalletMap.get(Number(w.id))
    const aw = anomalyWalletMap.get(Number(w.id))
    return {
      id: w.id,
      name: w.name,
      chain: w.chain,
      type: w.type,
      valueEur: toNum(dw?.valueEur ?? aw?.totalEur, null),
      holdingsCount: Array.isArray(aw?.holdings) ? aw.holdings.length : null,
      lastSyncedAt: w.last_synced_at || null,
    }
  }).sort((a, b) => toNum(b.valueEur, -1) - toNum(a.valueEur, -1))

  const portfolioTotalEur = toNum(
    latestDashboard?.portfolio?.totalEur
      ?? walletSummaries.reduce((acc, w) => acc + toNum(w.valueEur, 0), 0),
    0,
  )

  const unrealizedEur = toNum(
    latestDashboard?.unrealized?.totalEur
      ?? taxReport?.sintesi?.nonRealizzato?.totale,
    null,
  )

  const anomalyCounts = {
    negativeBalances: Array.isArray(anomalies?.negativeBalances) ? anomalies.negativeBalances.length : 0,
    suspectWallets: Array.isArray(anomalies?.suspectWallets) ? anomalies.suspectWallets.length : 0,
    unknownPriceHoldings: Array.isArray(anomalies?.unknownPriceHoldings) ? anomalies.unknownPriceHoldings.length : 0,
    poolSpend: Array.isArray(anomalies?.poolSpend) ? anomalies.poolSpend.length : 0,
    transferMatchesPending: transferMatches.length,
    unlabeledCount: toNum(txStats.unlabeledCount, 0),
    missingEurCount: toNum(txStats.missingEurCount, 0),
    missingPnlSellCount: toNum(txStats.missingPnlSellCount, 0),
  }

  const availableYears = [...new Set([
    ...availableYearsRows.map((r) => Number(r.yr)).filter((n) => Number.isInteger(n)),
    ...Object.keys(taxReportsByYear).map((y) => Number(y)),
    year,
  ])].sort((a, b) => a - b)

  const declaredYears = snapshots.map((s) => ({
    year: s.year,
    quadroTDiff: toNum(s.data?.dichiarazione?.quadroT?.diff, null),
    quadroWImposta: toNum(s.data?.dichiarazione?.quadroW?.impostaDovuta, null),
  }))

  return {
    userId,
    year,
    availableYears,
    wallets: walletSummaries,
    walletCount: walletSummaries.length,
    txCount: toNum(txStats.totalCount, 0),
    yearTxCount: toNum(txStats.yearCount, 0),
    dateRange: { min: txStats.minDate || null, max: txStats.maxDate || null },
    portfolio: {
      totalEur: portfolioTotalEur,
      date: latestDashboard?.portfolio?.date || null,
      unrealizedEur,
      topHoldings,
    },
    tax: {
      year,
      hasPrecompute: Boolean(taxReport),
      integrityStatus: integrity?.status || (anomalyCounts.missingEurCount === 0 ? 'complete' : 'partial'),
      missingFields: Array.isArray(integrity?.missingFields) ? integrity.missingFields : [],
      policyVersion: taxReport?.policy?.version || 'L.199-2025-art1-c28-model-2026',
      thresholdStatus: year >= 2025 ? 'eliminated' : 'legacy',
      quadroT,
      quadroW,
      scenari,
      priorCarryForward: priorCarry,
      declaredYears,
    },
    anomalies: {
      counts: anomalyCounts,
      negativeBalances: (anomalies?.negativeBalances || []).slice(0, 5),
      suspectWallets: (anomalies?.suspectWallets || []).slice(0, 5),
      unknownPriceHoldings: (anomalies?.unknownPriceHoldings || []).slice(0, 5),
      transferMatches: transferMatches.slice(0, 5),
      unlabeledSample: unlabeledRows,
    },
    rules: {
      activeCount: activeRules.length,
      items: activeRules.slice(0, 8),
    },
    recentTransactions: recentTx,
  }
}

export function buildContextSummary(context) {
  const openChecks =
    context.anomalies.counts.negativeBalances +
    context.anomalies.counts.suspectWallets +
    context.anomalies.counts.unknownPriceHoldings +
    context.anomalies.counts.transferMatchesPending +
    context.anomalies.counts.unlabeledCount +
    context.anomalies.counts.missingEurCount

  return {
    year: context.year,
    availableYears: context.availableYears,
    walletCount: context.walletCount,
    txCount: context.txCount,
    yearTxCount: context.yearTxCount,
    portfolioTotalEur: context.portfolio.totalEur,
    unrealizedEur: context.portfolio.unrealizedEur,
    imponibileEur: context.tax.quadroT.imponibile,
    impostaQuadroTEur: context.tax.quadroT.impostaStima,
    impostaQuadroWEur: context.tax.quadroW?.impostaDovuta ?? null,
    minusDisponibiliEur: context.tax.priorCarryForward.available,
    openChecks,
    integrityStatus: context.tax.integrityStatus,
  }
}

export function buildWelcomeMessage(context, provider) {
  const s = buildContextSummary(context)
  const modeNote = provider.mode === 'llm'
    ? 'Sono collegato al provider LLM configurato e leggo i numeri aggiornati del tuo database.'
    : 'Sono in **modalità demo locale**: rispondo istantaneamente leggendo i dati reali del tuo database SQLite senza inviare dati a servizi esterni.'
  return (
    `Ciao! Sono il tuo **AI Tax Assistant** per l'anno fiscale **${context.year}**.\n\n` +
    `${modeNote}\n\n` +
    `Fotografia rapida dal DB: **${s.walletCount} wallet**, **${s.txCount} transazioni** (${s.yearTxCount} nel ${context.year}), ` +
    `portafoglio stimato **${fmtEur(s.portfolioTotalEur)}**, **${s.openChecks} verifiche operative** aperte` +
    (s.minusDisponibiliEur > 0 ? ` e **${fmtEur(s.minusDisponibiliEur)}** di minusvalenze pregresse utilizzabili.` : '.') +
    `\n\nChiedimi pure di riassumere Quadro T/W, spiegare le anomalie, analizzare il riporto minusvalenze o controllare wallet e regole.`
  )
}

function isEnglishQuery(text) {
  const q = String(text || '').toLowerCase()
  const enHits = (q.match(/\b(summary|summarize|tax|taxes|what|which|show|explain|loss|losses|wallet|wallets|recent|anomal|fix|should|report|carry|rules|italian|hello|hi|help|balance|holdings)\b/g) || []).length
  const itHits = (q.match(/\b(riassumi|riassunto|tasse|impost|quali|qual|mostra|spiega|minus|perdite|wallet|ultim|operazion|anomal|corregg|sistem|quadro|riport|regol|ciao|salve|portafogli|saldi|aliquot|franchigi|verifica)\b/g) || []).length
  return enHits >= 2 && enHits > itHits
}

function detectIntent(message) {
  const q = String(message || '').toLowerCase()
  if (/anomal|sistem|correg|controll|error|mancan|unlabel|etichett|transfer|match|trasfer|sospett|negativ|fix|review|da fare/.test(q)) {
    return 'anomalies'
  }
  if (/minus|riport|compens|perdit|loss|carry|scadenz|quattro anni|4 anni|pregress/.test(q)) {
    return 'losses'
  }
  if (/norm|legge|197|207|199|mica|33%|26%|franchigi|2\.?000|circolar|30\/e|lifo|emt|eurc|regolament|law/.test(q)) {
    return 'rules'
  }
  if (/ultim|operazion|transazion|recent|cashback|reward|lending|staking|regol|rule|storico|vendit|moviment/.test(q)) {
    return 'recent'
  }
  if (/wallet|asset|portafogli|portfolio|holding|saldo|balance|btc|eth|sol|usdc|arb|top|distribuz|non realizzat|unrealized/.test(q)) {
    return 'portfolio'
  }
  if (/quadro|tass|impost|dichiarazion|tax|summary|riassunt|quanto pago|aliquot|fisc|730|rt|rw|sintesi|stima|pagare/.test(q)) {
    return 'tax'
  }
  return 'general'
}

export function answerLocally({ message, context }) {
  const intent = detectIntent(message)
  const en = isEnglishQuery(message)
  const { year, tax, anomalies, portfolio, wallets, recentTransactions, rules } = context
  const qt = tax.quadroT
  const qw = tax.quadroW
  const c = anomalies.counts
  const ratePct = `${Math.round(qt.rate * 100)}%`

  const buildTaxReply = () => {
    const scenNet = tax.scenari?.netting
    const scenCons = tax.scenari?.conservativo
    const totStima = qt.impostaStima + (qw?.impostaDovuta || 0)

    if (en) {
      return [
        `### Fiscal Summary — Year **${year}** (${tax.policyVersion})`,
        '',
        `**Quadro T (Capital Gains & Income — rate ${ratePct})**`,
        `- Realized gains / losses: **${fmtEur(qt.plusvalenze)}** / **${fmtEur(qt.minusvalenze)}** (net **${fmtEur(qt.pnlNetto)}**)`,
        `- Crypto income (cashback + reward + lending): **${fmtEur(qt.incomeTotale)}** (${fmtEur(qt.cashback)} + ${fmtEur(qt.reward)} + ${fmtEur(qt.lending)})`,
        `- Deductible costs: **${fmtEur(qt.costi)}**`,
        `- Prior loss carry-forward available / used: **${fmtEur(qt.minusPregresseDisponibili)}** / **${fmtEur(qt.minusPregresseUsate)}**`,
        `- Estimated taxable base: **${fmtEur(qt.imponibile)}** → estimated tax **${fmtEur(qt.impostaStima)}**`,
        '',
        qw ? `**Quadro W (Monitoring & 0.2% asset tax — ${qw.fonte})**\n- Start value: **${fmtEur(qw.valoreIniziale)}** · End value: **${fmtEur(qw.valoreFinale)}** · Avg: **${fmtEur(qw.valoreMedia)}**\n- Estimated 2‰ tax: **${fmtEur(qw.impostaDovuta)}**` : '**Quadro W**: snapshot not available yet.',
        '',
        `Total combined estimate (T + W): **${fmtEur(totStima)}**` + (scenNet ? ` (netting scenario total: **${fmtEur(scenNet.impostaTotale)}**; conservative scenario: **${fmtEur(scenCons?.impostaTotale ?? totStima)}**).` : '.'),
        '',
        `Data integrity: **${tax.integrityStatus}** · Open operational checks: **${c.transferMatchesPending + c.unlabeledCount + c.negativeBalances + c.unknownPriceHoldings}**.`,
      ].join('\n')
    }

    const lines = [
      `### Riepilogo Fiscale **${year}** (aliquota ordinaria ${ratePct})`,
      '',
      `**Quadro T — Plusvalenze, minusvalenze e income**`,
      `- Plusvalenze realizzate: **${fmtEur(qt.plusvalenze)}** · Minusvalenze: **${fmtEur(qt.minusvalenze)}** (netto trading: **${fmtEur(qt.pnlNetto)}**)`,
      `- Income crypto: **${fmtEur(qt.incomeTotale)}** (cashback **${fmtEur(qt.cashback)}**, reward **${fmtEur(qt.reward)}**, lending **${fmtEur(qt.lending)}**)`,
      `- Costi rilevati: **${fmtEur(qt.costi)}**`,
      `- Netto periodo (Col.1 − Col.2): **${fmtEur(qt.netto)}**`,
      `- Minusvalenze pregresse disponibili / usate: **${fmtEur(qt.minusPregresseDisponibili)}** / **${fmtEur(qt.minusPregresseUsate)}**`,
      `- Imponibile stimato: **${fmtEur(qt.imponibile)}** → Imposta Quadro T stimata: **${fmtEur(qt.impostaStima)}**` + (qt.dichiarato ? ' *(baseline dichiarata)*' : ' *(stima da DB)*'),
    ]

    if (qt.minusDaRiportare > 0) {
      lines.push(`- Nuova minusvalenza riportabile ai 4 anni successivi: **${fmtEur(qt.minusDaRiportare)}**`)
    }

    lines.push('')
    if (qw) {
      lines.push(`**Quadro W — Monitoraggio e imposta 2‰ (${qw.fonte})**`)
      lines.push(`- Valore iniziale: **${fmtEur(qw.valoreIniziale)}** · Valore finale: **${fmtEur(qw.valoreFinale)}** · Media: **${fmtEur(qw.valoreMedia)}**`)
      lines.push(`- Imposta sul valore (0,2%): **${fmtEur(qw.impostaDovuta)}**`)
    } else {
      lines.push(`**Quadro W**: nessun dato precalcolato disponibile per il ${year}.`)
    }

    lines.push('')
    lines.push(`**Totale stimato (Quadro T + W): ${fmtEur(totStima)}**`)
    if (scenNet && scenCons) {
      lines.push(`- Confronto scenari: **netting ${fmtEur(scenNet.impostaTotale)}** vs **conservativo ${fmtEur(scenCons.impostaTotale)}** (differenza **${fmtEur(Math.abs(scenCons.impostaTotale - scenNet.impostaTotale))}**).`)
    }
    lines.push(`- Integrità dati: **${tax.integrityStatus}** · Policy: \`${tax.policyVersion}\` (franchigia € 2.000 ${tax.thresholdStatus === 'eliminated' ? 'eliminata dal 2025' : 'attiva fino al 2024'}).`)
    lines.push(`- Suggerimento rapido: prima dell’export finale verifica le anomalie aperte nella sezione \`/anomalie\` e scarica il dettaglio XLSX da \`/tax-report\`.`)
    return lines.join('\n')
  }

  const buildAnomaliesReply = () => {
    const hardIssues = c.negativeBalances + c.suspectWallets + c.unknownPriceHoldings + c.missingEurCount + c.missingPnlSellCount
    const softIssues = c.transferMatchesPending + c.unlabeledCount

    const lines = [
      en ? `### Data Quality & Reconciliation Check (${year})` : `### Controllo Anomalie e Riconciliazione (${year})`,
      '',
      hardIssues === 0
        ? `- **Integrità numerica OK**: **0 saldi negativi**, **0 wallet sospetti**, **0 asset senza prezzo**, **0 valori EUR mancanti**, **0 vendite senza PnL**.`
        : `- **Anomalie bloccanti rilevate**: ${c.negativeBalances} saldi negativi, ${c.suspectWallets} wallet sospetti, ${c.unknownPriceHoldings} asset senza prezzo, ${c.missingEurCount} tx senza valore EUR, ${c.missingPnlSellCount} vendite senza PnL.`,
      `- **Verifiche rapide consigliate**: **${c.transferMatchesPending} transfer match** candidati e **${c.unlabeledCount} movimenti non etichettati** da confermare.`,
    ]

    if (anomalies.transferMatches.length > 0) {
      lines.push('', '**Trasferimenti interni candidati da confermare**')
      for (const m of anomalies.transferMatches.slice(0, 3)) {
        lines.push(
          `- **${fmtQty(m.sendAmount)} ${m.currency}** (${fmtEur(m.sendEur)}) da *${m.sendWallet || 'wallet sorgente'}* → *${m.recvWallet || 'wallet destinazione'}* il \`${fmtDate(m.sendDate)}\` (delta **${m.deltaSecs}s**, diff **${m.diffPct}%**, confidenza \`${m.confidence}\`). Tx #${m.sendId} ↔ #${m.recvId}.`,
        )
      }
    }

    if (anomalies.unlabeledSample.length > 0) {
      lines.push('', '**Ultime operazioni senza etichetta**')
      for (const tx of anomalies.unlabeledSample.slice(0, 4)) {
        const dir = tx.sent_currency
          ? `Uscita ${fmtQty(tx.sent_amount)} ${tx.sent_currency} (${fmtEur(tx.sent_value_eur)})`
          : `Entrata ${fmtQty(tx.received_amount)} ${tx.received_currency} (${fmtEur(tx.received_value_eur)})`
        lines.push(`- \`${fmtDate(tx.date)}\` · **Tx #${tx.id}** (${tx.type}): ${dir}`)
      }
    }

    if (anomalies.negativeBalances.length > 0) {
      lines.push('', '**Saldi negativi da verificare**')
      for (const nb of anomalies.negativeBalances.slice(0, 3)) {
        lines.push(`- ${nb.currency || 'Asset'} su *${nb.walletName || nb.wallet_id}*: saldo ${fmtQty(nb.qty ?? nb.balance)}`)
      }
    }

    lines.push('')
    if (softIssues > 0) {
      lines.push(`**Piano d’azione in 2 minuti:**`)
      lines.push(`1. Apri \`/anomalie\` e conferma il match interno tra i wallet così non viene contato come cessione/deposito separato.`)
      lines.push(`2. Controlla in \`/transactions\` eventuali depositi/prelievi senza label e applica le **${rules.activeCount} regole attive** da \`/rules\`.`)
      lines.push(`3. Riapri \`/tax-report\` per verificare che il gate di integrità resti \`complete\`.`)
    } else {
      lines.push(`Nessuna azione urgente richiesta: il ledger è pulito e pronto per la revisione con il commercialista.`)
    }
    return lines.join('\n')
  }

  const buildLossesReply = () => {
    const cf = tax.priorCarryForward
    const lines = [
      en ? `### Loss Carry-Forward Analysis — Year **${year}**` : `### Analisi Minusvalenze e Riporto — **${year}**`,
      '',
      `- Minusvalenze pregresse disponibili dal ledger dichiarato: **${fmtEur(cf.available)}**`,
      `- Utilizzate nell'anno **${year}**: **${fmtEur(qt.minusPregresseUsate)}**`,
      `- Imponibile Quadro T residuo dopo compensazione: **${fmtEur(qt.imponibile)}**`,
      `- Nuova minusvalenza generata nel ${year} (riportabile): **${fmtEur(qt.minusDaRiportare)}**`,
    ]

    if (cf.sources.length > 0) {
      lines.push('', '**Dettaglio fonti e scadenze (regola 4 periodi d’imposta)**')
      for (const s of cf.sources) {
        lines.push(`- Anno origine **${s.year}**: **${fmtEur(s.amount)}** — utilizzabile fino al **${s.expiresAfterYear}**`)
      }
    } else if (tax.declaredYears.length > 0) {
      lines.push('', '**Baseline dichiarate salvate in `tax_snapshots`**')
      for (const d of tax.declaredYears) {
        lines.push(`- **${d.year}**: risultato Quadro T **${fmtEur(d.quadroTDiff)}**${d.quadroTDiff < 0 ? ` (riportabile fino al **${d.year + 4}**)` : ''}`)
      }
    }

    const saving = qt.minusPregresseUsate * qt.rate
    if (saving > 0) {
      lines.push('', `**Risparmio fiscale stimato** grazie alla compensazione nel ${year} (aliquota ${ratePct}): circa **${fmtEur(saving)}**.`)
    }
    lines.push('', `- Regola applicata: le minusvalenze sono consumate in ordine **FIFO** (le più vecchie prima) entro i **4 periodi d’imposta successivi** (L. 197/2022).`)
    if (cf.incomplete) {
      lines.push(`- *Attenzione*: manca almeno uno snapshot annuale intermedio dal 2025; verifica i dati in \`/tax-report\`.`)
    }
    return lines.join('\n')
  }

  const buildPortfolioReply = () => {
    const lines = [
      en ? `### Portfolio & Wallets Summary` : `### Riepilogo Wallet, Asset e PnL`,
      '',
      `- Valore totale portafoglio stimato: **${fmtEur(portfolio.totalEur)}**` + (portfolio.date ? ` (al \`${portfolio.date}\`)` : ''),
      `- PnL realizzato **${year}**: **${fmtEur(qt.pnlNetto)}** (plus **${fmtEur(qt.plusvalenze)}**, minus **${fmtEur(qt.minusvalenze)}**)`,
      `- PnL non realizzato sulle posizioni aperte: **${portfolio.unrealizedEur != null ? fmtEur(portfolio.unrealizedEur) : 'n.d.'}**`,
      '',
      `**Wallet attivi (${wallets.length})**`,
    ]
    for (const w of wallets) {
      lines.push(`- **${w.name}** (\`${w.chain}\`, ${w.type}): **${w.valueEur != null ? fmtEur(w.valueEur) : 'n.d.'}**`)
    }

    if (portfolio.topHoldings.length > 0) {
      lines.push('', '**Principali asset in portafoglio**')
      for (const h of portfolio.topHoldings.slice(0, 6)) {
        const share = portfolio.totalEur > 0 ? ((h.valueEur / portfolio.totalEur) * 100).toFixed(1) : '0.0'
        lines.push(`- **${h.currency}**: ${fmtQty(h.qty)} · **${fmtEur(h.valueEur)}** (${share}% del totale)`)
      }
    }
    return lines.join('\n')
  }

  const buildRecentReply = () => {
    const lines = [
      en ? `### Recent Activity & Automatic Rules` : `### Ultime Operazioni, Income e Regole`,
      '',
      `- Totale transazioni nel DB: **${context.txCount}** (**${context.yearTxCount}** nel ${year})`,
      `- Income **${year}**: cashback **${fmtEur(qt.cashback)}** · reward **${fmtEur(qt.reward)}** · lending **${fmtEur(qt.lending)}** (totale **${fmtEur(qt.incomeTotale)}**)`,
      `- Regole di classificazione attive: **${rules.activeCount}**` + (rules.items.length ? ` (es. ${rules.items.slice(0, 3).map((r) => `*${r.name}*`).join(', ')})` : ''),
      '',
      '**Ultime operazioni registrate**',
    ]
    for (const tx of recentTransactions.slice(0, 6)) {
      const sent = tx.sent_currency ? `${fmtQty(tx.sent_amount)} ${tx.sent_currency}` : null
      const recv = tx.received_currency ? `${fmtQty(tx.received_amount)} ${tx.received_currency}` : null
      const flow = sent && recv ? `${sent} → ${recv}` : recv ? `+${recv} (${fmtEur(tx.received_value_eur)})` : sent ? `−${sent} (${fmtEur(tx.sent_value_eur)})` : tx.type
      const pnlPart = tx.pnl_realized != null ? ` · PnL **${fmtEur(tx.pnl_realized)}**` : ''
      const tag = tx.label ? `\`${tx.label}\`` : '`da etichettare`'
      lines.push(`- \`${fmtDate(tx.date)}\` **#${tx.id}** ${tag}: ${flow}${pnlPart}`)
    }
    return lines.join('\n')
  }

  const buildRulesReply = () => {
    return [
      `### Quadro normativo italiano modellato (\`${tax.policyVersion}\`)`,
      '',
      `- **L. 197/2022 (Legge di Bilancio 2023)**: introduce il regime crypto (art. 67 TUIR), criterio **LIFO**, imposta sostitutiva **26%**, riporto minusvalenze fino a **4 periodi d’imposta**, imposta patrimoniale **0,2% (2‰)**.`,
      `- **Circolare AdE n. 30/E (2023)**: chiarimenti su monitoraggio **Quadro W/RW**, permutazioni crypto-crypto, staking/lending/cashback e onere documentale a carico del contribuente.`,
      `- **L. 207/2024 (Bilancio 2025)**: **eliminazione della franchigia € 2.000** dal periodo d’imposta **2025**, aliquota confermata al **26%** per il 2025.`,
      `- **L. 199/2025 (Bilancio 2026, art. 1 c. 28)**: dal **2026** aliquota al **33%** per \`ordinary_crypto\` e **26%** solo per token EMT in euro conformi **MiCA** con riserve interamente in euro (\`qualified_eur_emoney\`).`,
      '',
      `**Sul tuo anno ${year}:** aliquota applicata **${ratePct}** · franchigia **${tax.thresholdStatus === 'eliminated' ? 'eliminata' : 'attiva (€ 2.000)'}** · imposta Quadro T stimata **${fmtEur(qt.impostaStima)}**.`,
      '',
      `*Nota:* questa è la matrice di policy conservativa implementata nel codice, non un parere legale.`,
    ].join('\n')
  }

  let reply
  switch (intent) {
    case 'tax':
      reply = buildTaxReply()
      break
    case 'anomalies':
      reply = buildAnomaliesReply()
      break
    case 'losses':
      reply = buildLossesReply()
      break
    case 'portfolio':
      reply = buildPortfolioReply()
      break
    case 'recent':
      reply = buildRecentReply()
      break
    case 'rules':
      reply = buildRulesReply()
      break
    default:
      reply = [
        en
          ? `Here is your quick snapshot for **${year}** (**${wallets.length} wallets**, **${context.txCount} tx**, portfolio **${fmtEur(portfolio.totalEur)}**):`
          : `Ecco lo stato aggiornato per il **${year}** (**${wallets.length} wallet**, **${context.txCount} transazioni**, portafoglio **${fmtEur(portfolio.totalEur)}**):`,
        '',
        `- **Quadro T stimato**: imponibile **${fmtEur(qt.imponibile)}**, imposta **${fmtEur(qt.impostaStima)}** (aliquota ${ratePct})`,
        `- **Minusvalenze pregresse**: **${fmtEur(qt.minusPregresseDisponibili)}** disponibili, **${fmtEur(qt.minusPregresseUsate)}** usate`,
        `- **Quadro W (2‰)**: **${qw ? fmtEur(qw.impostaDovuta) : 'n.d.'}**`,
        `- **Verifiche aperte**: **${c.transferMatchesPending} transfer match** e **${c.unlabeledCount} tx senza label** (${c.negativeBalances} saldi negativi)`,
        '',
        en
          ? 'Ask me about *Quadro T/W summary*, *anomalies to fix*, *loss carry-forward*, *wallets & PnL*, *recent operations*, or *Italian tax rules*.'
          : 'Puoi chiedermi: *riassumi Quadro T e W*, *quali anomalie devo correggere*, *analizza le minusvalenze*, *riepilogo wallet e PnL*, *ultime operazioni* oppure *spiegami le regole 2025/2026*.',
      ].join('\n')
  }

  return {
    reply,
    mode: 'local-demo',
    intent,
    suggestions: SUGGESTIONS_BY_INTENT[intent] || DEFAULT_SUGGESTIONS_IT,
    disclaimer: en ? ASSISTANT_DISCLAIMER_EN : ASSISTANT_DISCLAIMER_IT,
  }
}

export function buildSystemPrompt(context) {
  const compact = {
    year: context.year,
    portfolio: {
      totalEur: context.portfolio.totalEur,
      date: context.portfolio.date,
      unrealizedEur: context.portfolio.unrealizedEur,
      topHoldings: context.portfolio.topHoldings,
    },
    wallets: context.wallets,
    tax: context.tax,
    anomalies: {
      counts: context.anomalies.counts,
      transferMatches: context.anomalies.transferMatches.slice(0, 3),
      unlabeledSample: context.anomalies.unlabeledSample.slice(0, 4),
    },
    rulesActiveCount: context.rules.activeCount,
    recentTransactions: context.recentTransactions.slice(0, 6),
  }
  return [
    'Sei l’AI Tax Assistant integrato in Crypto Tax IT. Aiuti l’utente a discutere i suoi numeri fiscali crypto, capire anomalie e velocizzare la riconciliazione.',
    'Regole tassative:',
    '- Usa ESCLUSIVAMENTE i dati JSON forniti qui sotto; non inventare cifre o transazioni.',
    '- Rispondi nella stessa lingua dell’utente (italiano di default), in modo chiaro, sintetico e strutturato in markdown (elenchi, grassetto, importi EUR).',
    '- Ricorda con discrezione che non costituisci consulenza fiscale, legale o contabile.',
    'CONTESTO DB UTENTE (sintetizzato):',
    JSON.stringify(compact),
  ].join('\n')
}

export async function runTaxAssistant({
  message,
  history = [],
  year = 2026,
  queryAll,
  userId,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const context = await collectAssistantContext(queryAll, userId, year)
  const provider = detectAssistantProvider(env)
  const contextSummary = buildContextSummary(context)

  if (provider.configured && typeof fetchImpl === 'function') {
    const cleanHistory = (Array.isArray(history) ? history : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }))

    const endpoint = `${provider.baseUrl}/chat/completions`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify({
          model: provider.model,
          temperature: 0.2,
          max_tokens: 900,
          messages: [
            { role: 'system', content: buildSystemPrompt(context) },
            ...cleanHistory,
            { role: 'user', content: String(message || '').slice(0, 1500) },
          ],
        }),
        signal: controller.signal,
      })
      if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}`)
      const data = await resp.json()
      const content = data?.choices?.[0]?.message?.content?.trim()
      if (!content) throw new Error('Empty LLM response')
      const intent = detectIntent(message)
      return {
        reply: content,
        mode: 'llm',
        providerLabel: provider.providerLabel,
        year: context.year,
        suggestions: SUGGESTIONS_BY_INTENT[intent] || DEFAULT_SUGGESTIONS_IT,
        contextSummary,
        disclaimer: isEnglishQuery(message) ? ASSISTANT_DISCLAIMER_EN : ASSISTANT_DISCLAIMER_IT,
      }
    } catch {
      const local = answerLocally({ message, context })
      return {
        ...local,
        providerLabel: 'Modalità demo locale (dati DB)',
        year: context.year,
        contextSummary,
        notice: 'Provider LLM temporaneamente non raggiungibile: risposta generata in modalità locale deterministica dai dati del DB.',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  const local = answerLocally({ message, context })
  return {
    ...local,
    providerLabel: provider.providerLabel,
    year: context.year,
    contextSummary,
  }
}
