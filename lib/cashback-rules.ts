import type { DefaultRule } from './koinly-default-rules'

export interface CanonicalRule extends DefaultRule {
  rationale: string
  maxEur?: number
  walletIds?: number[]
}

const KOINLY_DEFAULTS: CanonicalRule[] = [
  {
    name: 'Card: Rebate / Cashback',
    priority: 930,
    rationale: 'Explicit "Card Rebate" / "Card Cashback" markers in exchange or card CSV descriptions.',
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'description', op: 'contains', value: 'Card Rebate' },
    ],
    maxEur: 500,
    actionLabel: 'cashback',
    description: 'Crypto card rebate',
  },
  {
    name: 'Card: Cashback (alternate phrasing)',
    priority: 925,
    rationale: 'CSV exports with "Card Cashback" wording.',
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'description', op: 'contains', value: 'Card Cashback' },
    ],
    maxEur: 500,
    actionLabel: 'cashback',
    description: 'Crypto card cashback',
  },
  {
    name: 'Nexo: CRO cashback',
    priority: 850,
    rationale: 'Nexo card cashback paid in CRO with CSV row type="cashback".',
    conditions: [
      { field: 'type', op: 'eq', value: 'cashback' },
      { field: 'received_currency', op: 'eq', value: 'CRO' },
    ],
    actionLabel: 'cashback',
    description: 'Nexo card cashback in CRO',
  },
  {
    name: 'Nexo: NEXO token cashback',
    priority: 850,
    rationale: 'Nexo card cashback paid in NEXO token.',
    conditions: [
      { field: 'type', op: 'eq', value: 'cashback' },
      { field: 'received_currency', op: 'eq', value: 'NEXO' },
    ],
    maxEur: 50,
    actionLabel: 'cashback',
    description: 'Nexo NEXO-token cashback',
  },
  {
    name: 'Nexo: Exchange fee rebate (0.5%)',
    priority: 845,
    rationale: 'Exchange fee rebate marker in Nexo CSV.',
    conditions: [
      { field: 'description', op: 'contains', value: '0.5 % on top of your Exchange' },
    ],
    maxEur: 50,
    actionLabel: 'cashback',
    description: 'Exchange fee rebate',
  },
  {
    name: 'Nexo: Interest Earned (lending)',
    priority: 880,
    rationale: 'Explicit "Interest Earned" marker classified as lending_interest.',
    conditions: [
      { field: 'description', op: 'contains', value: 'Interest Earned' },
    ],
    actionLabel: 'lending_interest',
    description: 'Savings / lending interest',
  },
  {
    name: 'Lending: generic Interest',
    priority: 500,
    rationale: 'Catch-all for exact "Interest" description from lending platforms.',
    conditions: [
      { field: 'description', op: 'eq', value: 'Interest' },
    ],
    maxEur: 1000,
    actionLabel: 'lending_interest',
    description: 'Generic interest from lending',
  },
  {
    name: 'Starknet: STRK staking/usage rewards',
    priority: 880,
    rationale: 'Small STRK reward distributions.',
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'received_currency', op: 'eq', value: 'STRK' },
    ],
    maxEur: 200,
    actionLabel: 'reward',
    description: 'STRK reward distribution',
  },
  {
    name: 'Scroll: SCR airdrop / rewards',
    priority: 880,
    rationale: 'Small SCR reward distributions.',
    conditions: [
      { field: 'type', op: 'eq', value: 'crypto_deposit' },
      { field: 'received_currency', op: 'eq', value: 'SCR' },
    ],
    maxEur: 200,
    actionLabel: 'reward',
    description: 'Scroll SCR reward distribution',
  },
]

export const CANONICAL_CASHBACK_RULES: CanonicalRule[] = KOINLY_DEFAULTS
export const DANGEROUS_RULE_IDS_TO_DELETE: number[] = []
