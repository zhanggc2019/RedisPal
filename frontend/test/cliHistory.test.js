import assert from 'node:assert/strict'
import test from 'node:test'
import { safeCliHistory } from '../src/cliHistory.js'

test('saved CLI history filters credentials, malformed inputs and oversized history', () => {
  assert.deepEqual(safeCliHistory(JSON.stringify([
    'PING', 'auth secret', 'HELLO 3 AUTH user secret', 'ACL SETUSER backend >secret',
    'CONFIG SET requirepass secret', 'MIGRATE localhost 6379 key 0 5000 AUTH2 user secret',
    'CONFIG GET timeout', 'SET note "looks like AUTH"', null, 'SET key "unterminated',
  ])), ['PING', 'CONFIG GET timeout', 'SET note "looks like AUTH"'])
  const history = safeCliHistory(JSON.stringify(Array.from({ length: 1250 }, (_, index) => 'GET key:' + index)))
  assert.equal(history.length, 1000)
  assert.equal(history[0], 'GET key:250')
  assert.deepEqual(safeCliHistory('{invalid'), [])
})
