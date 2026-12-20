import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import { findTransferMatches, autoApplyMatches } from '@/lib/transfer-matcher'
import { manualActionAllowed, matchAction, shouldAutoApply } from '@/lib/transfer-match-policy.mjs'
import { validateTransferMatchRequest } from '@/lib/transfer-match-request.mjs'
import { applyExchangePair, applyTransferPair, dismissTransferPair, restoreDismissedPair, restoreUnresolvedLegacyDismissed } from '@/lib/transfer-match-write.mjs'
import { requireUserOr401 } from '@/lib/api-auth'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('transfer-match', (req, userId) => calculate(req, { id: userId }))

// Find unmatched sends and deposits within TIME_WINDOW seconds with AMOUNT_TOL tolerance
const TIME_WINDOW = 24 * 3600 // 24h in seconds
const AMOUNT_TOL = 0.02 // 2% tolerance

export async function GET(req: NextRequest) {
  await initDb()
  const guard = await requireUserOr401(req)
  if (!guard || guard instanceof NextResponse) return guard ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('transfer-match', guard.id, req.nextUrl.searchParams)
}
async function calculate(req: NextRequest, guard: { id: number }) {
  const showDismissed = req.nextUrl.searchParams.get('dismissed') === '1'

  if (!showDismissed) {
    const matches = await findTransferMatches(undefined, 730, guard.id)
    return NextResponse.json({
      matches: matches.map(({ userId: _userId, ...match }) => ({
        ...match,
        suggestedType: matchAction(match),
        autoConfirm: shouldAutoApply(match),
      })),
      count: matches.length,
    })
  }

  const dismissed = await client.execute({
    sql: `SELECT d.send_id, d.recv_id, d.currency, d.recv_currency,
                 d.delta_secs, d.diff_pct, d.confidence, d.cross_currency, d.delayed_settlement,
                 s.date, s.sent_amount, s.wallet_id, sw.name, s.type, s.sent_value_eur,
                 r.date, r.received_amount, r.wallet_id, rw.name, r.type, r.received_value_eur
          FROM dismissed_transfer_matches d
          JOIN transactions s ON s.id = d.send_id AND s.user_id = d.user_id
          JOIN transactions r ON r.id = d.recv_id AND r.user_id = d.user_id
          LEFT JOIN wallets sw ON sw.id = s.wallet_id AND sw.user_id = d.user_id
          LEFT JOIN wallets rw ON rw.id = r.wallet_id AND rw.user_id = d.user_id
          WHERE d.user_id = ? AND s.label = 'dismissed' AND r.label = 'dismissed'
          ORDER BY d.created_at DESC`,
    args: [guard.id],
  })
  const unresolvedLegacy = await client.execute({
    sql: `SELECT COUNT(*) FROM transactions t
          WHERE t.user_id=? AND t.label='dismissed'
            AND NOT EXISTS (
              SELECT 1 FROM dismissed_transfer_matches d
              WHERE d.user_id=t.user_id AND (d.send_id=t.id OR d.recv_id=t.id)
            )`,
    args: [guard.id],
  })
  const matches = dismissed.rows.map(row => {
    const crossCurrency = Number(row[7]) === 1
    return {
      sendId: Number(row[0]), recvId: Number(row[1]),
      currency: String(row[2]), recvCurrency: String(row[3]),
      deltaSecs: Number(row[4]), diffPct: Number(row[5]), confidence: String(row[6]),
      crossCurrency, delayedSettlement: Number(row[8]) === 1,
      sendDate: String(row[9]), sendAmount: Number(row[10]), sendWalletId: row[11] == null ? null : Number(row[11]),
      sendWallet: String(row[12] ?? '?'), sendType: String(row[13]), sendEur: row[14] == null ? null : Number(row[14]),
      recvDate: String(row[15]), recvAmount: Number(row[16]), recvWalletId: row[17] == null ? null : Number(row[17]),
      recvWallet: String(row[18] ?? '?'), recvType: String(row[19]), recvEur: row[20] == null ? null : Number(row[20]),
      suggestedType: crossCurrency ? 'exchange' : 'transfer', autoConfirm: false,
    }
  })
  return NextResponse.json({
    matches,
    count: matches.length,
    unresolvedLegacyCount: Number(unresolvedLegacy.rows[0]?.[0] ?? 0),
  })
}

// POST: apply a match — merge two tx into transfer or mark both as transfer
export async function POST(req: NextRequest) {
  await initDb()
  const guard = await requireUserOr401(req)
  if (!guard || guard instanceof NextResponse) return guard ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  let payload: unknown
  try {
    payload = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON non valido' }, { status: 400 })
  }
  const validated = validateTransferMatchRequest(payload)
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 })
  const { action } = validated

  // Full bulk run: same policy used automatically after every sync.
  if (action === 'run_auto_match') {
    const matches = await findTransferMatches(undefined, 730, guard.id)
    const applied = await autoApplyMatches(matches)
    return NextResponse.json({ ok: true, action: 'run_auto_match', candidates: matches.length, applied })
  }

  // Bulk auto-apply: recompute trusted candidates server-side; never trust client pair IDs.
  if (action === 'auto_apply') {
    const matches = await findTransferMatches(undefined, 730, guard.id)
    const applied = await autoApplyMatches(matches)
    return NextResponse.json({ ok: true, action: 'auto_applied', candidates: matches.length, count: applied })
  }

  if (action === 'restore_legacy_dismissed') {
    const restored = await restoreUnresolvedLegacyDismissed(client, guard.id)
    return NextResponse.json({ ok: true, action, restored })
  }

  const sendId = validated.sendId as number
  const recvId = validated.recvId as number
  let candidateForAction: Awaited<ReturnType<typeof findTransferMatches>>[number] | undefined

  if (action === 'mark_exchange' || action === 'mark_transfer' || action === 'dismiss') {
    candidateForAction = (await findTransferMatches(undefined, 730, guard.id))
      .find(match => match.sendId === sendId && match.recvId === recvId)
    const candidate = candidateForAction
    if (!candidate) {
      return NextResponse.json({ error: 'Coppia non verificata dal matcher' }, { status: 400 })
    }
    if (action !== 'dismiss' && !manualActionAllowed(action, candidate)) {
      const error = matchAction(candidate) === 'transfer'
        ? 'Questa coppia deve essere classificata come transfer'
        : 'Questa coppia deve essere classificata come exchange'
      return NextResponse.json({ error }, { status: 400 })
    }
  }

  try {
    if (action === 'dismiss') {
      await dismissTransferPair(client, { ...candidateForAction!, userId: guard.id })
      return NextResponse.json({ ok: true, action: 'dismissed' })
    }

    if (action === 'restore_dismissed') {
      await restoreDismissedPair(client, { userId: guard.id, sendId, recvId })
      return NextResponse.json({ ok: true, action: 'restored' })
    }

    const match = { ...candidateForAction!, userId: guard.id }
    if (action === 'mark_transfer') await applyTransferPair(client, match)
    else await applyExchangePair(client, match)

    return NextResponse.json({ ok: true, action, sendId, recvId })
  } catch {
    return NextResponse.json({ error: 'Coppia aggiornata da un’altra operazione: ricarica e riprova' }, { status: 409 })
  }
}
