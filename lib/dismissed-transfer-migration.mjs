export const LEGACY_DISMISSED_MATCH_BACKFILL_SQL = `
  INSERT OR IGNORE INTO dismissed_transfer_matches
    (user_id, send_id, recv_id, currency, recv_currency, delta_secs, diff_pct,
     confidence, cross_currency, delayed_settlement, send_previous_label, recv_previous_label)
  SELECT
    s.user_id,
    s.id,
    r.id,
    s.sent_currency,
    r.received_currency,
    CAST(ABS(unixepoch(s.date) - unixepoch(r.date)) AS INTEGER),
    0,
    'high',
    CASE WHEN UPPER(s.sent_currency) <> UPPER(r.received_currency) THEN 1 ELSE 0 END,
    0,
    NULL,
    NULL
  FROM transactions s
  JOIN transactions r
    ON r.user_id = s.user_id
   AND r.id <> s.id
   AND r.label = 'dismissed'
   AND r.tx_hash = s.tx_hash
   AND r.received_currency IS NOT NULL
   AND r.received_amount > 0
  WHERE s.label = 'dismissed'
    AND s.tx_hash IS NOT NULL
    AND s.tx_hash <> ''
    AND s.sent_currency IS NOT NULL
    AND s.sent_amount > 0
    AND (s.wallet_id IS NULL OR r.wallet_id IS NULL OR s.wallet_id <> r.wallet_id)
    AND (SELECT COUNT(*) FROM transactions hx
         WHERE hx.user_id = s.user_id AND hx.tx_hash = s.tx_hash) = 2
    AND (SELECT COUNT(*) FROM transactions sx
         WHERE sx.user_id = s.user_id AND sx.label = 'dismissed'
           AND sx.tx_hash = s.tx_hash AND sx.sent_currency IS NOT NULL AND sx.sent_amount > 0) = 1
    AND (SELECT COUNT(*) FROM transactions rx
         WHERE rx.user_id = s.user_id AND rx.label = 'dismissed'
           AND rx.tx_hash = s.tx_hash AND rx.received_currency IS NOT NULL AND rx.received_amount > 0) = 1
    AND NOT EXISTS (
      SELECT 1 FROM dismissed_transfer_matches d
      WHERE d.user_id = s.user_id
        AND (d.send_id IN (s.id, r.id) OR d.recv_id IN (s.id, r.id))
    )
`

export const LEGACY_DISMISSED_HEURISTIC_BACKFILL_SQL = `
  WITH candidates AS (
    SELECT
      s.user_id,
      s.id AS send_id,
      r.id AS recv_id,
      s.sent_currency AS currency,
      r.received_currency AS recv_currency,
      CAST(ABS(unixepoch(s.date) - unixepoch(r.date)) AS INTEGER) AS delta_secs,
      ABS(s.sent_amount - r.received_amount) / MAX(s.sent_amount, r.received_amount) AS diff_pct
    FROM transactions s
    JOIN transactions r
      ON r.user_id = s.user_id
     AND r.id <> s.id
     AND r.label = 'dismissed'
     AND r.received_currency IS NOT NULL
     AND r.received_amount > 0
    WHERE s.label = 'dismissed'
      AND s.sent_currency IS NOT NULL
      AND s.sent_amount > 0
      AND UPPER(s.sent_currency) = UPPER(r.received_currency)
      AND ABS(unixepoch(s.date) - unixepoch(r.date)) <= 86400
      AND ABS(s.sent_amount - r.received_amount) / MAX(s.sent_amount, r.received_amount) <= 0.02
      AND (s.wallet_id IS NULL OR r.wallet_id IS NULL OR s.wallet_id <> r.wallet_id)
      AND NOT EXISTS (
        SELECT 1 FROM dismissed_transfer_matches d
        WHERE d.user_id = s.user_id
          AND (d.send_id IN (s.id, r.id) OR d.recv_id IN (s.id, r.id))
      )
  ), unique_pairs AS (
    SELECT c.*
    FROM candidates c
    WHERE (SELECT COUNT(*) FROM candidates x WHERE x.user_id=c.user_id AND x.send_id=c.send_id) = 1
      AND (SELECT COUNT(*) FROM candidates x WHERE x.user_id=c.user_id AND x.recv_id=c.recv_id) = 1
  )
  INSERT OR IGNORE INTO dismissed_transfer_matches
    (user_id, send_id, recv_id, currency, recv_currency, delta_secs, diff_pct,
     confidence, cross_currency, delayed_settlement, send_previous_label, recv_previous_label)
  SELECT user_id, send_id, recv_id, currency, recv_currency, delta_secs, diff_pct * 100.0,
         CASE WHEN delta_secs <= 900 AND diff_pct <= 0.001 THEN 'high' ELSE 'medium' END,
         0, 0, NULL, NULL
  FROM unique_pairs
`

export async function backfillLegacyDismissedMatches(db) {
  const exact = await db.execute(LEGACY_DISMISSED_MATCH_BACKFILL_SQL)
  const heuristic = await db.execute(LEGACY_DISMISSED_HEURISTIC_BACKFILL_SQL)
  return Number(exact.rowsAffected ?? 0) + Number(heuristic.rowsAffected ?? 0)
}
