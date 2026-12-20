const VALID_ACTIONS = new Set([
  'mark_transfer',
  'mark_exchange',
  'dismiss',
  'restore_dismissed',
  'restore_legacy_dismissed',
  'auto_apply',
  'run_auto_match',
])

const BULK_ACTIONS = new Set(['auto_apply', 'run_auto_match', 'restore_legacy_dismissed'])

export function validateTransferMatchRequest(body) {
  if (!body || typeof body !== 'object' || typeof body.action !== 'string' || !VALID_ACTIONS.has(body.action)) {
    return { ok: false, error: 'Azione non valida' }
  }

  if (BULK_ACTIONS.has(body.action)) {
    return { ok: true, action: body.action }
  }

  if (!Number.isSafeInteger(body.sendId) || !Number.isSafeInteger(body.recvId)
      || body.sendId <= 0 || body.recvId <= 0 || body.sendId === body.recvId) {
    return { ok: false, error: 'ID transazioni non validi' }
  }

  return { ok: true, action: body.action, sendId: body.sendId, recvId: body.recvId }
}
