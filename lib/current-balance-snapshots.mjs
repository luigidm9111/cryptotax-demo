export const CURRENT_TOTAL_CURRENCY = '__TOTAL__'
export const CURRENT_UNPRICED_CURRENCY = '__UNPRICED__'

export function balanceCaptureExitCode(issues) {
  const statuses=[...issues].map(issue=>issue.status)
  return statuses.includes('failed') ? 1 : statuses.length ? 2 : 0
}

export function normalizeSpamIdentity(value) {
  const text = String(value).trim()
  const qualified = /^(.*?)\s+\[(0x[0-9a-f]{40,64})\]$/i.exec(text)
  return qualified ? `${qualified[1].trim().toUpperCase()} [${qualified[2].toLowerCase()}]` : text.toUpperCase()
}

export function buildCurrentBalanceSnapshotRows({ walletId, balances, fetchedAt, inventoryIncomplete = false, immaterialCurrencies = null }) {
  // immaterialCurrencies: only exact, configured spam identities are excluded
  // from the unpriced count; quantity alone never implies immaterial value.
  if (!Number.isSafeInteger(Number(walletId)) || Number(walletId) <= 0) throw new Error('Invalid wallet id')
  if (!Number.isFinite(Date.parse(String(fetchedAt)))) throw new Error('Invalid snapshot timestamp')
  const byCurrency = new Map()
  for (const balance of balances) {
    const currency = String(balance.currency).trim()
    const amount = Number(balance.amount)
    const valueEur = balance.valueEur == null ? null : Number(balance.valueEur)
    const liability = currency.startsWith('DEBT: ')
    if (!currency || [CURRENT_TOTAL_CURRENCY, CURRENT_UNPRICED_CURRENCY].includes(currency)) throw new Error('Invalid snapshot currency')
    if (!Number.isFinite(amount) || (liability ? amount >= 0 : amount < 0)) throw new Error('Invalid snapshot amount')
    if (valueEur != null && (!Number.isFinite(valueEur) || (liability ? valueEur >= 0 : valueEur < 0))) throw new Error('Invalid snapshot EUR value')
    const current = byCurrency.get(currency) ?? { amount: 0, valueEur: 0, complete: true, spamIdentities: new Set() }
    current.amount += amount
    current.complete = current.complete && valueEur != null
    current.spamIdentities.add(normalizeSpamIdentity(balance.spamIdentity ?? currency))
    if (valueEur != null) current.valueEur += valueEur
    if (!Number.isFinite(current.amount) || !Number.isFinite(current.valueEur)) throw new Error('Snapshot aggregate overflow')
    byCurrency.set(currency, current)
  }

  const normalized = [...byCurrency.entries()].map(([currency, balance]) => ({
    walletId: Number(walletId),
    currency,
    amount: balance.amount,
    valueEur: balance.complete ? balance.valueEur : null,
    fetchedAt: String(fetchedAt),
    spamIdentities: balance.spamIdentities,
  }))
  const immaterial = new Set([...(immaterialCurrencies ?? [])].map(normalizeSpamIdentity))
  const unpricedCount = normalized.filter(balance =>
    balance.valueEur == null && balance.amount !== 0
    // Debt is always material; only an exact, configured chain+contract identity is exempt.
    && (balance.currency.startsWith('DEBT: ') || ![...balance.spamIdentities].every(identity => immaterial.has(identity)))
  ).length
    + (inventoryIncomplete ? 1 : 0)
  const totalEur = normalized.reduce((sum, balance) => sum + Number(balance.valueEur ?? 0), 0)
  if (!Number.isFinite(totalEur)) throw new Error('Snapshot total overflow')
  return [
    ...normalized.map(({ spamIdentities, ...balance }) => balance),
    ...(unpricedCount ? [{
      walletId: Number(walletId),
      currency: CURRENT_UNPRICED_CURRENCY,
      amount: unpricedCount,
      valueEur: null,
      fetchedAt: String(fetchedAt),
    }] : []),
    {
      walletId: Number(walletId),
      currency: CURRENT_TOTAL_CURRENCY,
      amount: 0,
      valueEur: totalEur,
      fetchedAt: String(fetchedAt),
    },
  ]
}

export function mergeCurrentBalanceRows(rows, getLedgerPrice) {
  const byCurrency = new Map()
  for (const row of rows) {
    const currency = String(row.currency)
    const current = byCurrency.get(currency) ?? {
      ledgerQty: 0,
      snapshotQty: 0,
      snapshotEur: 0,
    }
    if (row.authoritative) {
      current.snapshotQty += Number(row.qty)
      current.snapshotEur += Number(row.netEur)
    } else {
      current.ledgerQty += Number(row.qty)
    }
    byCurrency.set(currency, current)
  }
  return [...byCurrency.entries()].map(([currency, balance]) => {
    const ledgerPrice = Number(getLedgerPrice(currency)) || 0
    const qty = balance.ledgerQty + balance.snapshotQty
    const valueEur = balance.ledgerQty * ledgerPrice + balance.snapshotEur
    return {
      currency,
      qty,
      ledgerQty: balance.ledgerQty,
      valueEur,
      lastPrice: qty !== 0 ? valueEur / qty : 0,
    }
  })
}

export function latestSnapshotBatch(rows) {
  const markers = rows.filter(row => row.currency === CURRENT_TOTAL_CURRENCY)
  if (!markers.length) return null
  const marker = markers.reduce((latest, row) => String(row.fetchedAt) > String(latest.fetchedAt) ? row : latest)
  return {
    fetchedAt: String(marker.fetchedAt),
    totalEur: marker.valueEur == null ? null : Number(marker.valueEur),
    valuationIncomplete: rows.some(row => row.currency === CURRENT_UNPRICED_CURRENCY
      && String(row.fetchedAt) === String(marker.fetchedAt)
      && Number(row.amount) > 0),
    holdings: rows
      .filter(row => ![CURRENT_TOTAL_CURRENCY, CURRENT_UNPRICED_CURRENCY].includes(row.currency)
        && String(row.fetchedAt) === String(marker.fetchedAt))
      .map(row => ({
        currency: String(row.currency),
        amount: Number(row.amount),
        valueEur: row.valueEur == null ? null : Number(row.valueEur),
      })),
  }
}
