function eligibleLabel(label) {
  return label == null || String(label) === '' || String(label) === 'to_pool'
}

async function loadEligiblePair(tx, userId, sendId, recvId) {
  // Older standalone maintenance databases used by transfer tools may not
  // have the provenance table yet. The app creates it during initDb(); when
  // present, an anchored transaction is never eligible for generic pair
  // relabelling (including the legacy to_pool exception).
  let authoritativeGuard = ''
  try {
    await tx.execute('SELECT id FROM koinly_authoritative_label_anchors LIMIT 1')
    authoritativeGuard = `
      AND NOT EXISTS (
        SELECT 1 FROM koinly_authoritative_label_anchors a
        WHERE a.user_id = ? AND a.transaction_id = transactions.id
      )`
  } catch (error) {
    // Only a genuinely absent provenance table means a pre-provenance
    // maintenance DB. Any other error (locked, schema mismatch, connection)
    // must fail closed so generic matching cannot overwrite anchored labels.
    if (!/no such table/i.test(String(error?.message ?? error))) throw error
  }
  const current = await tx.execute({
    sql: `SELECT id, label FROM transactions
          WHERE user_id=? AND id IN (?,?)${authoritativeGuard}`,
    args: authoritativeGuard ? [userId, sendId, recvId, userId] : [userId, sendId, recvId],
  })
  const labels = new Map(current.rows.map(row => [Number(row[0]), row[1]]))
  if (current.rows.length !== 2 || !eligibleLabel(labels.get(sendId)) || !eligibleLabel(labels.get(recvId))) {
    throw new Error('Transfer pair is stale')
  }
  return labels
}

function assertSingleRow(result) {
  if (Number(result.rowsAffected) !== 1) throw new Error('Transfer pair changed concurrently')
}

export async function applyTransferPair(db, match) {
  const tx = await db.transaction('write')
  try {
    await loadEligiblePair(tx, match.userId, match.sendId, match.recvId)
    const send = await tx.execute({
      sql: `UPDATE transactions
            SET label='transfer',
                type=CASE WHEN type='crypto_withdrawal' THEN type ELSE 'transfer' END,
                wallet_dest_name=COALESCE(?,wallet_dest_name)
            WHERE id=? AND user_id=?`,
      args: [match.recvWallet !== '?' ? match.recvWallet : null, match.sendId, match.userId],
    })
    const recv = await tx.execute({
      sql: `UPDATE transactions
            SET label='transfer',
                type=CASE WHEN type='crypto_deposit' THEN type ELSE 'transfer' END,
                wallet_source_name=COALESCE(?,wallet_source_name)
            WHERE id=? AND user_id=?`,
      args: [match.sendWallet !== '?' ? match.sendWallet : null, match.recvId, match.userId],
    })
    assertSingleRow(send)
    assertSingleRow(recv)
    await tx.commit()
  } catch (error) {
    await tx.rollback()
    throw error
  }
}

export async function applyExchangePair(db, match) {
  const tx = await db.transaction('write')
  try {
    await loadEligiblePair(tx, match.userId, match.sendId, match.recvId)
    const send = await tx.execute({
      sql: `UPDATE transactions
            SET label='exchange', type=CASE WHEN type='crypto_withdrawal' THEN type ELSE 'exchange' END
            WHERE id=? AND user_id=?`,
      args: [match.sendId, match.userId],
    })
    const recv = await tx.execute({
      sql: `UPDATE transactions
            SET label='exchange', type=CASE WHEN type='crypto_deposit' THEN type ELSE 'exchange' END
            WHERE id=? AND user_id=?`,
      args: [match.recvId, match.userId],
    })
    assertSingleRow(send)
    assertSingleRow(recv)
    await tx.commit()
  } catch (error) {
    await tx.rollback()
    throw error
  }
}

export async function dismissTransferPair(db, match) {
  const tx = await db.transaction('write')
  try {
    const labels = await loadEligiblePair(tx, match.userId, match.sendId, match.recvId)
    await tx.execute({
      sql: `INSERT OR REPLACE INTO dismissed_transfer_matches
            (user_id, send_id, recv_id, currency, recv_currency, delta_secs, diff_pct,
             confidence, cross_currency, delayed_settlement, send_previous_label, recv_previous_label)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [match.userId, match.sendId, match.recvId, match.currency, match.recvCurrency,
        match.deltaSecs, match.diffPct, match.confidence, match.crossCurrency ? 1 : 0,
        match.delayedSettlement ? 1 : 0, labels.get(match.sendId) ?? null, labels.get(match.recvId) ?? null],
    })
    const send = await tx.execute({
      sql: `UPDATE transactions SET label='dismissed' WHERE id=? AND user_id=?`,
      args: [match.sendId, match.userId],
    })
    const recv = await tx.execute({
      sql: `UPDATE transactions SET label='dismissed' WHERE id=? AND user_id=?`,
      args: [match.recvId, match.userId],
    })
    assertSingleRow(send)
    assertSingleRow(recv)
    await tx.commit()
  } catch (error) {
    await tx.rollback()
    throw error
  }
}

export async function restoreUnresolvedLegacyDismissed(db, userId) {
  const result = await db.execute({
    sql: `UPDATE transactions AS t SET label=NULL
          WHERE t.user_id=? AND t.label='dismissed'
            AND NOT EXISTS (
              SELECT 1 FROM dismissed_transfer_matches d
              WHERE d.user_id=t.user_id AND (d.send_id=t.id OR d.recv_id=t.id)
            )`,
    args: [userId],
  })
  return Number(result.rowsAffected ?? 0)
}

export async function restoreDismissedPair(db, match) {
  const tx = await db.transaction('write')
  try {
    const verified = await tx.execute({
      sql: `SELECT d.send_previous_label, d.recv_previous_label
            FROM dismissed_transfer_matches d
            JOIN transactions s ON s.id=d.send_id AND s.user_id=d.user_id AND s.label='dismissed'
            JOIN transactions r ON r.id=d.recv_id AND r.user_id=d.user_id AND r.label='dismissed'
            WHERE d.user_id=? AND d.send_id=? AND d.recv_id=?`,
      args: [match.userId, match.sendId, match.recvId],
    })
    if (verified.rows.length !== 1) throw new Error('Dismissed transfer pair is stale')
    const send = await tx.execute({
      sql: `UPDATE transactions SET label=? WHERE id=? AND user_id=? AND label='dismissed'`,
      args: [verified.rows[0][0], match.sendId, match.userId],
    })
    const recv = await tx.execute({
      sql: `UPDATE transactions SET label=? WHERE id=? AND user_id=? AND label='dismissed'`,
      args: [verified.rows[0][1], match.recvId, match.userId],
    })
    const removed = await tx.execute({
      sql: `DELETE FROM dismissed_transfer_matches WHERE user_id=? AND send_id=? AND recv_id=?`,
      args: [match.userId, match.sendId, match.recvId],
    })
    assertSingleRow(send)
    assertSingleRow(recv)
    assertSingleRow(removed)
    await tx.commit()
  } catch (error) {
    await tx.rollback()
    throw error
  }
}
