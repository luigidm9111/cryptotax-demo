export type IntegrityStatus = 'complete' | 'partial' | 'unavailable'

export interface NullableAggregate {
  /** Null means the total is not certifiable because one or more inputs are missing. */
  value: number | null
  /** Sum of values that were actually present; never a declaration-ready total. */
  observed: number
  count: number
  presentCount: number
  missingCount: number
  status: IntegrityStatus
}

export function aggregateNullable(values: readonly (number | null | undefined)[]): NullableAggregate {
  let observed = 0
  let presentCount = 0
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue
    observed += value
    presentCount += 1
  }
  const missingCount = values.length - presentCount
  const status: IntegrityStatus = values.length === 0
    ? 'complete'
    : missingCount === values.length
      ? 'unavailable'
      : missingCount > 0 ? 'partial' : 'complete'
  return {
    value: missingCount === 0 ? observed : null,
    observed,
    count: values.length,
    presentCount,
    missingCount,
    status,
  }
}

export function aggregateFromSql(
  observed: unknown,
  count: unknown,
  missingCount: unknown,
): NullableAggregate {
  const totalCount = Math.max(0, Number(count) || 0)
  const missing = Math.min(totalCount, Math.max(0, Number(missingCount) || 0))
  const numericObserved = Number(observed)
  const presentCount = Math.max(0, totalCount - missing)
  const safeObserved = Number.isFinite(numericObserved) ? numericObserved : 0
  const status: IntegrityStatus = totalCount === 0
    ? 'complete'
    : missing >= totalCount ? 'unavailable' : missing > 0 ? 'partial' : 'complete'
  return {
    value: missing === 0 && Number.isFinite(numericObserved) ? numericObserved : null,
    observed: safeObserved,
    count: totalCount,
    presentCount,
    missingCount: missing,
    status,
  }
}

export interface DeclarativeExportGate {
  allowed: boolean
  rawExportAllowed: true
  source: 'declared_snapshot' | 'computed'
  status: 'ready' | 'blocked'
  reasons: string[]
}

export function buildDeclarativeExportGate(input: {
  hasDeclaredSnapshot: boolean
  declaredSnapshotComplete?: boolean
  missingMetrics: readonly string[]
  portfolioStatus: IntegrityStatus
  carryForwardComplete: boolean
  policyReady: boolean
}): DeclarativeExportGate {
  const reasons: string[] = []
  const declaredSnapshotComplete = input.hasDeclaredSnapshot && (input.declaredSnapshotComplete ?? true)
  if (!declaredSnapshotComplete) {
    for (const metric of input.missingMetrics) reasons.push(`Dato incompleto: ${metric}`)
    if (input.portfolioStatus !== 'complete') {
      reasons.push(`Valutazione patrimoniale ${input.portfolioStatus}: prezzo/fonte affidabile mancante`)
    }
    if (!input.carryForwardComplete) reasons.push('Storico minusvalenze dichiarate incompleto')
    if (!input.policyReady) reasons.push('Policy fiscale non pronta per un export dichiarativo')
  }
  const allowed = declaredSnapshotComplete || reasons.length === 0
  return {
    allowed,
    rawExportAllowed: true,
    source: declaredSnapshotComplete ? 'declared_snapshot' : 'computed',
    status: allowed ? 'ready' : 'blocked',
    reasons,
  }
}

export function mergeIntegrityStatuses(
  statuses: readonly IntegrityStatus[],
  hasObservedData = false,
): IntegrityStatus {
  if (!hasObservedData) return 'unavailable'
  if (statuses.some(status => status === 'partial' || status === 'unavailable')) return 'partial'
  return 'complete'
}
