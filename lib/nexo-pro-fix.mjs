import { createHash } from 'node:crypto'

const FIELDS = ['id','date','type','label','description','sent_amount','sent_currency','received_amount','received_currency','wallet_source_name','wallet_dest_name','wallet_id','user_id']
const ELIGIBLE = `t.user_id=? AND t.type IN ('crypto_deposit','crypto_withdrawal')
  AND COALESCE(t.label,'')='' AND (lower(t.description) LIKE '%nexo pro%' OR lower(t.description) LIKE '%nexopro%')
  AND EXISTS(SELECT 1 FROM wallets w WHERE w.id=t.wallet_id AND w.user_id=t.user_id AND lower(w.chain) IN ('nexo','nexo_pro'))`
const versionOf = row => createHash('sha256').update(JSON.stringify(row)).digest('hex')
const conflict = () => Object.assign(new Error('Candidati cambiati: ricarica anteprima prima di approvare.'), { status: 409 })

export async function previewNexoProFix(client, userId) {
  const result = await client.execute({ sql: `SELECT ${FIELDS.map(f => `t.${f}`).join(',')} FROM transactions t WHERE ${ELIGIBLE} ORDER BY t.date DESC,t.id DESC LIMIT 501`, args: [userId] })
  const candidates = result.rows.map(r => {
    const row = FIELDS.map((f,i) => r[i] ?? r[f] ?? null)
    const current = Object.fromEntries(FIELDS.map((f,i) => [f,row[i]]))
    const deposit = current.type === 'crypto_deposit'
    return { id: Number(current.id), version: versionOf(row), date: String(current.date),
      sentAmount: current.sent_amount, sentCurrency: current.sent_currency,
      receivedAmount: current.received_amount, receivedCurrency: current.received_currency,
      current: { type: current.type, label: current.label, source: current.wallet_source_name, dest: current.wallet_dest_name },
      proposed: { type: 'transfer', label: 'transfer', source: deposit ? 'Nexo Pro' : current.wallet_source_name, dest: deposit ? current.wallet_dest_name : 'Nexo Pro' },
      snapshot: row }
  })
  return { candidates: candidates.map(({ snapshot, ...candidate }) => candidate), total: candidates.length, truncated: candidates.length > 500, snapshots: candidates.map(c => c.snapshot) }
}

export async function applyNexoProFix(client, userId, body) {
  if (body?.approved !== true) throw Object.assign(new Error('Richiesta approvazione esplicita.'), { status: 400 })
  if (!Array.isArray(body.candidates) || !body.candidates.length || body.candidates.length > 500
    || body.candidates.some(c => !Number.isSafeInteger(c.id) || c.id < 1 || !/^[a-f0-9]{64}$/.test(c.version))
    || new Set(body.candidates.map(c => c.id)).size !== body.candidates.length) {
    throw Object.assign(new Error('Candidati non validi.'), { status: 400 })
  }
  const preview = await previewNexoProFix(client, userId)
  const rows = body.candidates.map(c => {
    const index = preview.candidates.findIndex(p => p.id === c.id && p.version === c.version)
    if (index < 0) throw conflict()
    return preview.snapshots[index]
  })
  const predicate = rows.map(() => `(${FIELDS.map(f => `t.${f} IS ?`).join(' AND ')})`).join(' OR ')
  const args = rows.flat()
  // The scalar count makes the compare-and-swap all-or-nothing within ONE SQL
  // statement, including changes between the read above and this write.
  const result = await client.execute({
    sql: `UPDATE transactions AS t SET label='transfer',
      wallet_source_name=CASE WHEN type='crypto_deposit' THEN 'Nexo Pro' ELSE wallet_source_name END,
      wallet_dest_name=CASE WHEN type='crypto_withdrawal' THEN 'Nexo Pro' ELSE wallet_dest_name END,
      type='transfer'
      WHERE ${ELIGIBLE} AND (${predicate})
        AND (SELECT COUNT(*) FROM transactions t WHERE ${ELIGIBLE} AND (${predicate}))=?
      RETURNING id`,
    args: [userId, ...args, userId, ...args, rows.length],
  })
  if (result.rows.length !== rows.length) throw conflict()
  return { ok: true, applied: result.rows.length }
}
