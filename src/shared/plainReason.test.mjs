import assert from 'node:assert/strict'
import test from 'node:test'
import { NOT_CONNECTED_REASON, plainReason } from './plainReason.ts'

test('a request that never connected says so in plain words', () => {
  for (const cause of [new TypeError('Failed to fetch'), 'TypeError: Failed to fetch', 'fetch failed', 'Error: Load failed']) {
    assert.equal(plainReason(cause), NOT_CONNECTED_REASON)
  }
})

test('wrappers come off and the reason inside is kept', () => {
  assert.equal(plainReason("Error invoking remote method 'map:export': Error: The disk is full."), 'The disk is full.')
  assert.equal(plainReason('{"error":"this name is taken"}'), 'This name is taken')
  assert.equal(plainReason(new Error('No editor is set up for this file.')), 'No editor is set up for this file.')
})

test('nothing useful is nothing said', () => {
  for (const cause of [undefined, null, '', 'Error: ', {}]) assert.equal(plainReason(cause), undefined)
})
