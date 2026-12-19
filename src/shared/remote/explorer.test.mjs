import test from 'node:test'
import assert from 'node:assert/strict'
import { extendSource, selectLines, sourceLabel } from './explorer.ts'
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

test('a search hit keeps its line and neighbors while reading in either direction', () => {
  const page = { version: 'a', total: 6, relPath: 'src/example.ts', clipped: [] }
  const hit = extendSource(undefined, { ...page, start: 3, lines: ['three', 'four'], previous: 1 })
  const earlier = extendSource(hit, { ...page, start: 1, lines: ['one', 'two', 'three'] })
  assert.equal(earlier.previous, undefined)
  assert.equal(earlier.next, 5)
  assert.equal(earlier.rows[2], hit.rows[0])
  const last = { ...page, start: 5, lines: ['five', 'six'], clipped: [5] }
  const all = extendSource(earlier, last)
  assert.deepEqual(all.rows.map(row => row.number), [1, 2, 3, 4, 5, 6])
  assert.equal(all.rows[4].clipped, true)
  assert.equal(all.next, undefined)
  assert.equal(extendSource(earlier, { ...last, version: 'b' }), undefined)
  assert.equal(extendSource(earlier, { ...last, relPath: 'other.ts' }), undefined)
  assert.equal(extendSource(earlier, { ...last, start: 6, lines: ['six'] }), undefined)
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
