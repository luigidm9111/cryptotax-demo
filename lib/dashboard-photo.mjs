const schemaReady = new WeakMap()
export function ensureDashboardPhotoSchema(client) {
  if (!schemaReady.has(client)) {
    const ready = installDashboardPhotoSchema(client).catch(error => { schemaReady.delete(client); throw error })
    schemaReady.set(client, ready)
  }
  return schemaReady.get(client)
}
async function installDashboardPhotoSchema(client) {
  await client.execute(`CREATE TABLE IF NOT EXISTS dashboard_photo_revision (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL)`)
  await client.execute('INSERT OR IGNORE INTO dashboard_photo_revision VALUES (1,0)')
  await client.execute(`CREATE TABLE IF NOT EXISTS dashboard_photos (
    user_id INTEGER NOT NULL, year INTEGER NOT NULL, date TEXT NOT NULL,
    revision INTEGER NOT NULL, fetched_at TEXT NOT NULL, price_as_of TEXT NOT NULL,
    payload TEXT NOT NULL, PRIMARY KEY(user_id,year,date))`)
  // DB triggers cover Drizzle, raw SQL, imports and the separate balance process.
  // A global revision intentionally invalidates all tenants on shared price/spam edits.
  for (const table of ['transactions','wallets','wallet_balance_snapshots','earn_balance_snapshots','token_price_overrides','spam_assets']) {
    const exists = (await client.execute({ sql: "SELECT name FROM sqlite_master WHERE type='table' AND name=?", args: [table] })).rows.length
    if (!exists) continue
    for (const event of ['INSERT','UPDATE','DELETE']) await client.execute(`CREATE TRIGGER IF NOT EXISTS dashboard_photo_${table}_${event}
      AFTER ${event} ON ${table} BEGIN UPDATE dashboard_photo_revision SET revision=revision+1 WHERE id=1; END`)
  }
}

export async function photoRevision(client) {
  return Number((await client.execute('SELECT revision FROM dashboard_photo_revision WHERE id=1')).rows[0][0])
}

export async function publishDashboardPhoto(client, { userId, year, date, build, now = new Date() }) {
  const revision = await photoRevision(client)
  const payload = await build()
  // Compare-and-publish in ONE statement; no mixed ledger/balance epoch on races.
  const result = await client.execute({
    sql: `INSERT INTO dashboard_photos(user_id,year,date,revision,fetched_at,price_as_of,payload)
      SELECT ?,?,?,?,?,?,? WHERE (SELECT revision FROM dashboard_photo_revision WHERE id=1)=?
      ON CONFLICT(user_id,year,date) DO UPDATE SET revision=excluded.revision,
      fetched_at=excluded.fetched_at,price_as_of=excluded.price_as_of,payload=excluded.payload RETURNING user_id`,
    args: [userId, year, date, revision, now.toISOString(), now.toISOString(), JSON.stringify(payload), revision],
  })
  return result.rows.length > 0
}

export async function readDashboardPhoto(client, { userId, year, date, now = new Date() }) {
  const exists = (await client.execute({sql:"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",args:['dashboard_photos']})).rows.length>0
  if (!exists) return null
  const row = (await client.execute({
    sql: `SELECT p.payload,p.fetched_at,p.price_as_of,p.revision AS snapshot_revision,r.revision AS current_revision FROM dashboard_photos p
      LEFT JOIN dashboard_photo_revision r ON r.id=1
      WHERE p.user_id=? AND p.year=? AND p.date=?`, args: [userId,year,date],
  })).rows[0]
  if (!row) return null
  const ageMs = now.getTime() - Date.parse(String(row[1]))
  const stale = row[4] == null || Number(row[3]) !== Number(row[4]) || !Number.isFinite(ageMs) || ageMs < 0 || ageMs >= 24*3600_000
  // Do not serve obsolete prices as live PnL. Caller can explicitly show stale photo.
  return { ...JSON.parse(String(row[0])), photo: { fetchedAt: String(row[1]), priceAsOf: String(row[2]), stale, updating: stale, ageMs, provenance: 'balance-cycle' } }
}
