import assert from 'node:assert/strict'
import test from 'node:test'
import { editNodeFxKind } from './livingChoreography.ts'

test('every real file edit uses the same node signal', () => {
  assert.equal(editNodeFxKind(true, true), 'edit')
  assert.equal(editNodeFxKind(true, false), null)
  assert.equal(editNodeFxKind(false, true), 'enter')
})
