const PHASES = new Set(['sync', 'balance', 'calcolo'])
const STATUSES = new Set(['started', 'succeeded', 'partial', 'failed'])
const SOURCES = new Set(['daily', 'manual', 'system'])
const SCOPES = new Set(['wallet', 'cycle', 'generation'])

export function sanitizeSyncError(value) {
  if (value == null) return ''
  return String(value instanceof Error ? value.message : value)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/\b(bearer|basic)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/\b(api[_-]?key|x-api-key|token|secret|password|authorization|proxy-authorization|cookie|set-cookie|credential)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[REDACTED]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]')
    .replace(/0x[0-9a-f]{40,64}\b/gi, '[ADDRESS]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 400)
}

function safeText(value, max = 120) {
  return sanitizeSyncError(value).slice(0, max)
}

export async function recordSyncEvent(client, input) {
  const userId = Number(input?.userId)
  if (!Number.isSafeInteger(userId) || userId <= 0 || !PHASES.has(input?.phase) || !STATUSES.has(input?.status)) return false
  const event = {
    phase: input.phase,
    status: input.status,
    source: SOURCES.has(input.source) ? input.source : 'system',
    scope: SCOPES.has(input.scope) ? input.scope : 'cycle',
  }
  if (input.startedAt) event.startedAt = safeText(input.startedAt, 40)
  if (typeof input.runId === 'string' && /^[\da-f-]{36}$/i.test(input.runId)) event.runId = input.runId
  if (Number.isFinite(Number(input.durationMs)) && input.durationMs != null) event.durationMs = Math.max(0, Math.round(Number(input.durationMs)))
  if (Number.isSafeInteger(Number(input.walletId)) && Number(input.walletId) > 0) event.walletId = Number(input.walletId)
  if (input.walletName) event.walletName = safeText(input.walletName)
  if (input.chain) event.chain = safeText(input.chain, 80)
  if (input.view) event.view = safeText(input.view, 80)
  if (input.error) event.error = sanitizeSyncError(input.error)
  // Le rigenerazioni riuscite delle view sono churn interno (centinaia al giorno):
  // riempiono le notifiche e il cap di 1000 pota gli eventi di sync reali (exchange inclusi).
  // Si registrano solo esiti anomali (failed/partial) e le altre fasi.
  if (input.phase === 'calcolo' && event.scope === 'generation' && input.status === 'succeeded') return false
  if (input.summary && typeof input.summary === 'object') {
    const summary = Object.fromEntries(['inserted', 'skipped', 'transfersLinked'].filter(key => Number.isFinite(Number(input.summary[key])))
      .map(key => [key, Math.max(0, Math.round(Number(input.summary[key])))]))
    if (Object.keys(summary).length) event.summary = summary
  }

  try {
    await client.execute({
      sql: "INSERT INTO notifications(type,message,read,created_at,user_id) VALUES('sync_event',?,0,?,?)",
      args: [JSON.stringify(event), new Date().toISOString(), userId],
    })
    await client.execute({
      sql: "DELETE FROM notifications WHERE user_id=? AND type='sync_event' AND id NOT IN (SELECT id FROM notifications WHERE user_id=? AND type='sync_event' ORDER BY id DESC LIMIT 1000)",
      args: [userId, userId],
    })
    return true
  } catch (error) {
    console.error('[sync-events] event persistence failed:', sanitizeSyncError(error))
    return false
  }
}
