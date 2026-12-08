import assert from 'node:assert/strict'
import test from 'node:test'
import { applyPreferences, EMPTY_PREFERENCES, parsePreferencesPatch, readPreferences } from './preferences.ts'

test('a patch sets and forgets, and one that changes nothing keeps the same preferences', () => {
  const first = applyPreferences(EMPTY_PREFERENCES, { access: { 'claude-code': 'auto' }, models: { codex: 'gpt-5' }, lastClient: 'claude-code' })
  assert.deepEqual(first, { access: { 'claude-code': 'auto' }, models: { codex: 'gpt-5' }, thinking: {}, lastClient: 'claude-code' })
  assert.equal(applyPreferences(first, { access: { 'claude-code': 'auto' }, lastClient: 'claude-code' }), first)
  assert.deepEqual(applyPreferences(first, { models: { codex: null } }).models, {})
})

test('only names and values Ambio can use get in', () => {
  assert.deepEqual(parsePreferencesPatch({ access: { codex: 'full' }, thinking: { 'claude-code:opus': 'high' } }), { access: { codex: 'full' }, thinking: { 'claude-code:opus': 'high' } })
  assert.throws(() => parsePreferencesPatch({ access: { codex: 'root' } }))
  assert.throws(() => parsePreferencesPatch({ models: { 'a b': 'x' } }))
  assert.throws(() => parsePreferencesPatch([]))
})

test('stored preferences that cannot be read are dropped, never fatal', () => {
  assert.deepEqual(readPreferences({ access: { codex: 'full', bad: 'root' }, models: 'x', lastClient: 7 }), { access: { codex: 'full' }, models: {}, thinking: {} })
  assert.deepEqual(readPreferences(undefined), EMPTY_PREFERENCES)
})
