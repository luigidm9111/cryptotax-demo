import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('public fiscal copy does not guarantee compliance or automatic filing', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(page, /tutto automatico e conforme|la dichiarazione viene da sé|hanno automatizzato la dichiarazione/)
  assert.match(page, /verificare con il commercialista/)
  assert.match(page, /completezza delle fonti/)
})
