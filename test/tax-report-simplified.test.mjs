import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const pagePath = new URL('../app/tax-report/page.tsx', import.meta.url)

test('tax-report UI defaults to current year and keeps only 730 Quadro T, Quadro W and carry-forward losses', async () => {
  const src = await readFile(pagePath, 'utf8')

  // Default anno corrente, non 2025 fisso
  assert.doesNotMatch(src, /useState\(['"]2025['"]\)/)
  assert.match(src, /const currentYear = String\(new Date\(\)\.getFullYear\(\)\)/)
  assert.match(src, /useState\(currentYear\)/)

  // Presenti Quadro T (con minus pregresse), Quadro W e totale imposte
  assert.match(src, /Quadro T — 730 \(Rigo T41\)/)
  assert.match(src, /Minus anni precedenti \(Rigo T44\)/)
  assert.match(src, /Quadro W — 730 \(IVAFE 0,2%\)/)
  assert.match(src, /Totale imposte/)

  // Rimosse sezioni complesse e ridondanti
  for (const forbidden of [
    'Netting Quadro T',
    'Totali osservati e copertura',
    'Verifica incrociata Koinly',
    'Come compilare la dichiarazione',
    'Redditi da Cripto-Attività',
    'Plusvalenze latenti',
    'Variazione portafoglio',
  ]) {
    assert.equal(src.includes(forbidden), false, `should not contain ${forbidden}`)
  }
})
