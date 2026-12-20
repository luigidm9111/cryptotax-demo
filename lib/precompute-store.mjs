// Native SQLite coordination. Ledger writes only bump one tenant epoch; never
// enqueue one job per transaction. Complete generations remain readable on edits.
const ready = new WeakMap()
export function ensurePrecomputeSchema(client) {
  if (!ready.has(client)) ready.set(client, install(client).catch(e => { ready.delete(client); throw e }))
  return ready.get(client)
}
const seconds = () => Math.floor(Date.now() / 1000)
async function install(c) {
  await c.executeMultiple(`
    CREATE TABLE IF NOT EXISTS precompute_epochs(user_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, dirty_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS precompute_jobs(user_id INTEGER PRIMARY KEY, lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS precompute_requests(user_id INTEGER NOT NULL, cache_key TEXT NOT NULL, family TEXT NOT NULL, view TEXT NOT NULL, options TEXT NOT NULL, PRIMARY KEY(user_id,cache_key));
    CREATE TABLE IF NOT EXISTS precompute_generations(user_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, token TEXT NOT NULL, fetched_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS precompute_outputs(user_id INTEGER NOT NULL, cache_key TEXT NOT NULL, family TEXT NOT NULL, revision INTEGER NOT NULL, fetched_at TEXT NOT NULL, status INTEGER NOT NULL, headers TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(user_id,cache_key));
    CREATE INDEX IF NOT EXISTS precompute_outputs_family ON precompute_outputs(user_id,family,fetched_at DESC);
    CREATE TABLE IF NOT EXISTS precompute_tx_columns(user_id INTEGER NOT NULL,tx_id INTEGER NOT NULL,running_total REAL,running_year REAL,anomaly INTEGER NOT NULL,PRIMARY KEY(user_id,tx_id));
    CREATE TABLE IF NOT EXISTS precompute_sync_tasks(task_id TEXT PRIMARY KEY,user_id INTEGER,status TEXT NOT NULL DEFAULT 'queued',total INTEGER NOT NULL DEFAULT 0,completed INTEGER NOT NULL DEFAULT 0,results TEXT NOT NULL DEFAULT '{}',started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,completed_at TEXT,lease_token TEXT,retry_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS precompute_sync_barriers(name TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS precompute_daily(day TEXT PRIMARY KEY, status TEXT NOT NULL, token TEXT, completed_at TEXT);
    CREATE TABLE IF NOT EXISTS precompute_failure_holds(user_id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS precompute_staged_outputs(user_id INTEGER,token TEXT,cache_key TEXT,family TEXT,status INTEGER,headers TEXT,body TEXT,PRIMARY KEY(user_id,token,cache_key));
    CREATE TABLE IF NOT EXISTS precompute_staged_tx(user_id INTEGER,token TEXT,tx_id INTEGER,running_total REAL,running_year REAL,anomaly INTEGER,PRIMARY KEY(user_id,token,tx_id));
    CREATE TABLE IF NOT EXISTS precompute_backup_tasks(task_id TEXT PRIMARY KEY,user_id INTEGER,status TEXT,token TEXT,lease_until INTEGER DEFAULT 0,expires_at INTEGER NOT NULL);
  `)
  // Additive migration for the first locally reviewed queue schema.
  const migrations={precompute_requests:{touched_at:'INTEGER NOT NULL DEFAULT 0',retry_at:'INTEGER NOT NULL DEFAULT 0',failures:'INTEGER NOT NULL DEFAULT 0',error_code:'TEXT'},precompute_daily:{retry_at:'INTEGER NOT NULL DEFAULT 0',attempts:'INTEGER NOT NULL DEFAULT 0',failed_wallets:"TEXT NOT NULL DEFAULT '[]'",failed_user_ids:"TEXT NOT NULL DEFAULT '[]'"},precompute_sync_tasks:{attempts:'INTEGER NOT NULL DEFAULT 0',wallet_ids:'TEXT'}}
  for(const [table,fields] of Object.entries(migrations)) {
    const existing=new Set((await c.execute(`PRAGMA table_info(${table})`)).rows.map(r=>String(r[1])))
    for(const [field,definition] of Object.entries(fields)) if(!existing.has(field)) {
      try { await c.execute(`ALTER TABLE ${table} ADD COLUMN ${field} ${definition}`) }
      catch(error) { if(!/duplicate column name/.test(String(error))) throw error }
    }
  }
  const tables = new Set((await c.execute("SELECT name FROM sqlite_master WHERE type='table'")).rows.map(r => String(r[0])))
  await c.execute('CREATE INDEX IF NOT EXISTS precompute_requests_retry ON precompute_requests(user_id,retry_at)')
  // Dedicated monotonic counter for the deduplicated-ledger materialization
  // (mat.ddw_* in the SQLite shim). It bumps ONLY on writes that can change the
  // dedup CTE (transactions, wallet identity columns), so telemetry writes
  // (sessions, last_synced_at, trading, snapshots, price_cache) no longer force
  // a full 2.4s rebuild of that materialization in long-lived processes.
  await c.execute('CREATE TABLE IF NOT EXISTS ledger_dedup_version(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL DEFAULT 0)')
  await c.execute('INSERT OR IGNORE INTO ledger_dedup_version(id, version) VALUES(1, 0)')
  if (tables.has('users')) await c.execute('INSERT OR IGNORE INTO precompute_epochs(user_id,dirty_at) SELECT id,1 FROM users')
  // Includes declarative fiscal inputs and matching metadata, not only Dashboard.
  for (const table of ['transactions','wallets','wallet_balance_snapshots','earn_balance_snapshots','tax_snapshots','dismissed_transfer_matches','token_price_overrides','spam_assets','price_cache']) {
    if (!tables.has(table)) continue
    const columns = new Set((await c.execute(`PRAGMA table_info(${table})`)).rows.map(r => String(r[1])))
    for (const event of ['INSERT','UPDATE','DELETE']) {
      const refs = event === 'UPDATE' ? ['OLD','NEW'] : [event === 'DELETE' ? 'OLD' : 'NEW']
      const parts = refs.map(ref => {
        const owner = table === 'wallets' || columns.has('user_id')
          ? (table === 'transactions' ? `COALESCE(${ref}.user_id,(SELECT user_id FROM wallets WHERE id=${ref}.wallet_id))` : `${ref}.user_id`)
          : columns.has('wallet_id') ? `(SELECT user_id FROM wallets WHERE id=${ref}.wallet_id)` : null
        return owner
          ? `INSERT INTO precompute_epochs(user_id,revision,dirty_at) SELECT ${owner},1,unixepoch() WHERE ${owner} IS NOT NULL ON CONFLICT(user_id) DO UPDATE SET revision=revision+1,dirty_at=unixepoch();`
          : 'UPDATE precompute_epochs SET revision=revision+1,dirty_at=unixepoch();'
      }).join('\n')
      await c.execute(`CREATE TRIGGER IF NOT EXISTS precompute_${table}_${event} AFTER ${event} ON ${table} BEGIN ${parts} END`)
    }
  }
  // The deduplicated_wallet_transactions CTE reads only `transactions` and the
  // wallet identity columns (id,user_id,type,chain,address,archived); wallet
  // telemetry columns such as last_synced_at must NOT bump this counter.
  if (tables.has('transactions')) for (const event of ['INSERT','UPDATE','DELETE']) {
    await c.execute(`CREATE TRIGGER IF NOT EXISTS ledger_dedup_transactions_${event} AFTER ${event} ON transactions BEGIN UPDATE ledger_dedup_version SET version=version+1 WHERE id=1; END`)
  }
  if (tables.has('wallets')) {
    const wCols = new Set((await c.execute('PRAGMA table_info(wallets)')).rows.map(r => String(r[1])))
    const dedupCols = ['id','user_id','type','chain','address','archived'].filter(col => wCols.has(col))
    for (const event of ['INSERT','DELETE']) {
      await c.execute(`CREATE TRIGGER IF NOT EXISTS ledger_dedup_wallets_${event} AFTER ${event} ON wallets BEGIN UPDATE ledger_dedup_version SET version=version+1 WHERE id=1; END`)
    }
    if (dedupCols.length) await c.execute(`CREATE TRIGGER IF NOT EXISTS ledger_dedup_wallets_UPDATE AFTER UPDATE OF ${dedupCols.join(', ')} ON wallets BEGIN UPDATE ledger_dedup_version SET version=version+1 WHERE id=1; END`)
  }
  if (tables.has('users')) await c.execute(`CREATE TRIGGER IF NOT EXISTS precompute_user_insert AFTER INSERT ON users BEGIN
    INSERT OR IGNORE INTO precompute_epochs(user_id,dirty_at) VALUES(NEW.id,1); END`)
}

export async function requestVariant(c, userId, identity,{bootstrap=false}={}) {
  await ensurePrecomputeSchema(c)
  const existing=(await c.execute({sql:'SELECT touched_at,view,options,family FROM precompute_requests WHERE user_id=? AND cache_key=?',args:[userId,identity.key]})).rows[0]
  if (existing) {
    if(existing[1]!==identity.view||existing[2]!==JSON.stringify(identity.options)||existing[3]!==identity.family) {
      await c.execute({sql:'UPDATE precompute_requests SET view=?,options=?,family=?,retry_at=0,error_code=NULL,failures=0,touched_at=unixepoch() WHERE user_id=? AND cache_key=?',args:[identity.view,JSON.stringify(identity.options),identity.family,userId,identity.key]})
      await c.execute({sql:'UPDATE precompute_epochs SET dirty_at=1 WHERE user_id=?',args:[userId]})
    }
    if(Number(existing[0])<seconds()-3600) await c.execute({sql:'UPDATE precompute_requests SET touched_at=unixepoch() WHERE user_id=? AND cache_key=?',args:[userId,identity.key]})
    return
  }
  if(identity.rolling) await c.execute({sql:'DELETE FROM precompute_requests WHERE user_id=? AND family=? AND cache_key!=?',args:[userId,identity.family,identity.key]})
  const limit=bootstrap?512:480 // reserve bootstrap/core slots from user variants
  const result = await c.execute({ sql: `INSERT OR IGNORE INTO precompute_requests(user_id,cache_key,family,view,options,touched_at)
    SELECT ?,?,?,?,?,unixepoch() WHERE (SELECT COUNT(*) FROM precompute_requests WHERE user_id=?)<?`,
    args: [userId, identity.key, identity.family, identity.view, JSON.stringify(identity.options),userId,limit] })
  if(!result.rowsAffected&&!(await c.execute({sql:'SELECT 1 FROM precompute_requests WHERE user_id=? AND cache_key=?',args:[userId,identity.key]})).rows.length) throw new Error('Variant quota')
  if (result.rowsAffected) await c.execute({ sql: 'INSERT INTO precompute_epochs(user_id,dirty_at) VALUES(?,1) ON CONFLICT(user_id) DO UPDATE SET dirty_at=CASE WHEN dirty_at=0 THEN 1 ELSE dirty_at END', args: [userId] })
}
async function dashboardSyncState(c,userId) {
  const daily=(await c.execute('SELECT day,status,failed_wallets,failed_user_ids FROM precompute_daily ORDER BY day DESC LIMIT 1')).rows[0]
  const task=(await c.execute({sql:'SELECT status FROM precompute_sync_tasks WHERE user_id=? OR user_id IS NULL ORDER BY started_at DESC LIMIT 1',args:[userId]})).rows[0]
  const held=(await c.execute({sql:'SELECT 1 FROM precompute_failure_holds WHERE user_id=?',args:[userId]})).rows.length>0
  const dailyStatus=String(daily?.[1]??''),taskStatus=String(task?.[0]??'')
  let failedForUser=false
  if(dailyStatus==='partial') {
    let userIds
    try { userIds=JSON.parse(String(daily?.[3]??'[]')) } catch { userIds=null }
    if(Array.isArray(userIds)&&userIds.length) failedForUser=userIds.includes(Number(userId))
    else {
      try { failedForUser=JSON.parse(String(daily?.[2]??'[]')).length>0 }
      catch { failedForUser=true }
    }
  }
  return {
    daily:daily?{day:String(daily[0]),status:dailyStatus}:null,
    manual:task?taskStatus:null,
    partial:held||dailyStatus==='failed'||failedForUser||taskStatus==='failed',
  }
}
export async function readOutput(c, userId, identity, now = new Date()) {
  const row = (await c.execute({ sql: `SELECT o.status,o.headers,o.body,o.fetched_at,o.revision AS snapshot_revision,e.revision AS current_revision,e.dirty_at,o.cache_key
    FROM precompute_outputs o JOIN precompute_epochs e ON e.user_id=o.user_id
    WHERE o.user_id=? AND o.cache_key=?`,
    args: [userId,identity.key] })).rows[0]
  if (!row) return null
  const ageMs = now.getTime() - Date.parse(String(row[3]))
  const stale = Number(row[4]) !== Number(row[5]) || ageMs >= 86400_000 || String(row[7]) !== identity.key
  const sync=await dashboardSyncState(c,userId)
  const failed=(await c.execute({sql:'SELECT retry_at,failures,error_code FROM precompute_requests WHERE user_id=? AND cache_key=?',args:[userId,identity.key]})).rows[0]
  const variant={retryAt:Number(failed?.[0]??0),failures:Number(failed?.[1]??0),errorCode:failed?.[2]??null}
  const pending=Number(row[6])!==0||sync.daily?.status==='running'||sync.manual==='running'||sync.partial
  return { status: Number(row[0]), headers: JSON.parse(String(row[1])), body: String(row[2]),
    pending,
    photo: { fetchedAt: String(row[3]), priceAsOf: null, priceAsOfNote: 'Timestamp unico del provider non disponibile; valori della fotografia salvata', stale, updating: pending || stale,
      ageMs, sync,variant, requestedOptions: identity.options, snapshotKey: String(row[7]), provenance: 'precomputed-generation' } }
}
export const JOB_LEASE_SECONDS = 120
export async function claimJob(c, userId, token, { now = seconds(), debounce = 10, leaseSeconds = JOB_LEASE_SECONDS } = {}) {
  // Atomic claim and full-sync barrier test. A stopped worker is reclaimable within two minutes.
  const r = await c.execute({ sql: `INSERT INTO precompute_jobs(user_id,lease_token,lease_until)
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM precompute_epochs WHERE user_id=? AND dirty_at>0 AND dirty_at<=?)
    AND EXISTS(SELECT 1 FROM precompute_requests WHERE user_id=?)
    AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM precompute_failure_holds h JOIN precompute_epochs e ON e.user_id=h.user_id WHERE h.user_id=? AND e.revision<=h.revision AND h.expires_at>?)
    ON CONFLICT(user_id) DO UPDATE SET lease_token=excluded.lease_token,lease_until=excluded.lease_until
    WHERE precompute_jobs.lease_until<=? AND precompute_jobs.retry_at<=? RETURNING user_id`,
    args: [userId,token,now+leaseSeconds,userId,now-debounce,userId,now,userId,now,now,now] })
  return r.rows.length === 1
}
export async function renewJobLease(c, userId, token) {
  const r = await c.execute({
    // Synchronous calculator SQL can prevent timer heartbeats. Renew only the
    // still-owned token; a replacement owner's token must never be overwritten.
    sql: 'UPDATE precompute_jobs SET lease_until=unixepoch()+? WHERE user_id=? AND lease_token=?',
    args: [JOB_LEASE_SECONDS,userId,token],
  })
  return Number(r.rowsAffected ?? 0) === 1
}
export async function stageOutput(c,userId,token,output) {
  let body=output.body
  if(output.view==='tx-columns') {
    const json=Buffer.from(body,'base64').toString()
    await c.execute({sql:`INSERT OR REPLACE INTO precompute_staged_tx SELECT ?,?,json_extract(value,'$.id'),json_extract(value,'$.total'),json_extract(value,'$.year'),json_extract(value,'$.anomaly') FROM json_each(?,'$.columns')`,args:[userId,token,json]})
    body=Buffer.from('{"materialized":true}').toString('base64')
  }
  await c.execute({sql:'INSERT OR REPLACE INTO precompute_staged_outputs VALUES(?,?,?,?,?,?,?)',args:[userId,token,output.key,output.family,output.status,JSON.stringify(output.headers),body]})
}
export async function publishGeneration(c, userId, token, revision, outputs, now = new Date()) {
  // Compatibility for direct regression callers; production stages one output at
  // a time so all requested PDF/JSON/ledger results do not accumulate in V8 RAM.
  for(const output of outputs) await stageOutput(c,userId,token,output)
  const fetchedAt = now.toISOString()
  const guard = `EXISTS(SELECT 1 FROM precompute_epochs e JOIN precompute_jobs j ON j.user_id=e.user_id
    WHERE e.user_id=? AND e.revision=? AND j.lease_token=? AND j.lease_until>unixepoch())
    AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE expires_at>unixepoch())`

  const statements = [{ sql: `INSERT INTO precompute_generations(user_id,revision,token,fetched_at) SELECT ?,?,?,? WHERE ${guard}
    ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,token=excluded.token,fetched_at=excluded.fetched_at`,
    args: [userId,revision,token,fetchedAt,userId,revision,token] }]
  statements.push({sql:`INSERT INTO precompute_outputs(user_id,cache_key,family,revision,fetched_at,status,headers,body)
    SELECT user_id,cache_key,family,?,?,status,headers,body FROM precompute_staged_outputs WHERE user_id=? AND token=?
    AND EXISTS(SELECT 1 FROM precompute_generations WHERE user_id=? AND token=?)
    ON CONFLICT(user_id,cache_key) DO UPDATE SET revision=excluded.revision,fetched_at=excluded.fetched_at,status=excluded.status,headers=excluded.headers,body=excluded.body`,args:[revision,fetchedAt,userId,token,userId,token]})
  const txKey=JSON.stringify(['tx-columns',{}])
  statements.push({sql:`DELETE FROM precompute_tx_columns WHERE user_id=? AND EXISTS(SELECT 1 FROM precompute_generations WHERE user_id=? AND token=?)
    AND EXISTS(SELECT 1 FROM precompute_staged_outputs WHERE user_id=? AND token=? AND cache_key=?)`,args:[userId,userId,token,userId,token,txKey]})
  statements.push({sql:`INSERT OR REPLACE INTO precompute_tx_columns SELECT user_id,tx_id,running_total,running_year,anomaly FROM precompute_staged_tx WHERE user_id=? AND token=?
    AND EXISTS(SELECT 1 FROM precompute_generations WHERE user_id=? AND token=?)`,args:[userId,token,userId,token]})
  statements.push({ sql: `UPDATE precompute_epochs SET dirty_at=0 WHERE user_id=? AND revision=? AND EXISTS(SELECT 1 FROM precompute_generations WHERE user_id=? AND token=?)
    AND NOT EXISTS(SELECT 1 FROM precompute_requests r WHERE r.user_id=? AND r.retry_at<=unixepoch() AND NOT EXISTS(SELECT 1 FROM precompute_outputs o WHERE o.user_id=r.user_id AND o.cache_key=r.cache_key AND o.revision=?))`, args: [userId,revision,userId,token,userId,revision] })
  statements.push({ sql: 'UPDATE precompute_jobs SET lease_token=NULL,lease_until=0,failures=0 WHERE user_id=? AND lease_token=?', args: [userId,token] })
  statements.push({sql:'DELETE FROM precompute_staged_outputs WHERE user_id=? AND token=?',args:[userId,token]},{sql:'DELETE FROM precompute_staged_tx WHERE user_id=? AND token=?',args:[userId,token]})
  const results = await c.batch(statements, 'write')
  return Number(results[0].rowsAffected ?? 0) === 1
}
export async function failJob(c, userId, token) {
  await c.batch([{sql:'DELETE FROM precompute_staged_outputs WHERE user_id=? AND token=?',args:[userId,token]},{sql:'DELETE FROM precompute_staged_tx WHERE user_id=? AND token=?',args:[userId,token]}],'write')
  await c.execute({ sql: 'UPDATE precompute_jobs SET lease_token=NULL,lease_until=0,retry_at=unixepoch()+30,failures=failures+1 WHERE user_id=? AND lease_token=?', args: [userId,token] })
}
/**
 * @param {any} c
 * @param {string} name
 * @param {string} token
 * @param {string|null} [parentToken]
 */
export const SYNC_BARRIER_LEASE_SECONDS = 300
export async function acquireSyncBarrier(c, name, token, /** @type {string|null} */ parentToken = null) {
  await ensurePrecomputeSchema(c)
  if(name==='full-sync'&&parentToken!=null) return false
  const r = await c.execute({ sql: `INSERT INTO precompute_sync_barriers(name,token,expires_at)
    SELECT ?,?,unixepoch()+? WHERE
      (? IS NULL AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE expires_at>unixepoch()))
      OR (? IS NOT NULL AND EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE name='full-sync' AND token=? AND expires_at>unixepoch())
        AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE name!='full-sync' AND expires_at>unixepoch()))
    ON CONFLICT(name) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE precompute_sync_barriers.expires_at<=unixepoch() RETURNING name`,
    args: [name,token,SYNC_BARRIER_LEASE_SECONDS,parentToken,parentToken,parentToken] })
  return r.rows.length === 1
}
/**
 * @param {any} c
 * @param {string} name
 * @param {string} token
 * @param {string|null} [parentToken]
 */
export async function renewSyncBarrier(c, name, token, /** @type {string|null} */ parentToken = null) {
  const r=await c.execute({sql:`UPDATE precompute_sync_barriers SET expires_at=unixepoch()+?
    WHERE name=? AND token=? AND expires_at>unixepoch()
      AND (? IS NULL OR EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE name='full-sync' AND token=? AND expires_at>unixepoch()) )
    RETURNING name`,args:[SYNC_BARRIER_LEASE_SECONDS,name,token,parentToken,parentToken]})
  return r.rows.length===1
}
export async function releaseSyncBarrier(c, name, token) {
  await c.execute({ sql: 'DELETE FROM precompute_sync_barriers WHERE name=? AND token=?', args: [name,token] })
}
export async function recoverStaleSyncBarriers(c) {
  const stale=(await c.execute({sql:'SELECT name,token,expires_at FROM precompute_sync_barriers WHERE expires_at<=unixepoch()'})).rows
  let recovered=0
  for(const row of stale) {
    const deleted=await c.execute({sql:'DELETE FROM precompute_sync_barriers WHERE name=? AND token=? AND expires_at=? AND expires_at<=unixepoch()',args:[String(row[0]),String(row[1]),Number(row[2])]})
    recovered+=Number(deleted.rowsAffected??0)
  }
  return recovered
}

export async function quarantineVariant(c,userId,key,{permanent=false}={}) {
  await c.execute({sql:`UPDATE precompute_requests SET failures=failures+1,error_code=?,retry_at=unixepoch()+? WHERE user_id=? AND cache_key=?`,args:[permanent?'invalid':'retryable',permanent?86400:60,userId,key]})
}
export async function clearDirtyIfReady(c,userId,revision) {
  await c.execute({sql:`UPDATE precompute_epochs SET dirty_at=0 WHERE user_id=? AND revision=?
    AND NOT EXISTS(SELECT 1 FROM precompute_sync_barriers WHERE expires_at>unixepoch())
    AND NOT EXISTS(SELECT 1 FROM precompute_requests r WHERE r.user_id=? AND r.retry_at<=unixepoch()
      AND NOT EXISTS(SELECT 1 FROM precompute_outputs o WHERE o.user_id=r.user_id AND o.cache_key=r.cache_key AND o.revision=?))`,args:[userId,revision,userId,revision]})
}
/** @param {any} c @param {number|null} userId */
export async function retainFailedCycle(c,userId=null) {
  await c.execute({sql:`INSERT INTO precompute_failure_holds(user_id,revision,expires_at)
    SELECT user_id,revision,unixepoch()+60 FROM precompute_epochs WHERE ${userId==null?'1=1':'user_id=?'}
    ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,expires_at=excluded.expires_at`,args:userId==null?[]:[userId]})
}
export async function pruneVariants(c,userId) {
  for(const table of ['precompute_staged_outputs','precompute_staged_tx']) await c.execute({sql:`DELETE FROM ${table} WHERE user_id=? AND NOT EXISTS(SELECT 1 FROM precompute_jobs j WHERE j.user_id=${table}.user_id AND j.lease_token=${table}.token AND j.lease_until>unixepoch())`,args:[userId]})
  // Cold exact variants are evicted, NEVER replaced with a different date/filter.
  // A revisit queues the exact same semantics; rolling requests retain one key.
  await c.execute({sql:'DELETE FROM precompute_requests WHERE user_id=? AND touched_at<unixepoch()-2592000',args:[userId]})
  await c.execute({sql:`DELETE FROM precompute_outputs WHERE user_id=?
    AND NOT EXISTS(SELECT 1 FROM precompute_requests r WHERE r.user_id=precompute_outputs.user_id AND r.cache_key=precompute_outputs.cache_key)
    AND (json_extract(family,'$[0]') NOT IN ('dashboard','portfolio','portfolio-by-wallet')
      OR json_extract(family,'$[1].date') IS NOT NULL
      OR fetched_at<(SELECT MAX(o.fetched_at) FROM precompute_outputs o WHERE o.user_id=precompute_outputs.user_id AND o.family=precompute_outputs.family))`,args:[userId]})
}
