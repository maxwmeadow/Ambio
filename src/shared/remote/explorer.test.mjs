import test from 'node:test'
import assert from 'node:assert/strict'
import { selectLines, sourceLabel } from './explorer.ts'
import { newBoundary } from './readMarker.ts'

test('a file, one line and reversed line selection yield unambiguous references', () => {
  const file = { relPath: 'mobile/src/remote/useDraft.ts' }
  const one = selectLines(file, 35)
  assert.equal(sourceLabel(file), file.relPath)
  assert.equal(sourceLabel(one), file.relPath + ':35')
  assert.deepEqual(selectLines(one, 35), file)
  const range = selectLines(one, 30)
  assert.equal(sourceLabel(range), file.relPath + ':30-35')
  assert.equal(sourceLabel(selectLines(range, 4)), file.relPath + ':4')
})

test('one divider, before the first unseen prompt or the answer to a pending turn', () => {
  const first = { id: 'a', ended: {} }
  const turns = [first, { id: 'b' }, { id: 'c' }]
  assert.equal(newBoundary(turns), undefined)
  assert.equal(newBoundary(turns, { id: 'gone', ended: true }), undefined)
  assert.equal(newBoundary(turns, { id: 'c', ended: false }), undefined)
  assert.equal(newBoundary([first], { id: 'a', ended: true }), undefined)
  assert.deepEqual(newBoundary(turns, { id: 'a', ended: false }), { id: 'a', before: 'answer' })
  assert.deepEqual(newBoundary(turns, { id: 'a', ended: true }), { id: 'b', before: 'prompt' })
})
