/**
 * Persistent, exact provenance for labels imported from Koinly (and labels
 * explicitly set by a user).  This module deliberately does not use dates,
 * descriptions, fuzzy amounts, or the global transaction external-id index.
 *
 * The functions accept an @libsql/client-compatible client so the same code
 * can be exercised against the real SQLite/libSQL database in tests and by
 * the API routes.
 */

const TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS koinly_authoritative_label_anchors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identity_key TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    wallet_id INTEGER NOT NULL,
    koinly_id TEXT,
    provider_event_id TEXT,
    tx_hash TEXT,
    leg_direction TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount REAL NOT NULL,
    label TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'koinly_import',
    authority TEXT NOT NULL DEFAULT 'authoritative',
    matchable INTEGER NOT NULL DEFAULT 1,
    transaction_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_koinly_auth_anchor_scope
    ON koinly_authoritative_label_anchors(user_id, wallet_id, tx_hash);
  CREATE INDEX IF NOT EXISTS idx_koinly_auth_anchor_koinly_id
    ON koinly_authoritative_label_anchors(user_id, wallet_id, koinly_id);
  CREATE TABLE IF NOT EXISTS koinly_authoritative_label_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    anchor_id INTEGER,
    user_id INTEGER NOT NULL,
    wallet_id INTEGER,
    transaction_id INTEGER,
    action TEXT NOT NULL,
    old_label TEXT,
    new_label TEXT,
    source TEXT NOT NULL,
    reason TEXT,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_koinly_auth_audit_scope
    ON koinly_authoritative_label_audit(user_id, wallet_id, transaction_id);
`;

export async function ensureKoinlyAuthoritativeSchema(client) {
  await client.executeMultiple(TABLE_DDL);
  // Existing deployments may have created the first version without the
  // transaction link; keep the migration idempotent and local to this table.
  try { await client.execute('ALTER TABLE koinly_authoritative_label_anchors ADD COLUMN transaction_id INTEGER') } catch { /* already exists */ }
  try { await client.execute('CREATE INDEX IF NOT EXISTS idx_koinly_auth_anchor_transaction ON koinly_authoritative_label_anchors(user_id, transaction_id)') } catch { /* already exists */ }
}

function textOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

function normalizeCurrency(value) {
  return textOrNull(value)?.toUpperCase() ?? null;
}

function normalizeLabel(value) {
  return textOrNull(value);
}

function normalizeId(value) {
  return textOrNull(value);
}

function canonicalAmount(value) {
  const number = numberOrNull(value);
  if (number === null) return null;
  // Avoid scientific-notation differences for the normal decimal values in
  // CSV exports while retaining exact numeric equality in SQLite.
  return String(number);
}

function canonicalId(value) {
  const id = normalizeId(value);
  return id ? id.toLowerCase() : '-';
}

function makeIdentityKey({ userId, walletId, koinlyId, providerEventId, txHash, direction, currency, amount, transactionId }) {
  return [
    String(userId),
    String(walletId),
    canonicalId(koinlyId),
    canonicalId(providerEventId),
    canonicalId(txHash),
    direction,
    currency ?? '-',
    canonicalAmount(amount) ?? '-',
    transactionId ?? '-',
  ].join('|');
}

function rowLegs(row) {
  const legs = [];
  const sentAmount = numberOrNull(row.sentAmount);
  const sentCurrency = normalizeCurrency(row.sentCurrency);
  if (sentAmount !== null && sentCurrency) {
    legs.push({ direction: 'sent', currency: sentCurrency, amount: sentAmount });
  }
  const receivedAmount = numberOrNull(row.receivedAmount);
  const receivedCurrency = normalizeCurrency(row.receivedCurrency);
  if (receivedAmount !== null && receivedCurrency) {
    legs.push({ direction: 'received', currency: receivedCurrency, amount: receivedAmount });
  }
  return legs;
}

function normalizedAnchorRows(userId, rows, source) {
  const normalized = [];
  for (const row of rows ?? []) {
    const walletId = Number(row.walletId);
    const label = normalizeLabel(row.label);
    if (!Number.isInteger(userId) || !Number.isInteger(walletId) || walletId <= 0 || !label) continue;

    // externalId is intentionally not treated as a strong identity by itself:
    // legacy rows frequently use a hash there, and hashless rows must not be
    // auto-matched. Parsers put Koinly_ID in koinlyId; sync adapters can pass
    // providerEventId explicitly.
    const koinlyId = normalizeId(row.koinlyId);
    const providerEventId = normalizeId(row.providerEventId);
    const txHash = normalizeId(row.txHash);
    const strongIdentity = Boolean(koinlyId || providerEventId || txHash);
    const transactionId = Number.isInteger(Number(row.transactionId)) && Number(row.transactionId) > 0
      ? Number(row.transactionId)
      : null;
    const legs = rowLegs(row);

    for (const leg of legs) {
      const identityKey = makeIdentityKey({
        userId,
        walletId,
        koinlyId,
        providerEventId,
        txHash,
        direction: leg.direction,
        currency: leg.currency,
        amount: leg.amount,
        transactionId,
      });
      normalized.push({
        identityKey,
        userId,
        walletId,
        koinlyId,
        providerEventId,
        txHash,
        direction: leg.direction,
        currency: leg.currency,
        amount: leg.amount,
        label,
        source: textOrNull(source) ?? 'koinly_import',
        matchable: strongIdentity || transactionId ? 1 : 0,
        transactionId,
      });
    }
  }
  return normalized;
}

/**
 * Upsert one exact anchor per sent/received leg. The caller supplies the
 * authenticated user; row.userId is never trusted. Rows without a strong
 * identity are retained as non-matchable provenance, but can never label a
 * transaction automatically.
 */
export async function upsertKoinlyAuthoritativeAnchors(client, options = {}) {
  const { userId, rows, source = 'koinly_import', reason = 'koinly_import' } = options;
  await ensureKoinlyAuthoritativeSchema(client);
  const anchors = normalizedAnchorRows(Number(userId), rows, source);
  for (const anchor of anchors) {
    await client.execute({
      sql: `INSERT INTO koinly_authoritative_label_anchors
        (identity_key,user_id,wallet_id,koinly_id,provider_event_id,tx_hash,
         leg_direction,currency,amount,label,source,authority,matchable,transaction_id,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
        ON CONFLICT(identity_key) DO UPDATE SET
          koinly_id=excluded.koinly_id,
          provider_event_id=excluded.provider_event_id,
          tx_hash=excluded.tx_hash,
          label=excluded.label,
          source=excluded.source,
          authority='authoritative',
          matchable=excluded.matchable,
          transaction_id=COALESCE(excluded.transaction_id, koinly_authoritative_label_anchors.transaction_id),
          updated_at=datetime('now')`,
      args: [
        anchor.identityKey,
        anchor.userId,
        anchor.walletId,
        anchor.koinlyId,
        anchor.providerEventId,
        anchor.txHash,
        anchor.direction,
        anchor.currency,
        anchor.amount,
        anchor.label,
        anchor.source,
        'authoritative',
        anchor.matchable,
        anchor.transactionId,
        ],
    });
  }

  if (anchors.length) {
    await client.execute({
      sql: `INSERT INTO koinly_authoritative_label_audit
        (idempotency_key,user_id,wallet_id,action,source,reason,details)
        VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(idempotency_key) DO NOTHING`,
      args: [
        `anchor-upsert:${Number(userId)}:${anchors.map(a => a.identityKey).sort().join(',')}`,
        Number(userId),
        anchors[0].walletId,
        'anchor_upsert',
        textOrNull(source) ?? 'koinly_import',
        textOrNull(reason) ?? null,
        JSON.stringify({ count: anchors.length, matchable: anchors.filter(a => a.matchable).length }),
      ],
    });
  }

  return { anchors: anchors.length, matchable: anchors.filter(anchor => anchor.matchable).length };
}

function idListFromRow(row) {
  const ids = [];
  if (row.txHash) ids.push({ column: 'tx_hash', value: row.txHash, caseInsensitive: true });
  const koinlyId = row.koinlyId ?? row.koinly_id;
  const providerEventId = row.providerEventId ?? row.provider_event_id;
  if (koinlyId) ids.push({ column: 'external_id', value: koinlyId, caseInsensitive: true });
  if (providerEventId) ids.push({ column: 'external_id', value: providerEventId, caseInsensitive: true });
  return ids;
}

async function findExactCandidates(client, anchor) {
  if (!anchor.matchable) return [];
  const legPredicate = anchor.leg_direction === 'sent'
    ? 't.sent_currency = ? AND t.sent_amount = ?'
    : 't.received_currency = ? AND t.received_amount = ?';
  if (anchor.transaction_id !== null && anchor.transaction_id !== undefined) {
    const direct = await client.execute({
      sql: `SELECT t.id, t.label
            FROM transactions t
            WHERE t.id = ? AND t.user_id = ? AND t.wallet_id = ? AND ${legPredicate}`,
      args: [anchor.transaction_id, anchor.user_id, anchor.wallet_id, anchor.currency, anchor.amount],
    });
    return direct.rows.map(row => ({ id: Number(row[0]), label: row[1] === null ? null : String(row[1]) }));
  }
  const identityParts = idListFromRow(anchor);
  if (!identityParts.length) return [];

  const idPredicates = [];
  const args = [anchor.user_id, anchor.wallet_id, anchor.currency, anchor.amount];
  for (const identity of identityParts) {
    idPredicates.push(`(lower(t.${identity.column}) = lower(?) AND t.${identity.column} IS NOT NULL)`);
    args.push(identity.value);
  }

  const sql = `SELECT t.id, t.label
    FROM transactions t
    WHERE t.user_id = ?
      AND t.wallet_id = ?
      AND ${anchor.leg_direction === 'sent' ? 't.sent_currency = ? AND t.sent_amount = ?' : 't.received_currency = ? AND t.received_amount = ?'}
      AND (${idPredicates.join(' OR ')})
    ORDER BY t.id`;
  const result = await client.execute({ sql, args });
  return result.rows.map(row => ({ id: Number(row[0]), label: row[1] === null ? null : String(row[1]) }));
}

/**
 * Reapply authoritative labels before any generic classifier. Matching is
 * exact on tenant, wallet, leg, currency, amount, and at least one strong
 * identifier. Zero or multiple candidates are deliberately left untouched.
 */
export async function applyKoinlyAuthoritativeLabels(client, options = {}) {
  const { userId, walletId = null } = options;
  await ensureKoinlyAuthoritativeSchema(client);
  const scopeArgs = [Number(userId)];
  let scope = 'user_id = ? AND matchable = 1';
  if (walletId !== null && walletId !== undefined) {
    scope += ' AND wallet_id = ?';
    scopeArgs.push(Number(walletId));
  }
  const anchorResult = await client.execute({
    sql: `SELECT id,user_id,wallet_id,koinly_id,provider_event_id,tx_hash,
               leg_direction,currency,amount,label,source,matchable,transaction_id
          FROM koinly_authoritative_label_anchors
          WHERE ${scope}
          ORDER BY id`,
    args: scopeArgs,
  });

  const targetByTransaction = new Map();
  let unmatched = 0;
  let ambiguous = 0;
  for (const row of anchorResult.rows) {
    const anchor = {
      id: Number(row[0]),
      user_id: Number(row[1]),
      wallet_id: Number(row[2]),
      koinly_id: row[3] === null ? null : String(row[3]),
      providerEventId: row[4] === null ? null : String(row[4]),
      txHash: row[5] === null ? null : String(row[5]),
      leg_direction: String(row[6]),
      currency: String(row[7]),
      amount: Number(row[8]),
      label: String(row[9]),
      source: String(row[10]),
      matchable: Number(row[11]),
      transaction_id: row[12] === null ? null : Number(row[12]),
    };
    const candidates = await findExactCandidates(client, anchor);
    if (candidates.length === 0) {
      unmatched++;
      continue;
    }
    if (candidates.length !== 1) {
      ambiguous++;
      continue;
    }
    const candidate = candidates[0];
    const previous = targetByTransaction.get(candidate.id);
    if (previous && previous.label !== anchor.label) {
      // Conflicting authoritative anchors are ambiguous too. Never choose a
      // label merely because one row happened to be visited first.
      previous.conflict = true;
      ambiguous++;
      continue;
    }
    targetByTransaction.set(candidate.id, {
      transactionId: candidate.id,
      oldLabel: candidate.label,
      label: anchor.label,
      walletId: anchor.wallet_id,
      userId: anchor.user_id,
      anchorIds: [...(previous?.anchorIds ?? []), anchor.id],
      conflict: previous?.conflict ?? false,
    });
  }

  let applied = 0;
  let alreadyApplied = 0;
  for (const target of targetByTransaction.values()) {
    if (target.conflict) {
      ambiguous++;
      continue;
    }
    for (const anchorId of target.anchorIds) {
      await client.execute({
        sql: `UPDATE koinly_authoritative_label_anchors
              SET transaction_id=?, updated_at=datetime('now')
              WHERE id=? AND user_id=? AND wallet_id=?`,
        args: [target.transactionId, anchorId, target.userId, target.walletId],
      });
    }
    if (target.oldLabel === target.label) {
      alreadyApplied++;
      continue;
    }
    const update = await client.execute({
      sql: `UPDATE transactions
            SET label = ?
            WHERE id = ? AND user_id = ? AND wallet_id = ?`,
      args: [target.label, target.transactionId, target.userId, target.walletId],
    });
    if (Number(update.rowsAffected ?? 0) !== 1) {
      unmatched++;
      continue;
    }
    applied++;
    for (const anchorId of target.anchorIds) {
      await client.execute({
        sql: `INSERT INTO koinly_authoritative_label_audit
          (idempotency_key,anchor_id,user_id,wallet_id,transaction_id,action,
           old_label,new_label,source,reason,details)
          SELECT ?,id,user_id,wallet_id,?,?,?,?,source,?,?
          FROM koinly_authoritative_label_anchors
          WHERE id = ?
          ON CONFLICT(idempotency_key) DO NOTHING`,
        args: [
          `apply:${anchorId}:${target.transactionId}:${target.oldLabel ?? ''}:${target.label}`,
          target.transactionId,
          'apply',
          target.oldLabel,
          target.label,
          'authoritative_exact',
          JSON.stringify({ anchorId, transactionId: target.transactionId }),
          anchorId,
        ],
      });
    }
  }

  return {
    anchors: anchorResult.rows.length,
    applied,
    alreadyApplied,
    ambiguous,
    unmatched,
  };
}

function txToAnchorRow(tx, label, source) {
  return {
    walletId: Number(tx.wallet_id),
    transactionId: Number(tx.id),
    label,
    source,
    koinlyId: textOrNull(tx.external_id),
    providerEventId: null,
    txHash: textOrNull(tx.tx_hash),
    sentAmount: tx.sent_amount,
    sentCurrency: tx.sent_currency,
    receivedAmount: tx.received_amount,
    receivedCurrency: tx.received_currency,
  };
}

/**
 * Explicit, tenant-scoped restoration for the known cashback -> to_pool
 * correction. It is dry-run by default at the route layer and is idempotent
 * by transaction/user/idempotency key. Only Koinly-imported rows are eligible.
 */
export async function restoreKoinlyLabels(client, options = {}) {
  const {
    userId,
    transactionIds = [],
    dryRun = true,
    fromLabel = 'to_pool',
    toLabel = 'cashback',
  } = options;
  await ensureKoinlyAuthoritativeSchema(client);
  const ids = [...new Set((transactionIds ?? []).map(Number).filter(Number.isInteger))];
  if (!ids.length) return { candidates: 0, restored: 0, alreadyRestored: 0, auditReadback: 0, transactions: [] };
  const placeholders = ids.map(() => '?').join(',');
  const result = await client.execute({
    sql: `SELECT t.id,t.user_id,t.wallet_id,t.external_id,t.tx_hash,
                 t.sent_amount,t.sent_currency,t.received_amount,t.received_currency,
                 t.source,t.label
          FROM transactions t
          JOIN wallets w ON w.id = t.wallet_id
          WHERE t.id IN (${placeholders})
            AND t.user_id = ? AND w.user_id = ?
            AND t.source = 'koinly_import'`,
    args: [...ids, Number(userId), Number(userId)],
  });
  const rows = result.rows.map(row => ({
    id: Number(row[0]), userId: Number(row[1]), walletId: Number(row[2]), externalId: row[3],
    txHash: row[4], sentAmount: row[5], sentCurrency: row[6], receivedAmount: row[7],
    receivedCurrency: row[8], source: row[9], label: row[10],
  }));
  const candidates = rows.filter(row => row.label === fromLabel);
  const alreadyRestored = rows.filter(row => row.label === toLabel).length;
  if (dryRun) {
    return {
      candidates: candidates.length,
      restored: 0,
      alreadyRestored,
      auditReadback: 0,
      transactions: candidates.map(row => row.id),
      dryRun: true,
    };
  }

  let restored = 0;
  for (const row of candidates) {
    await upsertKoinlyAuthoritativeAnchors(client, {
      userId: Number(userId),
      source: 'koinly_import',
      reason: 'explicit_label_restoration',
      rows: [txToAnchorRow({
        wallet_id: row.walletId,
        external_id: row.externalId,
        tx_hash: row.txHash,
        sent_amount: row.sentAmount,
        sent_currency: row.sentCurrency,
        received_amount: row.receivedAmount,
        received_currency: row.receivedCurrency,
      }, toLabel, 'koinly_import')],
    });
    const update = await client.execute({
      sql: `UPDATE transactions SET label = ?
            WHERE id = ? AND user_id = ? AND wallet_id = ?
              AND source = 'koinly_import' AND label = ?`,
      args: [toLabel, row.id, Number(userId), row.walletId, fromLabel],
    });
    if (Number(update.rowsAffected ?? 0) === 1) {
      restored++;
      await client.execute({
        sql: `INSERT INTO koinly_authoritative_label_audit
          (idempotency_key, user_id, wallet_id, transaction_id, action,
           old_label, new_label, source, reason, details)
          VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(idempotency_key) DO NOTHING`,
        args: [
          `restore:${Number(userId)}:${row.id}:${fromLabel}:${toLabel}`,
          Number(userId), row.walletId, row.id, 'restore', fromLabel, toLabel,
          'koinly_import', 'explicit_label_restoration',
          JSON.stringify({ transactionId: row.id, fromLabel, toLabel }),
        ],
      });
    }
  }
  const auditIds = candidates.map(row => `restore:${Number(userId)}:${row.id}:${fromLabel}:${toLabel}`);
  const auditReadback = auditIds.length
    ? Number((await client.execute({
      sql: `SELECT COUNT(*) FROM koinly_authoritative_label_audit
            WHERE action='restore' AND user_id=? AND idempotency_key IN (${auditIds.map(() => '?').join(',')})`,
      args: [Number(userId), ...auditIds],
    })).rows[0][0])
    : 0;
  return {
    candidates: candidates.length,
    restored,
    alreadyRestored,
    auditReadback,
    transactions: candidates.map(row => row.id),
    dryRun: false,
  };
}

/**
 * Read-only by default. A caller can use this for an explicit backfill job;
 * it only considers existing Koinly rows with a user/wallet and a strong ID.
 */
export async function backfillKoinlyAuthoritativeLabels(client, options = {}) {
  const { userId, dryRun = true } = options;
  await ensureKoinlyAuthoritativeSchema(client);
  const result = await client.execute({
    sql: `SELECT id,wallet_id,external_id,tx_hash,label,sent_amount,sent_currency,
                 received_amount,received_currency,source
          FROM transactions
          WHERE user_id=? AND source='koinly_import' AND label IS NOT NULL
            AND (tx_hash IS NOT NULL OR external_id IS NOT NULL)`,
    args: [Number(userId)],
  });
  const rows = result.rows.map(row => ({
    id: Number(row[0]), walletId: Number(row[1]), externalId: row[2], txHash: row[3], label: row[4],
    sentAmount: row[5], sentCurrency: row[6], receivedAmount: row[7], receivedCurrency: row[8],
  }));
  if (dryRun) return { candidates: rows.length, anchored: 0, applied: 0, dryRun: true };
  const anchors = await upsertKoinlyAuthoritativeAnchors(client, {
    userId: Number(userId),
    source: 'koinly_import',
    reason: 'unambiguous_backfill',
    rows: rows.map(row => ({
      ...row,
      // Legacy external_id is used only when it is accompanied by tx_hash; a
      // hashless legacy row is intentionally non-matchable.
      koinlyId: row.txHash ? row.externalId : null,
    })),
  });
  const applied = await applyKoinlyAuthoritativeLabels(client, { userId: Number(userId) });
  return { candidates: rows.length, anchored: anchors.matchable, applied: applied.applied, dryRun: false };
}

/** Build a manual-authority row from an existing transaction. */
export function authoritativeRowFromTransaction(transaction, label, source = 'manual') {
  return txToAnchorRow(transaction, label, source);
}
