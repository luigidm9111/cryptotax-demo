import { walletAddressSql } from './wallet-chain-identity.mjs'
const WALLET_IDENTITY = `CASE
  WHEN lower(w.type) = 'onchain' AND w.address IS NOT NULL
    THEN lower(w.chain) || char(0) || ${walletAddressSql('w')}
  ELSE 'wallet:' || CAST(w.id AS TEXT)
END`

// Canonicalization is tenant-scoped by the effective transaction owner. An
// ownerless wallet uses the transaction user as its tenant; only a legacy
// transaction with no user falls back to the wallet database id.
const EFFECTIVE_USER_ID = 'COALESCE(t.user_id, w.user_id)'
const WALLET_SCOPE = `CASE
  WHEN w.user_id IS NOT NULL
    THEN CAST(w.user_id AS TEXT)
  WHEN t.user_id IS NOT NULL
    THEN CAST(t.user_id AS TEXT)
  ELSE 'wallet:' || CAST(w.id AS TEXT)
END || char(0) || ${WALLET_IDENTITY}`

const TRANSACTION_FINGERPRINT = `json_array(
  t.external_id, t.date, t.type, t.label, t.description,
  t.sent_amount, t.sent_currency, t.sent_value_eur,
  t.received_amount, t.received_currency, t.received_value_eur,
  t.tx_hash, t.wallet_source_name, t.wallet_dest_name
)`

// Chiave di dedup on-chain: quando c'e' un tx_hash per un leg single-side, quella e' la
// firma stabile della stessa on-chain tx. Monerium EURe v1+v2 emettono DUE Transfer con
// STESSO hash/importo/direzione di muovere EURE: vanno collassate a 1. Il fallback per
// i leg senza hash usa il fingerprint. La direction è encoded inclus positive nel
// fatto che sent/received con same valor su both sides (exchange) hanno fingerprint
// diverso: per un singolo leg (sent XOR received) il dedup usa (currency+amount) per
// riconoscere v1==v2, mentre per uno swap (sent AND received non-null) NON deve
// collassare leg diversi dello stesso hash.
const DEDUP_KEY = `CASE
  WHEN t.tx_hash IS NOT NULL AND t.tx_hash != '' THEN
    json_array(
      ${WALLET_IDENTITY},
      lower(t.tx_hash),
      t.sent_currency, t.received_currency,
      COALESCE(t.sent_amount,0), COALESCE(t.received_amount,0),
      t.type
    )
  ELSE ${TRANSACTION_FINGERPRINT}
END`

export const DEDUPLICATED_WALLET_TRANSACTIONS_CTE = `
wallet_scopes AS (
  SELECT w.id,
         w.user_id,
         ${WALLET_IDENTITY} AS wallet_identity,
         COALESCE(w.archived, 0) AS wallet_archived
  FROM wallets w
),
wallet_transaction_candidates AS (
  SELECT t.*,
         ${EFFECTIVE_USER_ID} AS effective_user_id,
         ${WALLET_IDENTITY} AS wallet_identity,
         ${WALLET_SCOPE} AS wallet_scope,
         ${TRANSACTION_FINGERPRINT} AS transaction_fingerprint,
         ${DEDUP_KEY} AS dedup_key,
         COALESCE(w.archived, 0) AS wallet_archived
  FROM transactions t
  JOIN wallets w ON w.id = t.wallet_id
  WHERE w.user_id IS NOT NULL AND (t.user_id IS NULL OR t.user_id = w.user_id)
),
wallet_transaction_candidates_with_canonical AS (
  SELECT c.*,
         (
           SELECT MIN(active.id)
           FROM wallet_scopes active
           WHERE active.wallet_archived = 0
             AND active.user_id = c.effective_user_id
             AND (
               CASE
                 WHEN active.user_id IS NOT NULL THEN CAST(active.user_id AS TEXT)
                 WHEN c.user_id IS NOT NULL THEN CAST(c.user_id AS TEXT)
                 ELSE 'wallet:' || CAST(active.id AS TEXT)
               END || char(0) || active.wallet_identity
             ) = c.wallet_scope
         ) AS active_canonical_wallet_id,
         (
           SELECT MIN(fallback.id)
           FROM wallet_scopes fallback
           WHERE fallback.user_id = c.effective_user_id AND (
             CASE
               WHEN fallback.user_id IS NOT NULL THEN CAST(fallback.user_id AS TEXT)
               WHEN c.user_id IS NOT NULL THEN CAST(c.user_id AS TEXT)
               ELSE 'wallet:' || CAST(fallback.id AS TEXT)
             END || char(0) || fallback.wallet_identity
           ) = c.wallet_scope
         ) AS fallback_canonical_wallet_id,
         ROW_NUMBER() OVER (
           PARTITION BY c.wallet_scope, c.transaction_fingerprint, c.wallet_id
           ORDER BY c.id
         ) AS occurrence_rank
  FROM wallet_transaction_candidates c
),
identity_transaction_occurrences AS (
  SELECT c.*,
         ROW_NUMBER() OVER (
           PARTITION BY c.wallet_scope, c.dedup_key
           ORDER BY c.wallet_archived ASC, c.wallet_id ASC, c.id ASC
         ) AS duplicate_rank
  FROM wallet_transaction_candidates_with_canonical c
),
deduplicated_wallet_transactions AS (
  SELECT id, external_id, date, type, label, description,
         sent_amount, sent_currency, sent_value_eur,
         received_amount, received_currency, received_value_eur,
         pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name,
         COALESCE(active_canonical_wallet_id, fallback_canonical_wallet_id) AS wallet_id,
         source, created_at, user_id,
         wallet_id AS original_wallet_id, effective_user_id,
         wallet_scope, dedup_key
  FROM identity_transaction_occurrences
  WHERE duplicate_rank = 1
)`