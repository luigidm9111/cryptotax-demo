export async function commitNexoImport(client, {
  walletId, userId, rows,
}) {
  const tx = await client.transaction('write')
  let inserted = 0
  try {
    if (!walletId) throw new Error('Nexo wallet missing')
    const targetWalletId = walletId
    const ownedWallet = await tx.execute({
      sql: `UPDATE wallets SET user_id = COALESCE(user_id, ?)
            WHERE id = ? AND (user_id = ? OR user_id IS NULL)`,
      args: [userId, targetWalletId, userId],
    })
    if (ownedWallet.rowsAffected !== 1) throw new Error('Nexo wallet not owned')

    for (const row of rows) {
      const namespace = `nexo:${userId}:`
      const externalId = row.externalId
        ? (row.externalId.startsWith(namespace) ? row.externalId : `${namespace}${row.externalId}`)
        : null
      const result = await tx.execute({
        sql: `INSERT INTO transactions (
          external_id, date, type, label, description,
          sent_amount, sent_currency, sent_value_eur,
          received_amount, received_currency, received_value_eur,
          pnl_realized, net_value, tx_hash,
          wallet_source_name, wallet_dest_name, wallet_id, source, user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(external_id) DO NOTHING`,
        args: [
          externalId, row.date, row.type, row.label ?? null, row.description ?? null,
          row.sentAmount ?? null, row.sentCurrency ?? null, row.sentValueEur ?? null,
          row.receivedAmount ?? null, row.receivedCurrency ?? null, row.receivedValueEur ?? null,
          row.pnlRealized ?? null, row.netValue ?? null, row.txHash ?? null,
          row.walletSourceName ?? null, row.walletDestName ?? null, targetWalletId,
          row.source ?? 'csv_nexo', userId,
        ],
      })
      inserted += result.rowsAffected
    }

    await tx.execute({
      sql: `UPDATE transactions
            SET sent_amount = received_amount,
                sent_currency = received_currency,
                user_id = COALESCE(user_id, ?)
            WHERE wallet_id = ? AND source = 'csv_nexo' AND type = 'transfer'
              AND (user_id = ? OR user_id IS NULL)
              AND sent_amount IS NULL AND received_amount IS NOT NULL
              AND lower(description) LIKE '%credit line wallet%'
              AND lower(description) LIKE '%savings wallet%'`,
      args: [userId, targetWalletId, userId],
    })
    await tx.execute({
      sql: `UPDATE transactions
            SET received_amount = sent_amount,
                received_currency = sent_currency,
                user_id = COALESCE(user_id, ?)
            WHERE wallet_id = ? AND source = 'csv_nexo' AND type = 'transfer'
              AND (user_id = ? OR user_id IS NULL)
              AND received_amount IS NULL AND sent_amount IS NOT NULL
              AND lower(description) LIKE '%credit line wallet%'
              AND lower(description) LIKE '%savings wallet%'`,
      args: [userId, targetWalletId, userId],
    })

    await tx.commit()
    return { inserted, walletId: targetWalletId }
  } catch (error) {
    await tx.rollback()
    throw error
  }
}
