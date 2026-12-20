/**
 * Default rules that replicate Koinly's built-in transaction classification logic.
 * Priority 1000+ = Koinly default (takes precedence over user rules with lower priority).
 */

export interface DefaultRule {
  name: string
  priority: number
  conditions: Array<{ field: string; op: string; value: string }>
  actionLabel: string
  description: string
}

export const KOINLY_DEFAULT_RULES: DefaultRule[] = [
  // ── Transfers (inter-wallet, no tax event) ──────────────────────────────
  {
    name: 'Koinly: Transfer inter-wallet',
    priority: 1000,
    conditions: [{ field: 'type', op: 'eq', value: 'transfer' }],
    actionLabel: 'transfer',
    description: 'Movimento tra propri wallet — non è un evento fiscale',
  },

  // ── Cashback ────────────────────────────────────────────────────────────
  {
    name: 'Koinly: Crypto cashback deposit',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'label', op: 'eq', value: 'cashback' },
    ],
    actionLabel: 'cashback',
    description: 'Crypto cashback ricevuto (es. Crypto.com CRO cashback)',
  },
  {
    name: 'Koinly: Cashback type',
    priority: 940,
    conditions: [{ field: 'type', op: 'eq', value: 'cashback' }],
    actionLabel: 'cashback',
    description: 'Transazione di tipo cashback',
  },
  {
    name: 'Koinly: Cashback da descrizione',
    priority: 500,
    conditions: [{ field: 'description', op: 'contains', value: 'cashback' }],
    actionLabel: 'cashback',
    description: 'Descrizione contiene "cashback"',
  },
  {
    name: 'Koinly: CRC cashback (Gnosis Pay)',
    priority: 930,
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'received_currency', op: 'eq', value: 'CRC' },
      { field: 'wallet_dest_name', op: 'in', value: 'Gnosis app|Gnosis PAY' },
    ],
    actionLabel: 'cashback',
    description: 'CRC cashback ricevuto sul wallet personale Gnosis Pay',
  },

  // ── Reward / Staking ────────────────────────────────────────────────────
  {
    name: 'Koinly: Staking/interest reward',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'label', op: 'eq', value: 'reward' },
    ],
    actionLabel: 'reward',
    description: 'Reward da staking o interesse',
  },
  {
    name: 'Koinly: Reward descrizione Interest',
    priority: 500,
    conditions: [{ field: 'description', op: 'eq', value: 'Interest' }],
    actionLabel: 'lending_interest',
    description: 'Interesse da lending (descrizione = "Interest")',
  },
  {
    name: 'Koinly: Reward type',
    priority: 940,
    conditions: [{ field: 'type', op: 'eq', value: 'reward' }],
    actionLabel: 'reward',
    description: 'Tipo reward',
  },

  // ── Loan / Nexo ─────────────────────────────────────────────────────────
  {
    name: 'Koinly: Fiat loan withdrawal',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'fiat_deposit' },
      { field: 'label', op: 'eq', value: 'loan' },
    ],
    actionLabel: 'loan',
    description: 'Prelievo fiat su prestito Nexo — non è reddito',
  },
  {
    name: 'Koinly: Loan fee (interest paid)',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'fiat_withdrawal' },
      { field: 'label', op: 'eq', value: 'loan_fee' },
    ],
    actionLabel: 'loan_fee',
    description: 'Interesse pagato sul prestito — onere deducibile',
  },
  {
    name: 'Koinly: Loan repayment',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'fiat_withdrawal' },
      { field: 'label', op: 'eq', value: 'loan_repayment' },
    ],
    actionLabel: 'loan_repayment',
    description: 'Rimborso del capitale prestito — non è spesa',
  },
  {
    name: 'Koinly: Nexo card loan (descrizione)',
    priority: 600,
    conditions: [{ field: 'description', op: 'contains', value: 'Nexo Card Loan' }],
    actionLabel: 'loan',
    description: 'Prelievo tramite Nexo Card Loan',
  },

  // ── Gas fees / Costs ────────────────────────────────────────────────────
  {
    name: 'Koinly: Crypto withdrawal cost (gas)',
    priority: 950,
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_withdrawal' },
      { field: 'label', op: 'eq', value: 'cost' },
    ],
    actionLabel: 'cost',
    description: 'Gas fee o costo di prelievo crypto — onere deducibile',
  },

  // ── Exchange / Swap ─────────────────────────────────────────────────────
  {
    name: 'Koinly: Exchange swap',
    priority: 900,
    conditions: [
      { field: 'type', op: 'eq', value: 'exchange' },
      { field: 'label', op: 'eq', value: 'swap' },
    ],
    actionLabel: 'swap',
    description: 'Scambio crypto-per-crypto (swap)',
  },
]

export function koinlyRulesToDb() {
  return KOINLY_DEFAULT_RULES.map(r => ({
    name: r.name,
    priority: r.priority,
    conditions: JSON.stringify(r.conditions),
    actionLabel: r.actionLabel,
    actionType: 'set_label' as const,
    isActive: 1,
  }))
}
