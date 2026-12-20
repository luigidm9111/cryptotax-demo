// Notifiche visibili a un utente: le sue (user_id) e, solo per l'admin, quelle
// di sistema senza utente (sync giornaliera dei tempi single-tenant).
// Args posizionali: [userId, isAdmin(0|1)].
// Stesso raggruppamento di VISIBLE_NOTIFICATIONS_CTE: delle sync giornaliere
// conta solo l'ultima.
export const NOTIFICATION_SCOPE_SQL = '(user_id = ? OR (user_id IS NULL AND ? = 1))'

export function scopedNotificationsCte() {
  return `WITH ranked_notifications AS (
  SELECT id, type, message, read, created_at,
         ROW_NUMBER() OVER (
           PARTITION BY CASE
             WHEN type IN ('daily_sync', 'daily_sync_error') THEN 'daily-sync-latest'
             ELSE 'id:' || id
           END
           ORDER BY created_at DESC, id DESC
         ) AS rank_in_group
  FROM notifications
  WHERE ${NOTIFICATION_SCOPE_SQL}
)`
}
