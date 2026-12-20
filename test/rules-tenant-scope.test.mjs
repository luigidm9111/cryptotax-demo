import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('rule routes bind new and mutated rules to authenticated owner', async () => {
  const [list, detail] = await Promise.all([
    source('app/api/rules/route.ts'),
    source('app/api/rules/[id]/route.ts'),
  ])
  assert.match(list, /userId: guard\.id/)
  assert.match(list, /eq\(rules\.userId, user\.id\)/)
  assert.match(detail, /and\(eq\(rules\.id, parseInt\(id\)\), ruleScope\)/)
})

test('Nexo Pro automatic fix scopes candidates to authenticated owner', async () => {
  const route = await source('app/api/transactions/fix-nexo-pro/route.ts')
  const helper = await source('lib/nexo-pro-fix.mjs')
  assert.match(route, /applyNexoProFix\(client, guard\.id, body\)/)
  assert.match(helper, /t\.user_id=\? AND t\.type IN \('crypto_deposit','crypto_withdrawal'\)/)
})
