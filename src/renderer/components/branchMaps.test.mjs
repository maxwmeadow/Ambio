import assert from 'node:assert/strict'
import test from 'node:test'
import { branchLabel, checkoutMapKey, goneBranches, liveConflicts, mapChangeSummary, mapMatters } from './branchMapModel.ts'
import { applyActionToCursors, applyStepToCursors, cursorOnFloor, floorCursors } from '../canvas/agentCursors.ts'
import { checkoutAgentFile } from '../canvas/agentFileActivity.ts'

const checkout = (fields) => ({
  rootId: 'main-root', path: '/repo', branch: 'main', headCommit: 'a', headState: 'commit', isPrimary: true, isFocused: true,
  changedFiles: 0, ahead: 0, behind: 0, agents: [], touchedSystems: 0, collidingSystems: 0, overlay: [], ...fields,
})
const main = checkout({})
const worktree = checkout({ rootId: 'wt-root', path: '/home/.ambio/worktrees/ws/fix-login-3fa2c1', branch: 'ambio/fix-login-3fa2c1', isPrimary: false, isFocused: false })
const snapshot = { workspaceId: 'ws', vcs: 'git', checkouts: [main, worktree], collisions: [], repositories: [] }
const summary = (fields) => ({ branch: 'x', parent: 'main', rootIds: [], systems: [], created: [], files: 0, ...fields })

test('nested conflicts belong to the active repositories even without a branch at the project root', () => {
  const conflicts = [{ into: 'web / main' }, { into: 'api / staging' }]
  assert.deepEqual(liveConflicts({ nested: true, conflicts }), conflicts)
  assert.deepEqual(liveConflicts({ live: 'web / main', conflicts }), [conflicts[0]])
  assert.deepEqual(liveConflicts({ conflicts }), [])
})

test('old branch names and detached revisions identify the right map', () => {
  const current = '@detached:wt-root:1234567890'
  const view = { live: 'main', branches: [
    summary({ branch: '@detached:wt-root:0123456789', systems: ['old'] }),
    summary({ branch: current, rootIds: ['wt-root'], systems: ['now'] }),
  ] }
  assert.equal(branchLabel('archive:1234:feature/design'), 'previous feature/design')
  assert.equal(branchLabel(current), 'detached at 12345678')
  assert.equal(checkoutMapKey(view, 'wt-root', '(detached)'), current)
})

test('a branch is named the way a person would say it', () => {
  assert.equal(branchLabel('ambio/fix-login-3fa2c1'), 'fix-login')
  assert.equal(branchLabel('feature/payments'), 'feature/payments')
  assert.equal(branchLabel('@root-1'), 'detached checkout')
})

test('a cursor is drawn only on the map of the checkout its agent works in', () => {
  const floor = { rootId: 'main-root', path: '/repo' }
  assert.equal(cursorOnFloor({}, floor), true, 'an agent that never said where it works is the Floor\'s')
  assert.equal(cursorOnFloor({ checkout: { rootId: 'main-root' } }, floor), true)
  assert.equal(cursorOnFloor({ checkout: { rootId: 'wt-root' } }, floor), false)
  assert.equal(cursorOnFloor({ checkout: { rootPath: 'C:\\Repo\\' } }, { rootId: 'r', path: 'c:/repo' }), true)
  const cursors = { a: { id: 'a', checkout: { rootId: 'main-root' } }, b: { id: 'b', checkout: { rootId: 'wt-root' } } }
  assert.deepEqual(Object.keys(floorCursors(cursors, floor)), ['a'])
  // A folder no checkout has (a resolved symlink) cannot be placed: it is the Floor's.
  assert.equal(cursorOnFloor({ checkout: { rootPath: '/private/var/repo' } }, floor, ['/repo', '/wt']), true)
  assert.equal(cursorOnFloor({ checkout: { rootPath: '/wt' } }, floor, ['/repo', '/wt']), false)
  const all = { a: cursors.a }
  assert.equal(floorCursors(all, floor), all, 'unchanged when every cursor is here')
})

test('a step in a worktree resolves to the Floor file at the same place, and remembers its checkout', () => {
  const files = [{ id: 'f-login', path: '/repo/src/login.ts', relPath: 'src/login.ts' }]
  assert.equal(checkoutAgentFile(files, '/repo/src/login.ts')?.id, 'f-login')
  assert.equal(checkoutAgentFile(files, '/wt/src/login.ts', '/wt')?.id, 'f-login')
  assert.equal(checkoutAgentFile(files, '/elsewhere/src/login.ts', '/wt'), undefined)
  assert.equal(checkoutAgentFile([{ id: 'w', path: 'C:\\repo\\src\\Login.ts', relPath: 'src\\Login.ts' }], 'c:/WT/src/login.ts', 'C:\\wt')?.id, 'w')
  const cursors = applyStepToCursors({}, { workspaceId: 'ws', threadId: 't', itemId: 'i', at: 0, agent: 'codex', rootPath: '/wt',
    targets: [{ path: '/wt/src/login.ts', operation: 'edit' }] }, path => checkoutAgentFile(files, path, '/wt'), 1, 10)
  assert.deepEqual(cursors['thread:t'].targets, ['f-login'])
  assert.deepEqual(cursors['thread:t'].checkout, { rootPath: '/wt' })
  const acted = applyActionToCursors({}, { id: 1, workspaceId: 'ws', ts: 0, agent: 'claude', tool: 'get_architecture', kind: 'read', summary: '', targets: ['s'], durationMs: 0, status: 'ok', rootId: 'wt-root' }, () => 'Login', 2, 20)
  assert.deepEqual(Object.values(acted)[0].checkout, { rootId: 'wt-root' })
})

test('clashes and gone branches are for the person', () => {
  const view = { enabled: true, live: 'main', root: 'main', branches: [
    summary({ branch: 'done', mergedInto: 'main', systems: ['a'] }),
    summary({ branch: 'aside', dismissed: true, systems: ['a'] }),
    summary({ branch: 'squashed', gone: true, systems: ['a'], renamed: { a: 'Core' } }),
  ], conflicts: [
    { into: 'main', from: 'squashed', subject: 'system', id: 'a', label: 'Orders', keys: ['s/a/name'], ours: 'named Base', theirs: 'named Core' },
    { into: 'feature', from: 'x', subject: 'file', id: 'b.ts', label: 'b.ts', keys: ['f/b.ts'], ours: 'in A', theirs: 'in B' },
  ] }
  assert.deepEqual(liveConflicts(view).map(conflict => conflict.from), ['squashed'])
  assert.deepEqual(goneBranches(view).map(branch => branch.branch), ['squashed'])
  assert.equal(mapChangeSummary(view.branches[2]), 'Renames a system to Core')
  assert.equal(mapChangeSummary(summary({ systems: ['a', 'b'], created: ['c'], files: 3 })), 'Changes 2 systems, adds 1 system, places 3 files differently')
})

test("the map's button says what a merge left, the most pressing first", () => {
  const branch = (name, extra) => ({ branch: name, rootIds: [], systems: [], created: [], ...extra })
  assert.deepEqual(mapMatters(null), [])
  assert.deepEqual(mapMatters({ enabled: true, live: 'main', root: 'main', conflicts: [], branches: [branch('main', {})] }), [])
  const paused = { enabled: true, live: 'main', root: 'main', conflicts: [], branches: [branch('rivers', { mergeError: 'Waiting.' }), branch('roads', { mergeError: 'Waiting.' })] }
  assert.deepEqual(mapMatters(paused), [{ tone: 'red', words: '2 merges paused' }])
  assert.deepEqual(mapMatters(paused, 'Could not be read.').map(matter => matter.words), ['Map problem', '2 merges paused'])
})
