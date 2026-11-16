import assert from 'node:assert/strict'
import test from 'node:test'
import { branchStatuses, changeStatus, fileStatuses } from './gitFileStatus.ts'

test('a change reads as the explorer names it, and a deleted file has no row', () => {
  assert.equal(changeStatus({ path: 'a.ts', unstaged: 'M' }), 'modified')
  assert.equal(changeStatus({ path: 'a.ts', staged: 'M' }), 'modified')
  assert.equal(changeStatus({ path: 'a.ts', staged: 'A', unstaged: 'M' }), 'added')
  assert.equal(changeStatus({ path: 'a.ts', staged: 'R', from: 'b.ts' }), 'renamed')
  assert.equal(changeStatus({ path: 'a.ts', unstaged: 'U', untracked: true }), 'untracked')
  assert.equal(changeStatus({ path: 'a.ts', unstaged: 'U', conflicted: true }), 'conflicted')
  assert.equal(changeStatus({ path: 'a.ts', unstaged: 'D' }), null)
  assert.equal(changeStatus({ path: 'a.ts', staged: 'D' }), null)
})

test('statuses are keyed by project path across repositories, with ignored files and folders', () => {
  const statuses = fileStatuses([
    { files: [{ path: 'src/app.ts', unstaged: 'M' }], ignored: ['dist/', 'src/debug.log'] },
    { folder: 'api', files: [{ path: 'main.go', unstaged: 'U', untracked: true }], ignored: ['tmp/'] },
  ], ['src/app.ts', 'src/debug.log', 'dist/deep/bundle.js', 'api\\tmp\\cache.go', 'src/clean.ts', 'distinct/file.ts'])
  assert.deepEqual([...statuses].sort(), [
    ['api/main.go', 'untracked'],
    ['api/tmp/cache.go', 'ignored'],
    ['dist/deep/bundle.js', 'ignored'],
    ['src/app.ts', 'modified'],
    ['src/debug.log', 'ignored'],
  ])
})

test('a branch shows the most pressing change inside it, and ignored only when everything is', () => {
  const tree = new Map([
    [null, [{ id: 'src' }, { id: 'dist' }, { id: 'docs' }, { id: 'empty' }]],
    ['src', [{ id: 'ui' }, { id: 'new.ts', status: 'untracked' }, { id: 'note' }]],
    ['ui', [{ id: 'app.ts', status: 'modified' }, { id: 'clean.ts', status: null }]],
    ['dist', [{ id: 'bundle.js', status: 'ignored' }]],
    ['docs', [{ id: 'readme.md', status: null }, { id: 'out.log', status: 'ignored' }]],
  ])
  const statuses = branchStatuses(tree, entry => entry.status)
  assert.deepEqual([...statuses].sort(), [['dist', 'ignored'], ['src', 'modified'], ['ui', 'modified']])
})

test('a branch that contains itself is read once', () => {
  const tree = new Map([[null, [{ id: 'a' }]], ['a', [{ id: 'a' }, { id: 'f', status: 'added' }]]])
  assert.deepEqual([...branchStatuses(tree, entry => entry.status)], [['a', 'added']])
})
