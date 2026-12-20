// Anni storici 2021-2024 nella pagina Report Fiscale (sola lettura, un'unica schermata per anno).
//
// REGOLE:
//  - Quadro T / Quadro W = valori DICHIARATI (hist_declared, da foglio riepilogativo archiviato); mai ricalcolati.
//  - Sintesi = report Koinly archiviato (hist_tax_year, variante role='primary': UNA sola per anno;
//    2024 = "fine anno", la versione "old" resta nel DB ma non viene mostrata). Mai ricalcolata.
//  - Il PnL non realizzato storico NON esiste in nessuna fonte archiviata: resta null (NON DISPONIBILE).
//  - computeTaxReport NON importa questo modulo: nessun totale 2025/2026 dipende da hist_*.
//  - Le tabelle hist_* non hanno user_id: l'archivio appartiene a un solo utente
//    (HISTORY_ARCHIVE_USER_ID, default 1); per gli altri utenti non c'e' nulla.

export const HISTORY_MAX_YEAR = 2024
export const HISTORY_MIN_YEAR = 2021

export function historyOwnerUserId() {
  const n = Number(process.env.HISTORY_ARCHIVE_USER_ID ?? 1)
  return Number.isInteger(n) && n > 0 ? n : 1
}

export function isHistoryYear(year) {
  return Number.isInteger(year) && year >= HISTORY_MIN_YEAR && year <= HISTORY_MAX_YEAR
}

const num = v => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export const HISTORY_SOURCE_LABEL = 'Fonte: dichiarato / export Koinly'

function emptyYear(year) {
  return { year, available: false, fonte: HISTORY_SOURCE_LABEL }
}

/**
 * Dati dell'anno storico per la pagina. Non lancia mai.
 * { year, available, fonte, quadroT:{col1,col2,diff}, quadroW:{valoreIniziale,valoreFinale,nota},
 *   sintesi:{ realizzato, realizzatoNota, nonRealizzato:null, cashback, rewards } }
 * Ogni numero mancante e' null (la UI scrive NON DISPONIBILE).
 */
export async function loadHistorySummary(client, year, userId) {
  if (!isHistoryYear(year)) return null
  if (userId != null && Number(userId) !== historyOwnerUserId()) return emptyYear(year)
  let reportRows, declRows
  try {
    reportRows = (await client.execute({
      sql: "SELECT report_json FROM hist_tax_year WHERE year = ? AND role = 'primary' ORDER BY variant LIMIT 1",
      args: [year],
    })).rows
    declRows = (await client.execute({
      sql: "SELECT section, key, value_num, note FROM hist_declared WHERE year = ? AND section IN ('quadro_t','quadro_w','quadro_w_interp2')",
      args: [year],
    })).rows
  } catch {
    return emptyYear(year)
  }
  let parsed = null
  try { parsed = reportRows[0] ? JSON.parse(String(reportRows[0].report_json)) : null } catch { parsed = null }
  const r = parsed?.results ?? null
  const decl = (section, key) => {
    const row = declRows.find(d => String(d.section) === section && String(d.key) === key)
    return row ? num(row.value_num) : null
  }
  const col1 = decl('quadro_t', 'col1')
  const col2 = decl('quadro_t', 'col2')
  const diff = decl('quadro_t', 'diff') ?? decl('quadro_t', 'guadagni_complessivi')
  let wIni = decl('quadro_w', 'valore_iniziale')
  let wFin = decl('quadro_w', 'valore_finale')
  let wNota = null
  if (wIni == null && wFin == null) {
    // 2022: due interpretazioni nel foglio; la 2 e' quella annotata "ho mandato questa con correttiva 23/11".
    wIni = decl('quadro_w_interp2', 'valore_iniziale')
    wFin = decl('quadro_w_interp2', 'valore_finale')
    if (wIni != null || wFin != null) wNota = 'Versione inviata con correttiva del 23/11'
  }
  const hasDeclared = [col1, col2, diff, wIni, wFin].some(v => v != null)
  if (!r && !hasDeclared) return emptyYear(year)

  const derived = parsed?.derived === true
  const futuresNet = r?.futures_gains ? num(r.futures_gains.net) : null
  const cgNet = num(r?.capital_gains?.net)
  return {
    year,
    available: true,
    fonte: HISTORY_SOURCE_LABEL,
    quadroT: { col1, col2, diff },
    quadroW: { valoreIniziale: wIni, valoreFinale: wFin, nota: wNota },
    sintesi: {
      realizzato: cgNet == null ? null : cgNet + (futuresNet ?? 0),
      realizzatoNota: derived ? String(parsed?.nota ?? 'dato parziale') : null,
      nonRealizzato: null,
      cashback: num(r?.misc?.cashback),
      rewards: num(r?.misc?.reward),
    },
  }
}
