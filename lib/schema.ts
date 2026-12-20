import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull().default('owner'),
  trialTxLimit: integer('trial_tx_limit').notNull().default(100),
  trialExpiresAt: text('trial_expires_at').notNull(),
  isPremium: integer('is_premium').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  expiresAt: text('expires_at').notNull(),
})

export const wallets = sqliteTable('wallets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  address: text('address'),
  chain: text('chain').notNull().default('manual'),
  type: text('type').notNull().default('manual'),
  lastSyncedBlock: integer('last_synced_block'),
  lastSyncedAt: text('last_synced_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  userId: integer('user_id'),
  archived: integer('archived').notNull().default(0),
})

export const transactions = sqliteTable('transactions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  externalId: text('external_id'),
  date: text('date').notNull(),
  type: text('type').notNull(),
  label: text('label'),
  description: text('description'),
  sentAmount: real('sent_amount'),
  sentCurrency: text('sent_currency'),
  sentValueEur: real('sent_value_eur'),
  receivedAmount: real('received_amount'),
  receivedCurrency: text('received_currency'),
  receivedValueEur: real('received_value_eur'),
  pnlRealized: real('pnl_realized'),
  netValue: real('net_value'),
  txHash: text('tx_hash'),
  walletSourceName: text('wallet_source_name'),
  walletDestName: text('wallet_dest_name'),
  walletId: integer('wallet_id').references(() => wallets.id),
  source: text('source').notNull().default('manual'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  userId: integer('user_id'),
})

/**
 * Append-only evidence for the Ether.fi reconciliation API. This is kept
 * separate from transactions so the old label and every receipt proof remain
 * available after an apply or a later review.
 */
export const etherfiClassificationAudit = sqliteTable('etherfi_classification_audit', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  walletId: integer('wallet_id').notNull().references(() => wallets.id),
  userId: integer('user_id').notNull(),
  transactionId: integer('transaction_id').notNull().references(() => transactions.id),
  externalId: text('external_id').notNull(),
  chainId: integer('chain_id').notNull(),
  txHash: text('tx_hash').notNull(),
  logIndex: integer('log_index').notNull(),
  contractAddress: text('contract_address').notNull(),
  fromAddress: text('from_address').notNull(),
  toAddress: text('to_address').notNull(),
  amountRaw: text('amount_raw').notNull(),
  oldLabel: text('old_label'),
  newLabel: text('new_label').notNull(),
  classificationKind: text('classification_kind').notNull(),
  reason: text('reason'),
  evidence: text('evidence').notNull(),
  action: text('action').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const rules = sqliteTable('rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  priority: integer('priority').notNull().default(0),
  conditions: text('conditions').notNull().default('[]'),
  actionLabel: text('action_label').notNull(),
  actionType: text('action_type').notNull().default('set_label'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  userId: integer('user_id'),
})

export const ruleApplications = sqliteTable('rule_applications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ruleId: integer('rule_id').references(() => rules.id),
  transactionId: integer('transaction_id').references(() => transactions.id),
  appliedAt: text('applied_at').notNull().default(sql`(datetime('now'))`),
})

export const priceCache = sqliteTable('price_cache', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  symbol: text('symbol').notNull(),
  date: text('date').notNull(),
  priceEur: real('price_eur').notNull(),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const taxLots = sqliteTable('tax_lots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  currency: text('currency').notNull(),
  acquiredDate: text('acquired_date').notNull(),
  quantity: real('quantity').notNull(),
  costBasisEur: real('cost_basis_eur').notNull(),
  remainingQty: real('remaining_qty').notNull(),
  transactionId: integer('transaction_id').references(() => transactions.id),
})

export const notifications = sqliteTable('notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(),
  message: text('message').notNull(),
  read: integer('read').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  userId: integer('user_id'),
})

export type User = typeof users.$inferSelect
export type Session = typeof sessions.$inferSelect
export type Wallet = typeof wallets.$inferSelect
export type Transaction = typeof transactions.$inferSelect
export type Rule = typeof rules.$inferSelect
export type NewTransaction = typeof transactions.$inferInsert
export type NewWallet = typeof wallets.$inferInsert
export type NewRule = typeof rules.$inferInsert
export type NewUser = typeof users.$inferInsert
