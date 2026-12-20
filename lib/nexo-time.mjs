export const NEXO_UTC_DATE_MIGRATION_SQL = `
  UPDATE transactions
  SET date = date || '.000Z'
  WHERE source = 'csv_nexo'
    AND date GLOB '????-??-??T??:??:??'
`

export async function canonicalizeLegacyNexoUtcDates(db) {
  const result = await db.execute(NEXO_UTC_DATE_MIGRATION_SQL)
  return Number(result.rowsAffected ?? 0)
}
