function normalizedDate(value) {
  const timestamp = utcTimestamp(value)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : value ?? null
}

export function rowContentIdentity(row) {
  return `content:${JSON.stringify([
    normalizedDate(row.date),
    row.type ?? null,
    row.label ?? null,
    row.description ?? null,
    row.sentAmount ?? null,
    row.sentCurrency ?? null,
    row.sentValueEur ?? null,
    row.receivedAmount ?? null,
    row.receivedCurrency ?? null,
    row.receivedValueEur ?? null,
    row.pnlRealized ?? null,
    row.netValue ?? null,
    row.txHash ?? null,
    row.walletId ?? null,
    row.source ?? null,
  ])}`
}

export function compatibleContentIdentities(row) {
  const identities = new Set([rowContentIdentity(row)])
  const description = String(row.description ?? '').toLowerCase()
  const isInternalNexoMove = description.includes('credit line wallet')
    && description.includes('savings wallet')
  if (!isInternalNexoMove) return identities

  const amount = row.sentAmount ?? row.receivedAmount ?? null
  const currency = row.sentCurrency ?? row.receivedCurrency ?? null
  if (amount === null || !currency) return identities
  identities.add(rowContentIdentity({
    ...row,
    sentAmount: amount,
    sentCurrency: currency,
    receivedAmount: amount,
    receivedCurrency: currency,
  }))
  return identities
}

function rowIdentity(row) {
  if (row.externalId) return `external:${row.externalId}`
  return rowContentIdentity(row)
}

function utcTimestamp(value) {
  if (!value) return Number.NaN
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`
  return new Date(normalized).getTime()
}

export function filterIncrementalRows(
  rows,
  latestImportedDate,
  existingExternalIds = new Set(),
  existingContentIdentities = new Set(),
) {
  const parsedLatestMs = utcTimestamp(latestImportedDate)
  const latestMs = Number.isFinite(parsedLatestMs) ? parsedLatestMs : null
  const seenRows = new Set()
  const kept = []
  let skippedOld = 0
  let skippedDuplicate = 0

  for (const row of rows) {
    const identity = rowIdentity(row)
    if (seenRows.has(identity)
      || (row.externalId && existingExternalIds.has(row.externalId))
      || existingContentIdentities.has(rowContentIdentity(row))) {
      skippedDuplicate++
      continue
    }
    seenRows.add(identity)

    const rowMs = utcTimestamp(row.date)
    if (latestMs !== null && (!Number.isFinite(rowMs) || rowMs < latestMs)) {
      skippedOld++
      continue
    }
    kept.push(row)
  }

  kept.sort((a, b) => {
    const dateDiff = utcTimestamp(a.date) - utcTimestamp(b.date)
    return dateDiff || rowIdentity(a).localeCompare(rowIdentity(b))
  })

  return { kept, skippedOld, skippedDuplicate }
}
