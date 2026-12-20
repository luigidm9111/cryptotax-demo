import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOptionalPositiveInteger } from '../lib/request-params.mjs'

test('wallet_id accepts only safe positive integers', () => {
  assert.equal(parseOptionalPositiveInteger(null), null)
  assert.equal(parseOptionalPositiveInteger('1'), 1)
  assert.equal(parseOptionalPositiveInteger('9007199254740991'), 9007199254740991)
  for (const value of ['', '0', '-1', '1.5', '1e3', 'abc', '9007199254740992', '9'.repeat(400)]) {
    assert.equal(parseOptionalPositiveInteger(value), undefined)
  }
})
