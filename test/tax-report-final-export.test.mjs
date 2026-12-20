import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// REGOLA (maintainer, 15/12/2026): il bottone di download in UI deve davvero poter
// chiamare l'export "definitivo" (final=1), così il gate dichiarativo già
// presente in lib/tax-integrity.ts / app/api/tax-report/pdf/route.ts smette
// di essere morto (prima: il bottone mandava sempre e solo final=0, nessun
// blocco poteva mai scattare). La bozza (final=0) deve restare invariata:
// stesso URL, stessa formula, sempre disponibile.

const pagePath = new URL('../app/tax-report/page.tsx', import.meta.url)

test('tax-report UI: bozza invariata + esiste un percorso reale verso final=1', async () => {
  const src = await readFile(pagePath, 'utf8')

  // La bozza continua a usare final=0 senza condizioni (nessuna modifica al calcolo)
  assert.match(src, /`\/api\/tax-report\/pdf\?year=\$\{year\}&netting=\$\{netting\}&final=0`/)

  // Esiste un vero bottone/azione che manda final=1 (prima non esisteva nessun punto così)
  assert.match(src, /`\/api\/tax-report\/pdf\?year=\$\{year\}&netting=\$\{netting\}&final=1`/)

  // I motivi di blocco del gate (exportGate.reasons) sono mostrati all'utente,
  // sia nel banner permanente sia nel messaggio di errore del download bloccato
  assert.match(src, /exportGate\.reasons/)
  assert.match(src, /data\?\.exportGate\?\.status === 'blocked'/)
})

test('tax-report UI: errore 409 del download viene spiegato con i motivi, non solo "errore generico"', async () => {
  const src = await readFile(pagePath, 'utf8')
  assert.match(src, /parsed\.exportGate\?\.reasons/)
  assert.match(src, /reasons\.join\('\\n- '\)/)
})
