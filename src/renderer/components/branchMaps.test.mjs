import assert from 'node:assert/strict'
import test from 'node:test'
import { branchLabel, branchTint, buildElsewhereMarks, checkoutMapKey, cursorCheckout, goneBranches, liveConflicts, mapChangeSummary } from './branchMapModel.ts'
import { buildStripSessions, plainLine, sessionPlace, sessionSentence, sessionState, sessionStateWord, sessionStatus, sessionTime, shortDuration, visibleSessions, STRIP_RECENT_MS } from './sessionStripModel.ts'
import { agentIdentity, applyActionToCursors, applyStepToCursors, cursorOnFloor, floorCursors } from '../canvas/agentCursors.ts'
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
  const marks = buildElsewhereMarks({ view, lens: 'all', cursors: [], fileSystems: new Map(), parents: new Map(),
    snapshot: { ...snapshot, checkouts: [main, { ...worktree, branch: '(detached)' }] } })
  assert.equal(marks.has('old'), false)
  assert.equal(marks.get('now')[0].rootId, 'wt-root')
})

test('a branch is named the way a person would say it', () => {
  assert.equal(branchLabel('ambio/fix-login-3fa2c1'), 'fix-login')
  assert.equal(branchLabel('feature/payments'), 'feature/payments')
  assert.equal(branchLabel('@root-1'), 'detached checkout')
  assert.equal(branchTint('feature/payments'), branchTint('feature/payments'))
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

test('other branches mark the systems they change, in their agent\'s colour, and the systems holding them', () => {
  const view = { enabled: true, live: 'main', root: 'main', conflicts: [], branches: [
    summary({ branch: 'main', parent: '' }),
    summary({ branch: worktree.branch, rootIds: ['wt-root'], systems: ['payments'], renamed: { payments: 'Billing' } }),
  ] }
  const withWork = { ...snapshot, checkouts: [main, { ...worktree, overlay: [{ path: 'src/login.ts', change: 'modified', fileId: 'f-login' }, { path: 'src/auth/new.ts', change: 'added', systemId: 'auth' }] }] }
  const cursor = { id: 'thread:t', agent: 'claude-code', name: 'Claude', color: agentIdentity('claude').color, ordinal: 1, verb: 'editing', subject: 'login.ts', targets: ['f-login'], running: true, moveKey: 1, at: 5, checkout: { rootPath: worktree.path } }
  const marks = buildElsewhereMarks({
    view, snapshot: withWork, lens: 'agents',
    fileSystems: new Map([['f-login', 'auth']]), parents: new Map([['auth', 'platform'], ['payments', null], ['platform', null]]),
    cursors: [cursor],
  })
  const auth = marks.get('auth')
  assert.equal(auth.length, 1)
  assert.equal(auth[0].direct, true)
  assert.equal(auth[0].color, cursor.color)
  assert.equal(auth[0].rootId, 'wt-root')
  assert.equal(auth[0].activity, 'Claude editing login.ts')
  assert.match(auth[0].detail, /changes login\.ts/)
  assert.match(auth[0].detail, /adds new\.ts/)
  assert.match(marks.get('payments')[0].detail, /renamed to Billing on its map/)
  assert.equal(marks.get('platform')[0].direct, false, 'the system holding a changed one carries the quieter mark')
  // With nobody working there, the default lens draws nothing; "all" does.
  const quiet = { view, snapshot: withWork, fileSystems: new Map([['f-login', 'auth']]), parents: new Map(), cursors: [] }
  assert.equal(buildElsewhereMarks({ ...quiet, lens: 'agents' }).size, 0)
  assert.ok(buildElsewhereMarks({ ...quiet, lens: 'all' }).get('auth'))
  assert.equal(buildElsewhereMarks({ ...quiet, lens: 'off' }).size, 0)
  assert.equal(cursorCheckout(cursor, withWork.checkouts).rootId, 'wt-root')
})

test('merged, dismissed and gone branches mark nothing; clashes and gone branches are for the person', () => {
  const view = { enabled: true, live: 'main', root: 'main', branches: [
    summary({ branch: 'done', mergedInto: 'main', systems: ['a'] }),
    summary({ branch: 'aside', dismissed: true, systems: ['a'] }),
    summary({ branch: 'squashed', gone: true, systems: ['a'], renamed: { a: 'Core' } }),
  ], conflicts: [
    { into: 'main', from: 'squashed', subject: 'system', id: 'a', label: 'Orders', keys: ['s/a/name'], ours: 'named Base', theirs: 'named Core' },
    { into: 'feature', from: 'x', subject: 'file', id: 'b.ts', label: 'b.ts', keys: ['f/b.ts'], ours: 'in A', theirs: 'in B' },
  ] }
  assert.equal(buildElsewhereMarks({ view, snapshot: { ...snapshot, checkouts: [main] }, lens: 'all', fileSystems: new Map(), parents: new Map(), cursors: [] }).size, 0)
  assert.deepEqual(liveConflicts(view).map(conflict => conflict.from), ['squashed'])
  assert.deepEqual(goneBranches(view).map(branch => branch.branch), ['squashed'])
  assert.equal(mapChangeSummary(view.branches[2]), 'Renames a system to Core')
  assert.equal(mapChangeSummary(summary({ systems: ['a', 'b'], created: ['c'], files: 3 })), 'Changes 2 systems, adds 1 system, places 3 files differently')
})

test('the strip shows each conversation where it works, oldest first, and what it waits for', () => {
  const now = 1_000_000
  const sessions = buildStripSessions([
    { id: 'chat', title: 'Tidy the API', agent: 'ambio-chat', startedAt: 30, lastAt: now - 10, working: false, failed: false, unread: true, needs: 0 },
    { id: 'claude', title: 'Fix login', agent: 'claude-code', startedAt: 10, lastAt: now, working: true, failed: false, unread: false, needs: 2, rootPath: worktree.path },
    { id: 'old', title: 'Old', agent: 'codex', startedAt: 5, lastAt: now - STRIP_RECENT_MS - 1, working: false, failed: false, unread: false, needs: 0 },
    { id: 'codex', title: 'Docs', agent: 'codex', startedAt: 20, lastAt: now, working: true, failed: false, unread: false, needs: 0, rootPath: '/repo' },
  ], snapshot.checkouts, '/repo', now)
  assert.deepEqual(sessions.map(session => session.id), ['claude', 'codex', 'chat'], 'quiet old sessions leave; the rest keep their place')
  const [claude, codex, chat] = sessions
  assert.equal(claude.state, 'needs-you')
  assert.equal(claude.onFloor, false)
  assert.equal(claude.worktree, true)
  assert.equal(sessionPlace(claude), 'On fix-login, in its own worktree')
  assert.equal(sessionSentence(claude), 'Needs you: 2 requests waiting')
  assert.equal(codex.onFloor, true)
  assert.equal(sessionPlace(codex), 'On main')
  assert.equal(chat.state, 'unread')
  assert.equal(chat.rootId, 'main-root', 'a conversation in the project folder is on the primary checkout')
  assert.equal(sessionState({ needs: 0, working: false, failed: true, unread: true }), 'failed')
})

test("a team lead's square carries a dot per task, and says how many are working", () => {
  const now = 1_000_000
  const [lead] = buildStripSessions([{ id: 'lead', title: 'Plan login', agent: 'claude-code', startedAt: 1, lastAt: now, working: true, failed: false, unread: false, needs: 0,
    team: [{ agent: 'antigravity-cli', title: 'Build it', working: true }, { agent: 'codex', title: 'Review it', working: false }] }], snapshot.checkouts, '/repo', now)
  assert.equal(lead.team.length, 2)
  assert.equal(lead.team[0].working, true)
  assert.ok(lead.team[0].color && lead.team[0].agentName)
  assert.equal(sessionSentence(lead), 'Working. Team: 1 of 2 tasks working')
})

test('a long strip folds quiet sessions into +N, never one that needs the person', () => {
  const sessions = Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, state: index === 9 ? 'needs-you' : 'idle' }))
  const { shown, more } = visibleSessions(sessions, 7)
  assert.equal(shown.length, 7)
  assert.equal(more, 3)
  assert.ok(shown.some(session => session.id === 's9'))
  assert.deepEqual(visibleSessions(sessions.slice(0, 3), 7), { shown: sessions.slice(0, 3), more: 0 })
})

test('a square says what it is doing in a word, and its card only what matters', () => {
  assert.deepEqual(['working', 'unread', 'needs-you', 'failed', 'idle'].map(sessionStateWord), ['WORKING', 'READY', 'ASKING', 'ERROR', ''])
  assert.equal(shortDuration(42_000), '42s')
  assert.equal(shortDuration(3 * 60_000 + 5_000), '3m')
  assert.equal(shortDuration(65 * 60_000), '1h 5m')
  const base = { id: 's', title: 'Signup', agent: 'codex', agentName: 'Codex', color: '#000', needs: 0, startedAt: 0, lastAt: 0, worktree: false, onFloor: true, pinned: false }
  // Working: what it does now, and for how long.
  assert.deepEqual(sessionStatus({ ...base, state: 'working' }, 'reading routes.ts'), { text: 'Reading routes.ts', tone: 'working' })
  assert.equal(sessionTime({ ...base, state: 'working', turnStartedAt: 1000 }, 1000 + 95_000), '1m')
  // Waiting for the person: what it wants.
  assert.deepEqual(sessionStatus({ ...base, state: 'needs-you', needs: 1, asking: 'Run npm run migrate' }), { text: 'Waiting for you: Run npm run migrate', tone: 'alarm' })
  // Quiet or answered: no status line at all, just when it answered.
  assert.equal(sessionStatus({ ...base, state: 'idle' }), null)
  assert.equal(sessionStatus({ ...base, state: 'unread' }), null)
  assert.equal(sessionTime({ ...base, state: 'idle', replyAt: 1000 }, 1000 + 21 * 60_000), '21m ago')
  assert.equal(plainLine('**Signup** flows through `api.ts`:\n\n```ts\ncode\n```\n then [store](x.ts).', 200), 'Signup flows through api.ts: then store.')
  assert.equal(plainLine('a'.repeat(30), 10), 'aaaaaaaaa…')
})

test('the strip keeps live and recent sessions, and the person can pin, remove and bring one back', async () => {
  const { onStrip } = await import('./sessionStripModel.ts')
  const now = 10_000_000
  const quiet = { working: false, failed: false, unread: false, needs: 0, lastAt: now - STRIP_RECENT_MS - 1 }
  const recent = { ...quiet, lastAt: now - 60_000 }
  // On its own: anything live stays, a quiet one leaves 45 minutes after its last activity.
  assert.equal(onStrip({ ...quiet, working: true }, undefined, now), true)
  assert.equal(onStrip({ ...quiet, unread: true }, undefined, now), true)
  assert.equal(onStrip(recent, undefined, now), true)
  assert.equal(onStrip(quiet, undefined, now), false)
  // Pinned: always there, however old.
  assert.equal(onStrip(quiet, { rail: 'pinned', railAt: 1 }, now), true)
  // Removed: gone, even while working, until it does something new.
  assert.equal(onStrip({ ...recent, working: true }, { rail: 'hidden', railAt: now - 1000 }, now), false)
  assert.equal(onStrip({ ...recent, lastAt: now - 500, unread: true }, { rail: 'hidden', railAt: now - 1000 }, now), true)
  // Shown by hand: back for 45 minutes from then.
  assert.equal(onStrip(quiet, { rail: 'shown', railAt: now - 60_000 }, now), true)
  assert.equal(onStrip(quiet, { rail: 'shown', railAt: now - STRIP_RECENT_MS - 1 }, now), false)

  // Pinned squares come first, in the order they were pinned; pinned ones never fold into +N.
  const input = (id, startedAt) => ({ id, title: id, agent: 'codex', startedAt, lastAt: now, working: false, failed: false, unread: false, needs: 0 })
  const choices = { c: { rail: 'pinned', railAt: 5 }, b: { rail: 'pinned', railAt: 9 } }
  const sessions = buildStripSessions([input('a', 1), input('b', 2), input('c', 3), input('d', 4)], snapshot.checkouts, '/repo', now, id => choices[id])
  assert.deepEqual(sessions.map(session => [session.id, session.pinned]), [['c', true], ['b', true], ['a', false], ['d', false]])
  const many = buildStripSessions(Array.from({ length: 10 }, (_, i) => input(`s${i}`, i)), snapshot.checkouts, '/repo', now, id => id === 's9' ? { rail: 'pinned', railAt: 1 } : undefined)
  assert.ok(visibleSessions(many, 7).shown.some(session => session.id === 's9'))
})
