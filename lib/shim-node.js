// SHIM inline: rimpiazza @libsql/client con un adapter better-sqlite3 self-contained.
// Stessa firma createClient({url,...}) -> { execute({sql,args}) -> {rows} }.
// Self-contained (importa solo better-sqlite3) → portabile su armv7 e nello standalone.
//
// OTTIMIZZAZIONE SQLite locale: il CTE `DEDUPLICATED_WALLET_TRANSACTIONS_CTE` (window
// functions + json_array su ~19k tx) costa ~14s per query → /api/wallets ~54s → il
// client va in eccezione. Soluzione: materializzare il CTE in un DB cache separato
// (schema `mat`) UNA volta, poi riscrivere SOLO il blocco CTE con un riferimento alla
// tabella materializzata. Le CTE successive (current_balance, ecc.) restano coerenti
// perché referenziano `deduplicated_wallet_transactions`. La stringa CTE viene
// ESTRATTA dalla stessa query in arrivo (le route la iniettano a build-time) →
// nessuna duplicazione della logica. Fallback implicito: su qualsiasi errore la
// query gira sullo shim base (corretto ma lento).
import Database from 'better-sqlite3'
import path from 'path'
import crypto from 'crypto'
import { createHash } from 'crypto'

// --- cache in-memory TTL per query SELECT idempotenti -------------------------
// La dashboard rilancia le stesse query (window functions su ~20k righe) ad ogni
// render → 23s su armv7. Cache: chiave = hash(sql+args), TTL, invalidata su write.
// Solo SELECT; INSERT/UPDATE/DELETE/etc. svuotano la cache.
const Q_CACHE = new Map()
const Q_TTL_MS = Number(process.env.CACHE_TTL_MS ?? 300000)
let qCacheHits = 0, qCacheMiss = 0

function qKey(sql, args) {
  // normalizza il 'now' di SQLite a granularita' 5 MINUTI: query del tipo
  // datetime('now','-24 hours') cambiano la stringa SQL ogni secondo -> chiave
  // cache diversa ad ogni richiesta -> la cache non colpisce mai (es. /api/portfolio).
  // Arrotondando 'now' a 5 min, il TTL di 300s (stesso bucket) rende i risultati
  // riusabili tra warmup e primo accesso utente.
  const now5 = Math.floor(Date.now() / 300000) * 300000
  const sqlN = sql.replace(/datetime\(\s*'now'/gi, `datetime('now_min'`).replace(/'now'/gi, 'NOW_MIN')
  const finalSql = sqlN.replace('NOW_MIN', new Date(now5).toISOString().replace('T', ' ').slice(0, 19))
  return createHash('sha1').update(finalSql).update('\0').update(JSON.stringify(args ?? [])).digest('hex').slice(0, 32)
}
function qGet(sql, args) {
  try {
    if (qCacheMiss > 4000) { // evitare crescita indefinita: reset periodico
      qCacheMiss = 0; qCacheHits = 0; Q_CACHE.clear()
    }
    const k = qKey(sql, args)
    const e = Q_CACHE.get(k)
    if (e && Date.now() - e.t < Q_TTL_MS) { qCacheHits++; return e.rows }
    Q_CACHE.delete(k); qCacheMiss++; return null
  } catch { return null } // se qualunque cosa fallisce, non rompere la query
}
function qInvalidate() {
  if (Q_CACHE.size > 0) Q_CACHE.clear()
}

function balanceClose(sql, openParenIdx) {
  let depth = 0, inStr = false
  for (let i = openParenIdx; i < sql.length; i++) {
    const ch = sql[i]
    if (inStr) {
      if (ch === "'" && sql[i - 1] !== '\\') inStr = false
      continue
    }
    if (ch === "'") { inStr = true; continue }
    if (ch === '(') depth++
    else if (ch === ')') { depth--; if (depth === 0) return i }
  }
  return -1
}

export function createClient({ url } = {}) {
  let p = path.join(process.cwd(), 'crypto-tax.db')
  if (url && url.startsWith('file:')) p = url.slice('file:'.length)
  const raw = new Database(p, { readonly: false })
  raw.pragma('journal_mode = WAL')
  raw.pragma('synchronous = NORMAL')
  // temp_store su FILE (default): su host con RAM ridotta, temp_store=MEMORY + mmap/cache
  // aggressivi spillano i temp b-tree (ORDER/GROUP BY su 19k+ righe) in SWAP ->
  // thrashing -> query lente 50x. Su disco le temp di queste dimensioni costano ~ms.
  raw.pragma('temp_store = FILE')
  // mmap_size 128MB in lib/db.ts spreca RAM (DB ~25MB). Disabilito mmap e
  // riduco la page cache a 32MB: i dati stanno comunque in RAM (25MB DB), il resto
  // va a chi serve (processo, temp).
  raw.pragma('mmap_size = 0')
  raw.pragma('cache_size = -32768')

  // --- materializzazione CTE dedup (best-effort, UNA volta) -----------------------
  let mat = false
  const cachePath = path.join(path.dirname(p), process.env.PRECOMPUTE_PROCESS === '1' ? 'crypto-tax-worker-cache.db' : 'crypto-tax-cache.db')
  const ddwTables = new Set()
  const NON_LEDGER_WRITE_RE = /^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:precompute_\w+|notifications|sessions|trading_\w+|position_\w+|broker_\w+|dashboard_photo_\w+|daily_sync_runs|wallet_balance_snapshots|earn_balance_snapshots|price_cache)\b/i
  let dataVersion = raw.pragma('data_version', { simple: true })
  function readLedgerVersion() {
    try {
      const row = raw.prepare('SELECT version FROM ledger_dedup_version WHERE id = 1').get()
      return row ? Number(row.version) : null
    } catch {
      return null
    }
  }
  let ledgerVersion = readLedgerVersion()
  // A timer/import can write through another connection. TTL alone would keep
  // both query results and the persisted dedup photo stale indefinitely.
  // If ledger_dedup_version is installed, non-ledger external writes (sessions,
  // trading_positions, last_synced_at, snapshots) invalidate Q_CACHE without
  // dropping mat.ddw_*, which depends only on transactions + material wallet cols.
  function refreshExternalWrites() {
    const version = raw.pragma('data_version', { simple: true })
    if (version !== dataVersion) {
      qInvalidate()
      const nextLedger = readLedgerVersion()
      if (nextLedger === null || ledgerVersion === null || nextLedger !== ledgerVersion) {
        invalidateDedup()
      }
      ledgerVersion = nextLedger
      dataVersion = version
    }
  }

  // Dopo un blocco di scritture (executeMultiple/batch/COMMIT) decide se buttare
  // la foto dedup (mat.ddw_*). Con il contatore ledger_dedup_version basta il
  // delta: le pubblicazioni del worker (solo tabelle precompute_*) non la
  // distruggono piu, quindi la materializzazione sopravvive da una variante
  // all'altra (era questa l'invalidazione che annullava il guadagno). Senza
  // contatore si resta conservativi per nome tabella; i DDL buttano sempre.
  function settleBatchDedup(sqlTexts) {
    const ledgerAfter = readLedgerVersion()
    let ddl = false, allExempt = true
    for (const text of sqlTexts) {
      const t = String(text).trimStart()
      if (!/^(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(t)) { ddl = true; break }
      if (!NON_LEDGER_WRITE_RE.test(t)) allExempt = false
    }
    let drop
    if (ddl) drop = true
    else if (ledgerAfter === null) drop = !allExempt
    else drop = ledgerVersion === null || ledgerAfter !== ledgerVersion
    if (ledgerAfter !== null) ledgerVersion = ledgerAfter
    if (drop) invalidateDedup()
  }

  function tryAttach() {
    if (mat) return true
    try { raw.exec(`ATTACH DATABASE '${cachePath}' AS mat`); mat = true; return true }
    catch { return false }
  }

  function invalidateDedup() {
    if (!tryAttach()) return
    try {
      for (const {name} of raw.prepare("SELECT name FROM mat.sqlite_master WHERE type='table' AND (name='ddw' OR name GLOB 'ddw_*')").all()) raw.exec(`DROP TABLE IF EXISTS mat.${name}`)
    } catch {}
    ddwTables.clear()
  }

  function rewriteDedup(sql, args = []) {
    const withMatch = /^\s*WITH\s+/i.exec(sql)
    const scopeIdx = sql.indexOf('wallet_scopes AS (')
    const asIdx = sql.lastIndexOf('deduplicated_wallet_transactions AS (')
    if (!withMatch || scopeIdx < 0 || asIdx < scopeIdx) return sql
    const closeParen = balanceClose(sql, sql.indexOf('(', asIdx))
    if (closeParen < 0 || !tryAttach()) return sql
    const cteBlock = sql.substring(withMatch[0].length, closeParen + 1)
    // Tenant scope is retained in the final query; materialization gets its
    // own identity and bound prefix args, never a shared cross-tenant table.
    const boundCount = (cteBlock.match(/\?/g) || []).length
    const bound = args.slice(0, boundCount)
    const name = 'ddw_' + createHash('sha256').update(cteBlock).update(JSON.stringify(bound)).digest('hex').slice(0, 24)
    if (!ddwTables.has(name)) {
      try {
        raw.exec(`DROP TABLE IF EXISTS mat.${name}`)
        raw.prepare(`CREATE TABLE mat.${name} AS WITH ${cteBlock} SELECT * FROM deduplicated_wallet_transactions`).run(...bound)
        for (const column of ['id', 'wallet_id', 'wallet_scope', 'effective_user_id', 'date']) {
          try { raw.exec(`CREATE INDEX mat.${name}_${column} ON ${name} (${column})`) } catch {}
        }
        try { raw.exec(`CREATE INDEX mat.${name}_event ON ${name} (wallet_id,id,sent_currency)`) } catch {}
        try { raw.exec(`CREATE INDEX mat.${name}_receipt ON ${name} (received_currency,julianday(date),received_amount,wallet_id)`) } catch {}
        ddwTables.add(name)
      } catch (error) {
        console.error(`[shim] materializzazione fallita (${error}); uso query originale`)
        return sql
      }
    }
    const prefix = sql.substring(0, scopeIdx)
    return prefix + `deduplicated_wallet_transactions AS (SELECT * FROM mat.${name})` + sql.substring(closeParen + 1)
  }
  function toRows(rows) {
    // Come libsql: riga indicizzabile E leggibile per nome (r.net). Nomi non enumerabili: Object.values/JSON restano invariati.
    return rows.map(row => {
      if (Array.isArray(row)) return row
      const out = Object.values(row)
      for (const k of Object.keys(row)) if (!(k in out)) Object.defineProperty(out, k, { value: row[k] })
      return out
    })
  }

  function xformPragma(sql) {
  // lib/db.ts forza temp_store=MEMORY + mmap 128MB + cache 64MB: killer su host con RAM ridotta
  // (temp b-tree in RAM -> spill swap -> thrashing). Riscrivi i valori verso il basso.
  if (/^PRAGMA\s+(temp_store|mmap_size|cache_size)\s*=/i.test(sql)) {
    const name = sql.replace(/PRAGMA\s+/i, '').split('=')[0].trim().toLowerCase()
    const val = name === 'temp_store' ? 'FILE' : name === 'mmap_size' ? '0' : '-32768'
    try { raw.pragma(`${name} = ${val}`) } catch (e) {}
    return null // già applicato
  }
  return sql
}

  let activeTransaction = null
  let transactionTail = Promise.resolve()
  async function executeRaw(input, argsArg) {
    refreshExternalWrites()
    let sql, args
    if (typeof input === 'string') { sql = input; args = argsArg }
    else { sql = input.sql; args = input.args }
    if (!sql) throw new Error('adapter: sql mancante')
    const xf = xformPragma(sql)
    if (xf === null) return { rows: [] }
    sql = xf
    const trimmed = sql.trimStart()
    const isWrite = /^(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|ATTACH|DETACH|PRAGMA)/i.test(trimmed)
    if (!isWrite && /^WITH\s/i.test(trimmed)) {
      try { sql = rewriteDedup(sql, args || []) } catch { /* fallback: SQL originale */ }
    }
    const stmt = raw.prepare(sql)
    try {
      // Introspection PRAGMAs are row-returning reads. Dropping table_info rows
      // loses tenant columns and incorrectly installs global invalidation.
      if (/^PRAGMA\b/i.test(trimmed) && stmt.reader) {
        return { rows: toRows(args && args.length ? stmt.all(...args) : stmt.all()), rowsAffected: 0 }
      }
      if (isWrite) {
        qInvalidate() // ogni scrittura invalida la cache (dati mutati)
        // Decide whether the deduplicated ledger (mat.ddw_*) must be rebuilt.
        // With the ledger_dedup_version counter installed, only writes that can
        // change the dedup CTE (transactions, wallet identity columns) drop it;
        // telemetry writes (last_synced_at, sessions, snapshots, trading,
        // price_cache) keep it. Row-level delta, so `UPDATE wallets SET
        // last_synced_at` no longer forces an expensive ~2.4s rebuild. Without
        // the counter, fall back to the conservative table-name heuristic.
        const ledgerBefore = ledgerVersion
        const settleDedup = () => {
          if (!/^(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(trimmed)) { invalidateDedup(); return }
          const ledgerAfter = readLedgerVersion()
          if (ledgerAfter === null) { if (!NON_LEDGER_WRITE_RE.test(trimmed)) invalidateDedup(); return }
          if (ledgerBefore === null || ledgerAfter !== ledgerBefore) invalidateDedup()
          ledgerVersion = ledgerAfter
        }
        // INSERT ... RETURNING: better-sqlite3 con .run() scarta le righe restituite
        // (e @libsql/client restituisce rows su RETURNING) → chi invoca la route otteneva
        // rows[0] == undefined → "Value is not JSON serializable" su cloud-armv7. Usa
        // .all() (thread: toRows, coerente col resto) quando la query ha RETURNING.
        if (/\bRETURNING\b/i.test(trimmed)) {
          const rows = args && args.length ? toRows(stmt.all(...args)) : toRows(stmt.all())
          settleDedup()
          return { rows, rowsAffected: raw.prepare('SELECT changes()').pluck().get() }
        }
        const info = args && args.length ? stmt.run(...args) : stmt.run()
        settleDedup()
        return { rows: [], rowsAffected: info.changes, lastInsertRowid: info.lastInsertRowid }
      }
      const cached = qGet(sql, args)
      if (cached) return { rows: cached }
      const t0 = Date.now()
      const rows = toRows(stmt.all(...(args || [])))
      const qms = Date.now() - t0
      // cache solo query che restituiscono righe e non sono banalmente piccole
      // (evita overhead su health/prices che girano gia' in <50ms). MA: una query
      // COSTOSA che torna 0 righe (es. snapshot per data odierna senza dati) va
      // cachata ANCHE col risultato vuoto, altrimenti la si riesegue ad ogni
      // richiesta (occhio: era proprio il caso lento 11.7s di /api/portfolio).
      if (rows.length > 0 || qms > 200) {
        try { Q_CACHE.set(qKey(sql, args), { t: Date.now(), rows }) } catch {}
      }
      return { rows }
    } catch (e) {
      if (String(e).includes('does not return data')) {
        args && args.length ? stmt.run(...args) : stmt.run()
        return { rows: [] }
      }
      throw e
    }
  }
  async function execute(input, argsArg) {
    if (activeTransaction) {
      await activeTransaction.done
      return execute(input, argsArg)
    }
    return executeRaw(input, argsArg)
  }

  async function executeMultiple(sqlText) {
    if (activeTransaction) {
      await activeTransaction.done
      return executeMultiple(sqlText)
    }
    refreshExternalWrites()
    try {
      raw.exec('BEGIN IMMEDIATE'); raw.exec(sqlText); raw.exec('COMMIT')
      qInvalidate(); settleBatchDedup(String(sqlText).split(';'))
    } catch (e) { try { raw.exec('ROLLBACK') } catch {} throw e }
  }

  // Compat @libsql client.batch([{ sql, args }], 'write').  executeMultiple
  // accetta una stringa SQL, non un array: aliasarlo qui faceva crashare Blockscout
  // appena un wallet aveva transfer nuove da inserire.
  async function batch(statements) {
    if (activeTransaction) {
      await activeTransaction.done
      return batch(statements)
    }
    if (!Array.isArray(statements)) throw new TypeError('batch: statements deve essere un array')
    refreshExternalWrites()
    try {
      raw.exec('BEGIN IMMEDIATE')
      const results = statements.map(({ sql, args }) => {
        const info = args && args.length ? raw.prepare(sql).run(...args) : raw.prepare(sql).run()
        return { rowsAffected: info.changes }
      })
      raw.exec('COMMIT')
      qInvalidate()
      settleBatchDedup(statements.map(s => s.sql))
      return results
    } catch (e) {
      try { raw.exec('ROLLBACK') } catch {}
      throw e
    }
  }

  async function transaction(mode = 'write') {
    let unlock
    const previous = transactionTail
    transactionTail = new Promise(resolve => { unlock = resolve })
    await previous
    let finishTransaction
    const done = new Promise(resolve => { finishTransaction = resolve })
    const state = { done }
    activeTransaction = state
    try {
      raw.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED')
    } catch (error) {
      activeTransaction = null
      finishTransaction()
      unlock()
      throw error
    }
    let finished = false
    const finish = async statement => {
      if (finished) return
      try {
        raw.exec(statement)
        qInvalidate()
        if (statement === 'COMMIT') settleBatchDedup([])
        else { invalidateDedup(); ledgerVersion = readLedgerVersion() }
      } catch (error) {
        try { raw.exec('ROLLBACK') } catch {}
        throw error
      } finally {
        finished = true
        if (activeTransaction === state) activeTransaction = null
        finishTransaction()
        unlock()
      }
    }
    return {
      execute: (input, argsArg) => finished
        ? Promise.reject(new Error('Transaction is already closed'))
        : executeRaw(input, argsArg),
      commit: () => finish('COMMIT'),
      rollback: () => finish('ROLLBACK'),
      close: () => finished ? Promise.resolve() : finish('ROLLBACK').catch(() => undefined),
    }
  }

  return {
    c_database: raw,
    DB_PATH: p,
    execute,
    executeMultiple,
    batch,
    transaction,
    close: () => raw.close(),
  }
}
export default createClient