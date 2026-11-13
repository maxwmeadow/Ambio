import assert from 'node:assert/strict'
import test from 'node:test'
import { cloneProgressReader } from './projectClone.ts'

test('reports recognized clone progress across Git output chunks', () => {
  const progress = []
  const read = cloneProgressReader(update => progress.push(update))
  read('Cloning into checkout...\nremote: Counting obj')
  read('ects: 100% (20/20)\rReceiving objects:  4')
  read('0% (8/20)\rReceiving objects:  40% (8/20)\rReceiving objects: 101%\r')
  read('Receiving objects: 100% (20/20), done.\nResolving deltas: 100% (10/10), done.\n')
  read('remote: Compressing objects: 100% (20/20)\rUpdating files:  50% (2/4)\rUpdating files: 100% (4/4), done.')
  read('\n')

  assert.deepEqual(progress, [
    { phase: 'preparing' },
    { phase: 'receiving', percent: 40 },
    { phase: 'receiving', percent: 100 },
    { phase: 'resolving', percent: 100 },
    { phase: 'checkout', percent: 50 },
    { phase: 'checkout', percent: 100 },
  ])
})
