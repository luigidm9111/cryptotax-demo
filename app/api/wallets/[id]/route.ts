import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { resolveCurrentHoldings, requiresAuthoritativeCurrentBalance } from '@/lib/wallet-balance-policy.mjs'
import { DEDUPLICATED_WALLET_TRANSACTIONS_CTE } from '@/lib/canonical-wallet-transactions'
import { CURRENT_BALANCE_TRANSACTIONS_CTE } from '@/lib/current-balance-transactions'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { ownedLogicalMembers } from '@/lib/logical-members.mjs'
import { groupWalletCards } from '@/lib/logical-wallets.mjs'
registerDerivedBuilder('wallet-detail', async (req, userId) => {
  const group=await ownedLogicalMembers(client,userId,Number(req.nextUrl.searchParams.get('id')))
  if(!group) return NextResponse.json({error:'Wallet non trovato'},{status:404})
  const cards=[]
  for(const w of group.canonical) {
    const response=await calculate(req,{params:Promise.resolve({id:String(w.id)})},{id:userId})
    if(!response.ok) return response
    cards.push(await response.json())
  }
  const card=groupWalletCards(cards,userId)[0]
  const quantities=new Map<string,number>()
  for(const c of cards) for(const holding of c.holdings) quantities.set(holding.currency,(quantities.get(holding.currency)??0)+holding.qty)
  return NextResponse.json({...card,id:group.id,memberIds:group.ids,members:group.members,
    chain:group.canonical.length>1?'multi':cards[0].chain,holdings:[...quantities].map(([currency,qty])=>({currency,qty}))})
})

initDb()

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUserOr401(_req)
  if (user instanceof NextResponse) return user
  if (!user) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  if (!(await client.execute({sql:'SELECT id FROM wallets WHERE id=? AND user_id=?',args:[Number(id),user.id]})).rows.length) return NextResponse.json({error:'Wallet non trovato'},{status:404})
  return readDerivedResponse('wallet-detail', user.id, new URLSearchParams({ id }))
}
async function calculate(_req: NextRequest, { params }: { params: Promise<{ id: string }> }, user: { id: number }) {
  const { id } = await params
  const wid = parseInt(id)

  const requestedRow = (await client.execute({
    sql: 'SELECT id, name, address, chain, type, last_synced_at, created_at, archived, balance_eur_override FROM wallets WHERE id = ? AND user_id = ?',
    args: [wid, user.id]
  })).rows[0]
  if (!requestedRow) return NextResponse.json({ error: 'not found' }, { status: 404 })
  const members=await ownedLogicalMembers(client,user.id,wid)
  const chainIds=members!.members.filter((w:{chain:string})=>w.chain.toLowerCase()===String(requestedRow[3]).toLowerCase()).map((w:{id:number})=>w.id)
  const activeIds=members!.members.filter((w:{chain:string;archived:number})=>!w.archived&&w.chain.toLowerCase()===String(requestedRow[3]).toLowerCase()).map((w:{id:number})=>w.id)
  const canonicalId=Math.min(...(activeIds.length?activeIds:chainIds))
  const wRow = canonicalId === wid ? requestedRow : (await client.execute({
    sql: 'SELECT id, name, address, chain, type, last_synced_at, created_at, archived, balance_eur_override FROM wallets WHERE id = ? AND user_id = ?',
    args: [canonicalId, user.id],
  })).rows[0]
  const transactionDerived = ['nexo', 'nexo_pro'].includes(String(wRow[3]).toLowerCase())
    && String(wRow[4]).toLowerCase() === 'exchange'
  const identityIdsSql=chainIds.map(()=> 'SELECT ?').join(' UNION ALL ')
  const identityArgs=chainIds
  const consolidatedOverride = (await client.execute({
    sql: `SELECT balance_eur_override FROM wallets
          WHERE id IN (${identityIdsSql}) AND balance_eur_override IS NOT NULL
          ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id DESC LIMIT 1`,
    args: [...identityArgs, canonicalId],
  })).rows[0]?.[0]

  const txCount = Number((await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
          SELECT COUNT(*) FROM deduplicated_wallet_transactions WHERE wallet_id IN (${identityIdsSql})`, args: identityArgs
  })).rows[0][0])

  const lastTxDate = (await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
          SELECT MAX(date) FROM deduplicated_wallet_transactions WHERE wallet_id IN (${identityIdsSql})`, args: identityArgs
  })).rows[0][0]

  const holdingRows = (await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}, ${CURRENT_BALANCE_TRANSACTIONS_CTE}
      SELECT currency, ROUND(SUM(qty), 8) AS net_qty
      FROM (
        SELECT received_currency AS currency, SUM(received_amount) AS qty
        FROM current_balance_transactions WHERE wallet_id IN (${identityIdsSql}) AND received_currency IS NOT NULL AND received_amount > 0
          AND COALESCE(label,'') NOT IN ('loan')
          AND received_currency NOT IN (SELECT symbol FROM spam_assets)
        GROUP BY received_currency
        UNION ALL
        SELECT sent_currency, -SUM(sent_amount)
        FROM current_balance_transactions WHERE wallet_id IN (${identityIdsSql}) AND sent_currency IS NOT NULL AND sent_amount > 0
          AND COALESCE(label,'') NOT IN ('loan_repayment','loan_fee')
          AND sent_currency NOT IN (SELECT symbol FROM spam_assets)
        GROUP BY sent_currency
      ) x GROUP BY currency HAVING net_qty > 0.000001 ORDER BY net_qty DESC`,
    args: [...identityArgs, ...identityArgs]
  })).rows

  const snapshotMarker = (await client.execute({
    sql: `SELECT marker.fetched_at, marker.value_eur,
                 EXISTS(SELECT 1 FROM wallet_balance_snapshots unpriced
                        WHERE unpriced.wallet_id = marker.wallet_id
                          AND unpriced.currency = '__UNPRICED__'
                          AND unpriced.fetched_at = marker.fetched_at
                          AND unpriced.amount > 0)
          FROM wallet_balance_snapshots marker
          WHERE marker.wallet_id = ? AND marker.currency = '__TOTAL__'
            AND datetime(fetched_at) >= datetime('now', '-24 hours')
          ORDER BY datetime(marker.fetched_at) DESC, marker.id DESC LIMIT 1`,
    args: [canonicalId],
  })).rows[0]
  const effectiveOverride = transactionDerived ? null : consolidatedOverride
  const snapshotAvailable = !transactionDerived && effectiveOverride == null
    && Boolean(snapshotMarker && snapshotMarker[1] != null)
  const snapshotHoldings = snapshotAvailable ? (await client.execute({
    sql: `SELECT currency, amount FROM wallet_balance_snapshots
          WHERE wallet_id = ? AND fetched_at = ? AND currency NOT IN ('__TOTAL__', '__UNPRICED__')
            AND ABS(amount) > 0.000001 ORDER BY COALESCE(value_eur, 0) DESC`,
    args: [canonicalId, snapshotMarker[0]],
  })).rows : []
  const hasNexoCheckpoint = !transactionDerived || Boolean((await client.execute({
    sql: `WITH ${DEDUPLICATED_WALLET_TRANSACTIONS_CTE}
          SELECT 1 FROM deduplicated_wallet_transactions
          WHERE wallet_id IN (${identityIdsSql}) AND source = 'manual_reconciliation' LIMIT 1`,
    args: identityArgs,
  })).rows.length)
  const hasImportedTransactions = transactionDerived ? hasNexoCheckpoint : txCount > 0
  const authoritativeRequired = requiresAuthoritativeCurrentBalance({ chain: wRow[3], type: wRow[4] })
  const balanceUnavailable = effectiveOverride == null && !snapshotAvailable
    && (authoritativeRequired || !hasImportedTransactions)
  const balanceSource = effectiveOverride != null ? 'override'
    : snapshotAvailable ? 'live'
    : authoritativeRequired ? 'unavailable'
    : hasImportedTransactions ? 'import' : 'unavailable'
  const balanceIssue = authoritativeRequired && !snapshotAvailable ? 'live_balance_unavailable' : null
  const currentHoldings = effectiveOverride != null ? [] : snapshotAvailable ? snapshotHoldings : authoritativeRequired ? [] : resolveCurrentHoldings({
    chain: wRow[3],
    type: wRow[4],
    holdings: holdingRows,
  }) as typeof holdingRows

  return NextResponse.json({
    id: Number(wRow[0]),
    name: String(wRow[1]),
    address: wRow[2] ? String(wRow[2]) : null,
    chain: String(wRow[3]),
    type: String(wRow[4]),
    lastSyncedAt: wRow[5] ? String(wRow[5]) : null,
    createdAt: String(wRow[6]),
    archived: Boolean(wRow[7]),
    balanceUnavailable,
    balanceSource,
    balanceIssue,
    valuationIncomplete: !transactionDerived && effectiveOverride == null && Boolean(snapshotMarker?.[2]),
    txCount,
    lastTxDate: lastTxDate ? String(lastTxDate) : null,
    holdings: currentHoldings.map(r => ({ currency: String(r[0]), qty: Number(r[1]) }))
  })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireUserOr401(_req)
  if (guard instanceof NextResponse) return guard
  if (!guard) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  const wid = parseInt(id)
  if (!Number.isInteger(wid) || wid <= 0) {
    return NextResponse.json({ error: 'id non valido' }, { status: 400 })
  }

  // Verifica esistenza e proprietà del wallet prima di cancellare.
  const walletRow = (await client.execute({
    sql: 'SELECT id, name FROM wallets WHERE id = ? AND user_id = ?',
    args: [wid, guard.id],
  })).rows[0]
  if (!walletRow) return NextResponse.json({ error: 'wallet non trovato' }, { status: 404 })

  // Non cancellare wallet con transazioni associate: orfanizzerebbero dati fiscali.
  const txCount = Number((await client.execute({
    sql: 'SELECT COUNT(*) AS n FROM transactions WHERE wallet_id = ?',
    args: [wid],
  })).rows[0]?.[0] ?? 0)
  if (txCount > 0) {
    return NextResponse.json(
      { error: `Wallet con ${txCount} transazioni: archivialo invece di cancellarlo (i dati fiscali rimarrebbero orfani)` },
      { status: 409 },
    )
  }

  // Pulisce snapshot di saldo ed eventuali audit legati al wallet, poi elimina il wallet.
  await client.execute({ sql: 'DELETE FROM wallet_balance_snapshots WHERE wallet_id = ?', args: [wid] })
  await client.execute({ sql: 'DELETE FROM etherfi_classification_audit WHERE wallet_id = ?', args: [wid] })
  await client.execute({ sql: 'DELETE FROM wallets WHERE id = ? AND user_id = ?', args: [wid, guard.id] })
  return NextResponse.json({ ok: true })
}
