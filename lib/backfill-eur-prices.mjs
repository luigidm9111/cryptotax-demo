/**
 * backfill-eur-prices.mjs — Riempie sent_value_eur / received_value_eur mancanti.
 *
 *   node scripts/backfill-eur-prices.mjs          # tutto
 *   node scripts/backfill-eur-prices.mjs --dry     # solo report, nessuna scrittura
 *   node scripts/backfill-eur-prices.mjs --year 2025
 *
 * Logica priorità:
 *   1. Controparte EUR-stablecoin (EURE/DAI/XDAI/EURC …) → valore = amount (1:1 con EUR)
 *   2. Controparte USD-stablecoin (USDC/USDT) → valore = amount × tasso EUR/USD del giorno (Binance EURUSDT)
 *   3. Binance storico giornaliero (klines 1d, chiusura in USDT convertita con EURUSDT dello stesso giorno);
 *      CryptoCompare non si usa più: dal 2026 richiede una chiave a pagamento.
 *   CRC (Circles, cashback Gnosis Pay) non ha prezzo storico affidabile: valore fisso 0,01 € (scelta di maintainer, 15/12/2026).
 *   4. Nessun prezzo trovato → lascia NULL (stesso comportamento Koinly per token non quotati)
 */
import { createClient } from '@libsql/client'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Override the SQLite database path with CRYPTO_TAX_DB when running externally.
const DB_PATH = process.env.CRYPTO_TAX_DB || path.join(__dirname, '..', 'crypto-tax.db')
const client = createClient({ url: `file:${DB_PATH}` })

const argv = process.argv.slice(2)
const DRY  = argv.includes('--dry')
const YEAR = argv.includes('--year') ? argv[argv.indexOf('--year') + 1] : null

// Stablecoin EUR (1 token ≈ 1 EUR)
const EUR_STABLE = new Set([
  'EURE','EURe','EURC','CEURC','CEUR','EURX','EURS','AEUR',
  'DAI','XDAI','WXDAI','SDAI','LUSD','FRAX',
  'AGNOEURE','AGNOSDAI',  // Gnosis bridge wrapped EUR stables
  'WEUR','WEEUR','weEUR',  // wrapped EUR (1:1)
])
// Stablecoin USD (serve tasso EUR/USD)
const USD_STABLE = new Set([
  'USDT','USDC','USDC.E','USDCE','USDT0','P1USD','TUSDC','tUSDC',
  'BUSD','TUSD','FDUSD','PYUSD','GUSD','USDP','MIM','USDB',
])

// Mappa simbolo → CryptoCompare fsym
// Prezzo fisso in EUR per token senza mercato affidabile (decisione di maintainer).
const FIXED_EUR = { CRC: 0.01 }

const CC_MAP = {
  CRO:'CRO', GCRC:'CRO', S_GCRC:'CRO', 'S-GCRC':'CRO',
  WCRO:'CRO', WXPL:'XPL', XPL:'XPL',
  NEXO:'NEXO', VVS:'VVS', TONIC:'TONIC', FER:'FER',
  BTC:'BTC', ETH:'ETH', BNB:'BNB', MATIC:'MATIC', POL:'MATIC',
  GNO:'GNO', LINK:'LINK', AAVE:'AAVE', COMP:'COMP', UNI:'UNI',
  LDO:'LDO', RPL:'RPL', SNX:'SNX', CRV:'CRV', CVX:'CVX', BAL:'BAL',
  MKR:'MKR', YFI:'YFI', SUSHI:'SUSHI', CAKE:'CAKE', B3TR:'B3TR', VET:'VET',
  CORGIAI:'CORGI', DARK:'DARK',
  H2:'H2O',  // H2O money on Gnosis
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// Mappa simbolo → Binance ticker (stessa fonte di live-prices per le sync
// onchain). CRC / GCRC / S-GCRC sono token progetto prezzati a CRO dall'import.
// Mappa simbolo → CoinGecko id (stessa fonte di live-prices per le sync
// onchain). CRC / GCRC / S-GCRC sono token progetto prezzati a cronos (CRO)
// dall'import; B3TR e VET hanno id dedicati.
const COINGECKO_ID = {
  CRO: 'crypto-com-chain', GCRC: 'crypto-com-chain',
  'S-GCRC': 'crypto-com-chain', S_GCRC: 'crypto-com-chain',
  B3TR: 'vebetterdao', VET: 'vechain',
}
const CG_CACHE = {}  // symbol -> {dateISO: eur}

// CoinGecko prezzo storico giornaliero (EUR). Copre fino a 365gg di storico;
// per il 2026 è la fonte usata dall'import onchain che già valorizza i CRO.
async function coinGeckoPrice(symbol, dateISO) {
  const id = COINGECKO_ID[symbol.toUpperCase()] ?? COINGECKO_ID[symbol]
  if (!id) return null
  if (CG_CACHE[id]?.[dateISO] != null) return CG_CACHE[id][dateISO]
  const [d, m, y] = dateISO.split('-')
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/history?date=${d}-${m}-${y}&localization=false`, { signal: AbortSignal.timeout(9000) })
    if (r.ok) {
      const json = await r.json()
      const eur = Number(json?.market_data?.current_price?.eur)
      if (Number.isFinite(eur) && eur > 0) {
        CG_CACHE[id] = { ...CG_CACHE[id], [dateISO]: eur }
        return eur
      }
    }
  } catch { /* skip */ }
  CG_CACHE[id] = { ...CG_CACHE[id], [dateISO]: 0 }
  return null
}

// Binance: chiusura giornaliera (UTC) del simbolo in USDT. Nessuna chiave.
const klineCache = new Map()
async function binanceClose(pair, dateISO, retries = 3) {
  const key = `${pair}:${dateISO}`
  if (klineCache.has(key)) return klineCache.get(key)
  const start = Date.parse(`${dateISO}T00:00:00Z`)
  const url = `https://api.binance.com/api/v3/klines?symbol=${pair}&interval=1d&startTime=${start}&limit=1`
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      if (r.status === 400) break // coppia inesistente su Binance
      if (!r.ok) { await sleep(1500 * (attempt + 1)); continue }
      const d = await r.json()
      const close = Array.isArray(d) && d[0] && Number(d[0][0]) === start ? Number(d[0][4]) : null
      const value = Number.isFinite(close) && close > 0 ? close : null
      klineCache.set(key, value)
      await sleep(120)
      return value
    } catch {
      await sleep(1500 * (attempt + 1))
    }
  }
  klineCache.set(key, null)
  return null
}

// Tasso USD→EUR del giorno (1 / EURUSDT). Nessun tasso inventato se manca.
async function usdEur(dateISO) {
  const eurUsd = await binanceClose('EURUSDT', dateISO)
  return eurUsd ? 1 / eurUsd : null
}

// Prezzo EUR storico del token: fisso, oppure Binance {SIMBOLO}USDT × USD→EUR.
async function ccPrice(symbol, dateISO) {
  const fixed = FIXED_EUR[symbol.toUpperCase()]
  if (fixed != null) return fixed
  const fsym = CC_MAP[symbol.toUpperCase()]
  if (!fsym) return null
  const usd = await binanceClose(`${fsym}USDT`, dateISO)
  const fx = usd ? await usdEur(dateISO) : null
  return usd && fx ? usd * fx : null
}

async function main() {
  console.log(`=== BACKFILL EUR PRICES ${DRY ? '(DRY RUN)' : ''} ===\n`)

  // Carica tutte le tx con almeno un value_eur mancante (esclude transfer/fix/bridge)
  // "prezzo mancante" = NULL oppure 0 (Koinly esporta 0 per token non quotati)
  let sql = `SELECT id, date, type, label,
               sent_currency, sent_amount, sent_value_eur,
               received_currency, received_amount, received_value_eur
             FROM transactions
             WHERE (
               (sent_amount > 0 AND sent_currency IS NOT NULL AND (sent_value_eur IS NULL OR sent_value_eur = 0))
               OR
               (received_amount > 0 AND received_currency IS NOT NULL AND (received_value_eur IS NULL OR received_value_eur = 0))
             )
             AND COALESCE(label,'') NOT IN ('transfer','fix_balance','assimilation','bridge')`
  if (YEAR) sql += ` AND date LIKE '${YEAR}%'`
  sql += ` ORDER BY date`

  const rows = (await client.execute(sql)).rows
  console.log(`TX con prezzo EUR mancante: ${rows.length}`)

  let updSent = 0, updRecv = 0, notFound = 0
  const apiCalls = new Set()

  for (const row of rows) {
    const [id, dateISO, _type, _label, sentCur, sentAmt, sentEur, recvCur, recvAmt, recvEur] = Array.from(row)
    const txId = Number(id)
    const date = String(dateISO).slice(0, 10)
    let sAmt = sentAmt != null ? Number(sentAmt) : null
    let rAmt = recvAmt != null ? Number(recvAmt) : null

    let newSentEur = null
    let newRecvEur = null

    const sentEurMissing  = (sentEur == null || Number(sentEur) === 0)
    const recvEurMissing  = (recvEur == null || Number(recvEur) === 0)

    // 0. Guardia: quantità raw anomale (>1e9 token, tipiche di token non
    //    scalati o vault aave) non hanno un controvalore EUR affidabile → resta
    //    NULL. Evita di generare miliardi di euro "inventati" da una quantità
    //    grezza moltiplicata 1:1.
    const RAWFLOOR = 1e9
    if (sAmt != null && Math.abs(sAmt) > RAWFLOOR) sAmt = null
    if (rAmt != null && Math.abs(rAmt) > RAWFLOOR) rAmt = null

    // ── 0. Stablecoin diretta: il token stesso è stablecoin → value = amount ─
    if (sentEurMissing && sAmt > 0 && sentCur) {
      if (EUR_STABLE.has(sentCur)) {
        newSentEur = sAmt
      } else if (USD_STABLE.has(sentCur)) {
        const fx = await usdEur(date); if (fx) newSentEur = sAmt * fx; apiCalls.add(`FX:${date}`)
      }
    }
    if (recvEurMissing && rAmt > 0 && recvCur) {
      if (EUR_STABLE.has(recvCur)) {
        newRecvEur = rAmt
      } else if (USD_STABLE.has(recvCur)) {
        const fx = await usdEur(date); if (fx) newRecvEur = rAmt * fx; apiCalls.add(`FX:${date}`)
      }
    }

    // ── 1. Deriva da controparte stablecoin ───────────────────────────────
    // Se received mancante e sent è EUR-stable → received_value_eur = sent_amount
    if (recvEurMissing && newRecvEur == null && rAmt > 0 && !EUR_STABLE.has(recvCur) && !USD_STABLE.has(recvCur)) {
      if (sentCur && EUR_STABLE.has(sentCur) && sAmt > 0) {
        newRecvEur = sAmt  // 1 EURE = 1 EUR
      } else if (sentCur && USD_STABLE.has(sentCur) && sAmt > 0) {
        const fx = await usdEur(date)
        if (fx) newRecvEur = sAmt * fx
        apiCalls.add(`FX:${date}`)
      }
    }
    // Se sent mancante e received è EUR-stable → sent_value_eur = received_amount
    if (sentEurMissing && newSentEur == null && sAmt > 0 && !EUR_STABLE.has(sentCur) && !USD_STABLE.has(sentCur)) {
      if (recvCur && EUR_STABLE.has(recvCur) && rAmt > 0) {
        newSentEur = rAmt
      } else if (recvCur && USD_STABLE.has(recvCur) && rAmt > 0) {
        const fx = await usdEur(date)
        if (fx) newSentEur = rAmt * fx
        apiCalls.add(`FX:${date}`)
      }
    }

    // ── 2. Binance (o prezzo fisso) per il resto ─────────────────────────────────────
    if (recvEurMissing && newRecvEur == null && rAmt > 0 && recvCur
        && !EUR_STABLE.has(recvCur) && !USD_STABLE.has(recvCur)) {
      const price = !DRY ? await ccPrice(recvCur, date) : ((CC_MAP[recvCur?.toUpperCase()] || FIXED_EUR[recvCur?.toUpperCase()]) ? 1 : null)
      if (price != null) { newRecvEur = rAmt * price; apiCalls.add(`CC:${recvCur}:${date}`) }
      // Fallback CoinGecko per i token prezzati dall'import onchain (CRO/B3TR/VET)
      if (newRecvEur == null && !DRY) {
        const cgPrice = await coinGeckoPrice(recvCur, date)
        if (cgPrice != null) { newRecvEur = rAmt * cgPrice; apiCalls.add(`CG:${recvCur}:${date}`) }
      } else if (newRecvEur == null && DRY && COINGECKO_ID[recvCur?.toUpperCase()]) {
        newRecvEur = 1; apiCalls.add(`CG:${recvCur}:${date}`)
      }
    }
    if (sentEurMissing && newSentEur == null && sAmt > 0 && sentCur
        && !EUR_STABLE.has(sentCur) && !USD_STABLE.has(sentCur)) {
      const price = !DRY ? await ccPrice(sentCur, date) : ((CC_MAP[sentCur?.toUpperCase()] || FIXED_EUR[sentCur?.toUpperCase()]) ? 1 : null)
      if (price != null) { newSentEur = sAmt * price; apiCalls.add(`CC:${sentCur}:${date}`) }
      if (newSentEur == null && !DRY) {
        const cgPrice = await coinGeckoPrice(sentCur, date)
        if (cgPrice != null) { newSentEur = sAmt * cgPrice; apiCalls.add(`CG:${sentCur}:${date}`) }
      } else if (newSentEur == null && DRY && COINGECKO_ID[sentCur?.toUpperCase()]) {
        newSentEur = 1; apiCalls.add(`CG:${sentCur}:${date}`)
      }
    }

    // ── 3. Aggiorna DB ────────────────────────────────────────────────────
    if (newSentEur != null) {
      if (!DRY) await client.execute({ sql: `UPDATE transactions SET sent_value_eur=? WHERE id=?`, args: [newSentEur, txId] })
      updSent++
    }
    if (newRecvEur != null) {
      if (!DRY) await client.execute({ sql: `UPDATE transactions SET received_value_eur=? WHERE id=?`, args: [newRecvEur, txId] })
      updRecv++
    }
    if (newSentEur == null && sentEurMissing && sAmt > 0 && sentCur && !EUR_STABLE.has(sentCur) && !USD_STABLE.has(sentCur)) notFound++
    if (newRecvEur == null && recvEurMissing && rAmt > 0 && recvCur && !EUR_STABLE.has(recvCur) && !USD_STABLE.has(recvCur)) notFound++
  }

  // Valori cambiati: i report precalcolati vanno rifatti.
  if (!DRY && updSent + updRecv > 0) {
    try { await client.execute('UPDATE precompute_epochs SET revision = revision + 1, dirty_at = 1') } catch { /* tabella assente (dev) */ }
  }
  if (!DRY) await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')

  console.log(`\n=== RIEPILOGO ===`)
  console.log(`  sent_value_eur aggiornati:      ${updSent}`)
  console.log(`  received_value_eur aggiornati:  ${updRecv}`)
  console.log(`  non trovati (token non quotati): ${notFound}`)
  console.log(`  API calls uniche (cache):        ${apiCalls.size}`)
  await client.close()
}

main().catch(e => { console.error(e); process.exit(1) })
