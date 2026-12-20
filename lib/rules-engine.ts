import type { Transaction, Rule } from './schema'

export type ConditionField =
  | 'type' | 'label' | 'description' | 'sentCurrency' | 'receivedCurrency'
  | 'sentValueEur' | 'receivedValueEur' | 'pnlRealized' | 'netValue' | 'txHash'
  | 'walletSourceName' | 'walletDestName' | 'onchainSender' | 'onchainRecipient'

const FIELD_ALIASES: Record<string, ConditionField> = {
  sent_currency: 'sentCurrency', received_currency: 'receivedCurrency',
  sent_value_eur: 'sentValueEur', received_value_eur: 'receivedValueEur',
  pnl_realized: 'pnlRealized', net_value: 'netValue', tx_hash: 'txHash',
  wallet_source_name: 'walletSourceName', wallet_dest_name: 'walletDestName',
  onchain_sender: 'onchainSender', onchain_recipient: 'onchainRecipient',
}

export type ConditionOp = 'eq' | 'neq' | 'contains' | 'not_contains' | 'gt' | 'lt' | 'gte' | 'lte' | 'is_empty' | 'not_empty' | 'in' | 'not_in'

export interface Condition {
  field: ConditionField
  op: ConditionOp
  value: string
}

export interface ParsedRule extends Omit<Rule, 'conditions'> {
  parsedConditions: Condition[]
}

function getField(tx: Transaction, field: ConditionField | string): string | number | null {
  const normalized = FIELD_ALIASES[field] ?? field as ConditionField
  if (normalized === 'onchainSender' || normalized === 'onchainRecipient') {
    const description = String(tx.description ?? '')
    const direction = normalized === 'onchainSender' ? 'from' : 'to'
    return description.match(new RegExp(`\\b${direction}\\s+(0x[a-fA-F0-9]{40})\\b`, 'i'))?.[1] ?? null
  }
  const map: Record<Exclude<ConditionField, 'onchainSender' | 'onchainRecipient'>, keyof Transaction> = {
    type: 'type',
    label: 'label',
    description: 'description',
    sentCurrency: 'sentCurrency',
    receivedCurrency: 'receivedCurrency',
    sentValueEur: 'sentValueEur',
    receivedValueEur: 'receivedValueEur',
    pnlRealized: 'pnlRealized',
    netValue: 'netValue',
    txHash: 'txHash',
    walletSourceName: 'walletSourceName',
    walletDestName: 'walletDestName',
  }
  const key = map[normalized as Exclude<ConditionField, 'onchainSender' | 'onchainRecipient'>]
  if (!key) return null

  // fall back to the snake_case form so rules work in both code paths.
  const camel = tx[key] as string | number | null | undefined
  if (camel !== undefined && camel !== null) return camel
  const snakeKey = (key as string).replace(/[A-Z]/g, (m) => '_' + m.toLowerCase())
  return ((tx as unknown as Record<string, unknown>)[snakeKey] as string | number | null | undefined) ?? null
}

function evalCondition(tx: Transaction, cond: Condition): boolean {
  // Guard against malformed rules (e.g. empty/undefined field or op).
  // Without this, getField() would call `(undefined).replace(...)` and crash
  // the whole sync. Returning false here means "rule does not match", which
  // is the safest default — a mal-formed rule must not classify ANY tx.
  if (!cond || !cond.field || !cond.op) return false
  const raw = getField(tx, cond.field)
  const strVal = raw !== null ? String(raw).toLowerCase() : ''
  const condVal = cond.value != null ? String(cond.value).toLowerCase() : ''

  switch (cond.op) {
    case 'eq': return strVal === condVal
    case 'neq': return strVal !== condVal
    case 'contains': return strVal.includes(condVal)
    case 'not_contains': return !strVal.includes(condVal)
    case 'gt': return Number(raw) > Number(cond.value)
    case 'lt': return Number(raw) < Number(cond.value)
    case 'gte': return Number(raw) >= Number(cond.value)
    case 'lte': return Number(raw) <= Number(cond.value)
    case 'is_empty': return raw === null || strVal === ''
    case 'not_empty': return raw !== null && strVal !== ''
    // 'in' / 'not_in': value is a pipe-separated list, e.g. "CRC|GCRC|S-GCRC".
    // We split on | and match (case-insensitive) against the field.
    case 'in': return condVal.split('|').map(s => s.trim()).filter(Boolean).includes(strVal)
    case 'not_in': return !condVal.split('|').map(s => s.trim()).filter(Boolean).includes(strVal)
    default: return false
  }
}

export function parseRule(rule: Rule): ParsedRule {
  let parsedConditions: Condition[] = []
  try {
    parsedConditions = JSON.parse(rule.conditions)
  } catch {
    parsedConditions = []
  }
  return { ...rule, parsedConditions }
}

/**
 * Rules from libsql `client.execute()` come in snake_case (is_active),
 * mentre Drizzle `db.select()` restituisce camelCase (isActive).
 * Per non spaccare chiunque usi l'uno o l'altro, normalizziamo qui:
 * qualunque delle due forme presente sul rule object conta come "attivo".
 */
function _isRuleActive(r: { isActive?: unknown; is_active?: unknown }): boolean {
  const v = r.isActive ?? r.is_active
  return v === 1 || v === true || v === '1'
}

/**
 * Exported because callers (e.g. the sync endpoint) need the same
 * snake/camel-active check when they re-derive the matching rule for
 * amount-cap enforcement.
 */
export function isRuleActive(r: { isActive?: unknown; is_active?: unknown }): boolean {
  return _isRuleActive(r)
}

export function matchesRule(tx: Transaction, rule: ParsedRule): boolean {
  if (!_isRuleActive(rule)) return false
  return rule.parsedConditions.every(cond => evalCondition(tx, cond))
}

export function applyRules(txs: Transaction[], rules: Rule[]): Map<number, string> {
  const parsed = rules
    .map(parseRule)
    .filter(r => _isRuleActive(r))
    .sort((a, b) => b.priority - a.priority)

  const result = new Map<number, string>()

  for (const tx of txs) {
    for (const rule of parsed) {
      if (matchesRule(tx, rule)) {
        result.set(tx.id, rule.actionLabel)
        break // first matching rule wins (priority order)
      }
    }
  }

  return result
}

/**
 * Apply rules to a restricted set of tx ids. Returns the number of rows whose
 * label was actually changed. Used by the sync endpoint to re-label just the
 * freshly-inserted transactions without re-touching the whole DB.
 */
export function applyRulesToIds(
  txRows: Array<Record<string, unknown>>,
  rules: Array<Record<string, unknown>>,
  options: { onlyUnlabeled?: boolean } = {},
): Map<number, string> {
  const { onlyUnlabeled = true } = options
  const txs = txRows
    .filter(r => !onlyUnlabeled || r.label == null)
    .map(r => ({
      id: Number(r.id),
      type: String(r.type ?? ''),
      label: (r.label as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      sentCurrency: (r.sent_currency as string | null) ?? null,
      receivedCurrency: (r.received_currency as string | null) ?? null,
      sentValueEur: r.sent_value_eur != null ? Number(r.sent_value_eur) : null,
      receivedValueEur: r.received_value_eur != null ? Number(r.received_value_eur) : null,
      pnlRealized: r.pnl_realized != null ? Number(r.pnl_realized) : null,
      netValue: r.net_value != null ? Number(r.net_value) : null,
      txHash: (r.tx_hash as string | null) ?? null,
      walletSourceName: (r.wallet_source_name as string | null) ?? null,
      walletDestName: (r.wallet_dest_name as string | null) ?? null,
    })) as unknown as Transaction[]
  const normalizedRules: Rule[] = rules.map(r => ({
    id: Number(r.id),
    name: String(r.name ?? ''),
    priority: Number(r.priority ?? 0),
    conditions: String(r.conditions ?? '[]'),
    actionLabel: String(r.actionLabel ?? r.action_label ?? ''),
    actionType: String(r.actionType ?? r.action_type ?? 'set_label'),
    isActive: Number(r.isActive ?? r.is_active ?? 0),
  })) as unknown as Rule[]
  return applyRules(txs, normalizedRules)
}

// Extract implicit rules from transaction data
export function extractImplicitRules(txs: Transaction[]): Array<{ name: string; conditions: Condition[]; actionLabel: string; priority: number }> {
  const seen = new Map<string, { conditions: Condition[]; actionLabel: string; count: number }>()

  for (const tx of txs) {
    if (!tx.label) continue
    const key = `${tx.type}::${tx.label}`
    if (!seen.has(key)) {
      seen.set(key, {
        conditions: [{ field: 'type', op: 'eq', value: tx.type }],
        actionLabel: tx.label,
        count: 0,
      })
    }
    seen.get(key)!.count++
  }

  return Array.from(seen.entries())
    .filter(([, v]) => v.count >= 2)
    .map(([key, v]) => ({
      name: `Auto: ${key}`,
      conditions: v.conditions,
      actionLabel: v.actionLabel,
      priority: v.count,
    }))
    .sort((a, b) => b.priority - a.priority)
}
