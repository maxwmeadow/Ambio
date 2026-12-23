import assert from 'node:assert/strict'
import test from 'node:test'
import { describeIndexing } from './indexingProgress.ts'

test('indexing progress names each phase and only fills the bar when the total is known', () => {
  assert.deepEqual(describeIndexing(null), { title: 'Finding source files' })
  assert.deepEqual(describeIndexing({ phase: 'finding', indexed: 1200, total: 0 }), { title: 'Finding source files', detail: '1,200 so far' })
  assert.deepEqual(describeIndexing({ phase: 'reading', indexed: 820, total: 1682 }), { title: 'Reading your code', detail: '820 of 1,682 files', value: 820, max: 1682 })
  assert.deepEqual(describeIndexing({ phase: 'linking', indexed: 1682, total: 1682 }), { title: 'Connecting imports and calls' })
})
