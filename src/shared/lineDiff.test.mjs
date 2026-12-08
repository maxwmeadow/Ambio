import assert from 'node:assert/strict'
import test from 'node:test'
import { lineDiff } from './lineDiff.ts'

const shape = diff => diff.hunks.map(hunk => hunk.lines.map(line => `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}${line.text}`))

test('an edit in the middle is one hunk with its context, numbered on both sides', () => {
  const before = 'a\nb\nc\nd\ne\nf\ng\nh\ni\n'
  const after = 'a\nb\nc\nd\nE\nf\ng\nh\ni\n'
  const diff = lineDiff(before, after)
  assert.deepEqual(shape(diff), [[' b', ' c', ' d', '-e', '+E', ' f', ' g', ' h']])
  assert.deepEqual([diff.additions, diff.deletions], [1, 1])
  const removed = diff.hunks[0].lines.find(line => line.kind === 'removed')
  const added = diff.hunks[0].lines.find(line => line.kind === 'added')
  assert.deepEqual([removed.before, added.after], [5, 5])
})

test('far-apart changes are separate hunks; near ones merge', () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`)
  const edited = [...lines]
  edited[1] = 'changed 2'
  edited[25] = 'changed 26'
  assert.equal(lineDiff(lines.join('\n'), edited.join('\n')).hunks.length, 2)
  const near = [...lines]
  near[10] = 'x'
  near[14] = 'y'
  assert.equal(lineDiff(lines.join('\n'), near.join('\n')).hunks.length, 1)
})

test('a new file is all added, a deleted one all removed, an unchanged one nothing', () => {
  assert.deepEqual(shape(lineDiff(null, 'one\ntwo\n')), [['+one', '+two']])
  assert.deepEqual(shape(lineDiff('one\n', null)), [['-one']])
  assert.deepEqual(lineDiff('same\n', 'same\n'), { hunks: [], additions: 0, deletions: 0 })
  // Line endings are not a change.
  assert.deepEqual(lineDiff('a\r\nb\r\n', 'a\nb\n').hunks, [])
})

test('the edit is the shortest one: inserted lines are not shown as rewrites', () => {
  const diff = lineDiff('a\nb\nc\n', 'a\nx\nb\nc\ny\n')
  assert.deepEqual([diff.additions, diff.deletions], [2, 0])
})
