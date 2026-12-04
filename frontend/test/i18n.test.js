import test from 'node:test'
import assert from 'node:assert/strict'
import { createKeyedTranslator, createTranslator } from '../src/i18n.js'
import zh from '../src/locales/zh-CN.js'
import en from '../src/locales/en-US.js'
import { describeError, serviceCall } from '../src/api.js'

test('createTranslator selects Chinese or English from the current language', () => {
  let language = 'zh'
  const tr = createTranslator(() => language)
  assert.equal(tr('中文', 'English'), '中文')
  language = 'en'
  assert.equal(tr('中文', 'English'), 'English')
  language = 'de'
  assert.equal(tr('中文', 'English'), '中文')
})

test('describeError renders strings, errors and structured failures', () => {
  assert.equal(describeError('boom'), 'boom')
  assert.equal(describeError(new Error('failed')), 'failed')
  assert.equal(describeError({ message: 'nested' }), 'nested')
  assert.equal(describeError({ error: 'remote' }), 'remote')
  assert.equal(describeError({ detail: 'detail' }), 'detail')
  assert.equal(describeError({ value: 1 }), '{"value":1}')
  assert.equal(describeError(42), '42')
  assert.equal(describeError(null), 'Unknown error')
  assert.equal(describeError(undefined), 'Unknown error')
  const cyclic = {}
  cyclic.self = cyclic
  assert.equal(describeError(cyclic), '[object Object]')
})

test('serviceCall is exported for normalized IPC calls', () => {
  assert.equal(typeof serviceCall, 'function')
})

test('shared translations have matching keys and follow the current language', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  let language = 'zh'
  const t = createKeyedTranslator(() => language)
  assert.equal(t('updates.current'), '当前已是最新版本')
  language = 'en'
  assert.equal(t('updates.current'), 'You are up to date')
  assert.equal(t('missing'), 'missing')
})
