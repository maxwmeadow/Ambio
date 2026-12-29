import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CURSOR_DONE_LINGER_MS, CURSOR_IDLE_FORGET_MS, CURSOR_OVER_MS, CURSOR_THINKING_AFTER_MS, actionCursorId, actionWork, agentIdentity,
  applyWaitingToCursors, arriveAt, beginCursor, countChanges, countWords, cursorActivity, cursorName, cursorWords, endCursor, nextCursorChangeIn,
  resolvePendingCursors, settleCursors, stepFinished, stepStarted, thinkingCursor,
} from './agentCursors.ts'
import { stopFor } from './agentStops.ts'
import { thinkingSince } from '../../shared/turnPresentation.ts'
import { closedSystems, edgeLabel, edgeOf, flightEase, labelRect, labelSide, planCursors, pointerSpot } from './agentCursorPlan.ts'
import { splitFlapFrames } from './nodes/splitFlap.ts'

const system = (id, name, parentId = null) => ({ id, name, parentId })
const file = (id, relPath, systemId) => ({ id, relPath, path: `/repo/${relPath}`, systemId })
const map = {
  systems: [system('api', 'API'), system('auth', 'Sign In', 'api'), system('jobs', 'Jobs')],
  files: [file('a', 'src/api/routes.ts', 'api'), file('b', 'src/api/auth/login.ts', 'auth'), file('c', 'src/api/auth/token.ts', 'auth'),
    file('d', 'src/jobs/queue.ts', 'jobs'), file('e', 'src/jobs/mailer.ts', 'jobs'), file('u', 'scripts/loose.ts', null),
    ...Array.from({ length: 6 }, (_, i) => file(`x${i}`, `web/page${i}.ts`, 'web'))],
  infraNodes: [{ id: 'db', name: 'Orders database' }],
}
const read = (...paths) => ({ files: paths.map(path => ({ path, operation: 'read' })), does: [] })
const write = (...paths) => ({ files: paths.map(path => ({ path, operation: 'write' })), does: [] })
const does = (...kinds) => ({ files: [], does: kinds })
const stop = (...works) => stopFor(works.map(work => ({ work, rootPath: '/repo' })), map)
const said = found => found && cursorWords({ ...found })
const T = 'thread:t'
const at = (work, more = {}) => arriveAt(beginCursor({}, T, { agent: 'claude-code' }, 0), T, stop(work), more, 100)

test('a pointer that began before its agent was known takes its name, and keeps its place', () => {
  const early = beginCursor({}, T, { place: 'jobs' }, 0)
  assert.equal(early[T].name, 'Agent')
  const named = beginCursor(early, T, { agent: 'codex', checkout: { rootPath: '/w' } }, 5)
  assert.deepEqual([named[T].agent, named[T].ordinal, named[T].targets, named[T].checkout, named[T].since], ['codex', 1, ['jobs'], { rootPath: '/w' }, 0])
  assert.equal(beginCursor(named, T, { agent: 'claude-code', checkout: { rootPath: '/other' } }, 9), named, 'known once is known')
})

test('one file is the stop itself; several are the system that holds them', () => {
  assert.deepEqual([stop(read('src/api/routes.ts')).place, said(stop(read('/repo/src/api/routes.ts')))], ['a', 'Reading routes.ts'])
  const two = stop(read('src/api/auth/login.ts', 'src/api/auth/token.ts'))
  assert.deepEqual([two.place, said(two), two.files], ['auth', 'Reading 2 files', ['login.ts', 'token.ts']])
  assert.equal(stop(read('src/api/routes.ts', 'src/api/auth/token.ts')).place, 'api')
  const apart = stop(read('src/api/routes.ts', 'src/api/auth/token.ts', 'src/jobs/queue.ts'))
  assert.deepEqual([apart.place, said(apart)], ['api', 'Reading 3 files in 2 systems'], 'where most of it is')
})

test('an agent working in a copy of the project is where the same files are on the map', () => {
  // As Antigravity names them: the home folder is written `~`.
  for (const path of ['~/AppData/Local/Temp/copy/src/jobs/queue.ts', '~\\copy\\src\\jobs\\queue.ts', 'C:/Temp/copy/src/jobs/queue.ts', '/tmp/copy/src/jobs/queue.ts']) {
    assert.deepEqual([stop(read(path)).place, said(stop(read(path)))], ['d', 'Reading queue.ts'], path)
    assert.equal(stop(write(path)).place, 'd', path)
  }
  // A file only the copy has is named without a place, and so is an edit to it.
  assert.deepEqual([stop(read('~/copy/notes.md')).place, said(stop(read('~/copy/notes.md')))], [undefined, 'Reading notes.md'])
  const outside = stop(write('~/copy/notes.md'))
  assert.deepEqual([outside.place, said(outside), outside.changes, outside.pending], [undefined, 'Editing notes.md', [], undefined])
  assert.equal(said(stop({ files: [{ path: '/tmp/out.log', operation: 'write' }], does: ['tests'] })), 'Running tests')
})

test('a change says so over anything read beside it', () => {
  const both = stop(read('src/api/routes.ts'), write('src/jobs/queue.ts'))
  assert.deepEqual([both.place, said(both), both.changes], ['d', 'Editing queue.ts', ['src/jobs/queue.ts']])
})

test('a file being made goes where it will land, then onto it', () => {
  const made = stop(write('src/api/auth/session.ts'))
  assert.deepEqual([made.place, said(made), made.pending.paths], ['auth', 'Adding session.ts', ['src/api/auth/session.ts']])
  let cursors = arriveAt(beginCursor({}, T, { agent: 'codex' }, 0), T, made, {}, 0)
  const grown = { ...map, files: [...map.files, file('n', 'src/api/auth/session.ts', 'auth')] }
  const again = pending => stopFor([{ rootPath: pending.rootPath, work: write(...pending.paths) }], grown)
  cursors = resolvePendingCursors(cursors, again, 10)
  assert.deepEqual(cursors[T].targets, ['n'])
  assert.equal(cursors[T].pending, undefined)
})

test('what a script names is only a place when the project has it', () => {
  assert.equal(stop({ files: [{ path: '1,20p', operation: 'read' }], does: ['run'] }).lead, 'Running a command')
  const tail = { files: [{ path: 'auth/token.ts', operation: 'read', loose: true }], does: ['run'] }
  assert.equal(stop(tail).place, 'c')
  assert.deepEqual(stop({ files: [{ path: 'new.ts', operation: 'write', loose: true }], does: ['run'] }).changes, [], 'never a guess')
})

test('a folder or a pattern is looked through where it is; the whole project is no place', () => {
  assert.deepEqual([stop({ files: [{ path: 'src/jobs/', operation: 'look' }], does: ['search'] })].map(s => [s.place, said(s)]), [['jobs', 'Searching Jobs']])
  assert.equal(stop({ files: [{ path: 'src/jobs/*.ts', operation: 'look' }], does: ['search'] }).place, 'jobs')
  const all = stop({ files: [{ path: 'src', operation: 'look' }, { path: 'web', operation: 'look' }], does: ['search'] })
  assert.deepEqual([all.place, said(all)], [undefined, 'Searching the project'])
})

test('a file with no system on the map is named without moving anything', () => {
  const loose = stop(read('scripts/loose.ts'))
  assert.deepEqual([loose.place, said(loose)], [undefined, 'Reading loose.ts'])
  assert.deepEqual([stop(read('notes/plan.md')).place, said(stop(read('notes/plan.md')))], [undefined, 'Reading plan.md'])
})

test('map calls name what they touch', () => {
  assert.deepEqual([stop({ ...does('map-write'), nodes: ['jobs'] })].map(s => [s.place, said(s)]), [['jobs', 'Updating Jobs']])
  assert.deepEqual([stop({ ...does('map'), nodes: ['db'] })].map(s => [s.place, said(s)]), [['db', 'Reading Orders database']])
  assert.deepEqual([stop({ ...does('map'), nodes: ['api', 'auth'] })].map(s => [s.place, said(s)]), [['api', 'Reading the map']])
  assert.equal(said(stop({ ...does('map-write'), nodes: ['gone'] })), 'Updating the map')
  assert.equal(actionWork({ kind: 'read', status: 'error', targets: ['api'] }), undefined)
  assert.equal(actionWork({ kind: 'read', status: 'ok', targets: Array.from({ length: 20 }, (_, i) => `s${i}`) }).nodes, undefined)
})

test('work that is not a place stays where it was', () => {
  let cursors = at(write('src/jobs/queue.ts'))
  const { moveKey } = cursors[T]
  cursors = arriveAt(cursors, T, stop(does('tests')), {}, 200)
  assert.deepEqual([cursors[T].targets, cursorActivity(cursors[T]), cursors[T].moveKey], [['d'], 'running tests', moveKey])
  assert.equal(stop({ files: [], does: ['app'], label: 'Unity' }).lead, 'Working in Unity')
  assert.equal(stop({ files: [], does: [] }), undefined)
})

test('its thinking is timed from the last thing it finished or said, as its conversation times it', () => {
  const events = [{ kind: 'thinking', at: 8000 }, { kind: 'thinking', at: 12000 }]
  let cursors = beginCursor({}, T, { agent: 'codex' }, 0)
  assert.equal(cursors[T].heard, undefined, 'nothing heard yet')
  for (const { at } of events) cursors = thinkingCursor(cursors, T, at + 40, { at })
  assert.deepEqual([cursors[T].since, thinkingSince(events)], [8000, 8000], 'from its first sign of life; more thinking goes on')
  cursors = stepStarted(cursors, T, 'i', { work: read('src/api/routes.ts') }, 20000)
  cursors = arriveAt(cursors, T, stop(read('src/api/routes.ts')), { items: ['i'] }, 20900)
  cursors = stepFinished(cursors, T, 'i', 21040, 21000)
  cursors = settleCursors(cursors, 60000, new Set([T]))
  assert.deepEqual([cursors[T].since, thinkingSince([...events, { kind: 'tool', at: 21000 }])], [21000, 21000])
  cursors = thinkingCursor(cursors, T, 70050, { at: 70000, said: true })
  assert.deepEqual([cursors[T].since, thinkingSince([...events, { kind: 'tool', at: 21000 }, { kind: 'text', at: 70000 }])], [70000, 70000])
})

test('a conversation keeps one pointer from its start to its end', () => {
  let cursors = beginCursor({}, T, { agent: 'claude-code', place: 'jobs' }, 0)
  assert.deepEqual([cursors[T].targets, cursorWords(cursors[T])], [['jobs'], 'Starting'], 'where it last was')
  assert.equal(beginCursor(cursors, T, { agent: 'claude-code' }, 5), cursors)
  cursors = thinkingCursor(cursors, T, 50)
  assert.equal(cursorWords(cursors[T]), 'Thinking')
  cursors = stepStarted(cursors, T, 'i', { work: read('src/api/routes.ts') }, 100)
  cursors = arriveAt(cursors, T, stop(read('src/api/routes.ts')), { items: ['i'] }, 100)
  const running = new Set([T])
  assert.equal(settleCursors(cursors, 1e9, running), cursors, 'however long one step runs')
  cursors = stepFinished(cursors, T, 'i', 1000)
  assert.equal(nextCursorChangeIn(cursors, 1000, running), CURSOR_THINKING_AFTER_MS)
  cursors = settleCursors(cursors, 1000 + CURSOR_THINKING_AFTER_MS, running)
  assert.deepEqual([cursorWords(cursors[T]), cursors[T].targets], ['Thinking', ['a']], 'it thinks where it was')
  assert.equal(settleCursors(cursors, 1e9, running), cursors, 'however long it thinks')
  cursors = endCursor(cursors, T, 'completed', 2000)
  assert.equal(cursorWords(cursors[T]), 'Done')
  assert.equal(thinkingCursor(cursors, T, 2100), cursors, 'a late word does not bring it back')
  assert.deepEqual(settleCursors(cursors, 2000 + CURSOR_DONE_LINGER_MS, running), {})
})

test('how a turn ended is said plainly', () => {
  const end = how => cursorWords(endCursor(at(write('src/jobs/queue.ts')), T, how, 200)[T])
  assert.equal(end('completed'), 'Done, 1 file changed')
  assert.equal(end('stopped'), 'Stopped')
  assert.equal(end('failed'), 'Stopped by an error')
  assert.equal(end('limit'), 'Stopped by a usage limit')
})

test('lines changed are the ones Git found, and correct what a command only might have changed', () => {
  let cursors = at(write('src/jobs/queue.ts', 'src/jobs/mailer.ts'), { items: ['i'] })
  cursors = countChanges(cursors, T, 'i', [{ path: 'src/jobs/queue.ts', added: 24, removed: 6 }])
  assert.equal(countWords(cursors[T].counts), '+24 \u22126')
  assert.equal(cursorWords(endCursor(cursors, T, 'completed', 200)[T]), 'Done, 1 file changed')
  assert.equal(countWords([]), '')
})

test('something left running is what it is doing again once the rest is quiet', () => {
  let cursors = stepStarted(at(does('tests'), { items: ['test'] }), T, 'test', { work: does('tests') }, 100)
  cursors = arriveAt(stepStarted(cursors, T, 'look', { work: read('src/api/routes.ts') }, 200), T, stop(read('src/api/routes.ts')), { items: ['look'] }, 200)
  cursors = stepFinished(cursors, T, 'look', 300)
  cursors = settleCursors(cursors, 300 + CURSOR_THINKING_AFTER_MS, new Set([T]), undefined, running => stopFor(running, map))
  assert.deepEqual([cursorWords(cursors[T]), cursors[T].saying], ['Running tests', ['test']])
})

test('an agent nobody can see end is let go, and one whose turn is known to be over says so', () => {
  let cursors = settleCursors(at(read('src/api/routes.ts')), 1e4)
  assert.deepEqual(settleCursors(cursors, 1e4 + CURSOR_IDLE_FORGET_MS), {})
  cursors = stepStarted(cursors, T, 'stuck', { work: does('run') }, 1e4)
  cursors = settleCursors(cursors, 1e4 + CURSOR_OVER_MS, undefined, new Set([T]))
  assert.equal(cursorWords(cursors[T]), 'Done', 'a step that never reported finishing does not keep it')
})

test('two chats with one agent are told apart, and a map call joins the one that made it', () => {
  let cursors = beginCursor({}, 'thread:one', { agent: 'claude-code' }, 0)
  cursors = beginCursor(cursors, 'thread:two', { agent: 'claude-code' }, 10)
  assert.deepEqual(Object.values(cursors).map(cursorName), ['Claude', 'Claude 2'])
  const call = more => actionCursorId(cursors, { agent: 'claude-code', sessionId: 's', ...more })
  assert.equal(call({ threadId: 'one' }), 'thread:one')
  assert.equal(call({}), 'thread:two', 'the one active last')
  cursors = stepStarted(cursors, 'thread:one', 'm', { work: does('map') }, 5)
  assert.equal(call({}), 'thread:one', 'the one calling Ambio now')
  assert.equal(actionCursorId(cursors, { agent: 'codex', sessionId: 's' }), 'mcp:s', 'an agent with no conversation here')
  assert.equal(actionCursorId({}, { agent: 'ambio-chat', sessionId: 's' }), undefined)
})

test('an agent waiting for an answer keeps its pointer, and leaves or goes on once it has one', () => {
  let cursors = applyWaitingToCursors(at(write('src/jobs/queue.ts')), [{ threadId: 't', client: 'claude-code' }], new Set([T]), 200)
  assert.deepEqual([cursorWords(cursors[T]), cursors[T].targets], ['Needs you', ['d']])
  assert.equal(settleCursors(cursors, 1e9), cursors)
  assert.equal(cursorWords(applyWaitingToCursors(cursors, [], new Set([T]), 300)[T]), 'Thinking')
  assert.equal(cursorWords(applyWaitingToCursors(cursors, [], new Set(), 300)[T]), 'Done, 1 file changed')
  assert.equal(Object.keys(applyWaitingToCursors({}, [{ threadId: 'n', client: 'codex' }], new Set(), 0)).length, 1)
})

test('unknown agents still get a readable name and a stable colour', () => {
  const one = agentIdentity('acme-agent')
  assert.equal(one.name, 'Acme')
  assert.equal(agentIdentity('acme-agent').color, one.color)
  assert.equal(agentIdentity(undefined).name, 'Agent')
  assert.equal(agentIdentity('ambio-chat').name, 'Ambio')
})

test('a rename turns every letter over and lands on the new name', () => {
  const frames = splitFlapFrames('Pantry API', 'Kitchen API')
  const landed = []
  for (const frame of [...frames].sort((a, b) => a.at - b.at)) landed[frame.index] = frame.char
  assert.equal(landed.join(''), 'Kitchen API')
  assert.ok(Math.max(...frames.map(frame => frame.at)) <= 1000, 'a long name turns over just as quickly')
  const shorter = splitFlapFrames('Household Inventory', 'Home')
  const end = []
  for (const frame of [...shorter].sort((a, b) => a.at - b.at)) end[frame.index] = frame.char
  assert.equal(end.join(''), 'Home')
})

const node = (id, type, x, y, width, height, more = {}) => ({ id, type, position: { x, y }, style: { width, height }, data: {}, ...more })
const rect = (x, y, width, height) => ({ x, y, width, height })

test('a pointer rests on its file, or on the closed system that hides it, off the name', () => {
  const nodes = [node('api', 'system', 0, 0, 400, 300), node('a', 'file', 40, 60, 100, 50, { parentId: 'api' })]
  const cursors = at(read('src/api/routes.ts'))
  const open = planCursors(cursors, nodes, {})
  assert.deepEqual(open.plans[0].at, { x: 110, y: 91 })
  assert.equal(open.plans[0].shownWidth, 100)
  assert.deepEqual(open.closed, [])
  const shut = planCursors(cursors, [nodes[0], { ...nodes[1], hidden: true }], {})
  assert.equal(shut.closed.length, 1)
  assert.equal(shut.plans[0].shownWidth, undefined)
  assert.ok(Math.abs(shut.plans[0].at.y - 150) > 60, 'not on the system\'s own name')
  assert.equal(planCursors(cursors, [], {}).plans[0].at, null, 'nothing drawn yet')
  assert.equal(closedSystems([node('db', 'infra', 0, 0, 10, 10)], new Map([['db', rect(0, 0, 10, 10)]]), {}).length, 0)
  assert.equal(pointerSpot(rect(0, 0, 100, 100), false).at.y, 74)
})

test('a label takes a side inside the map that covers nothing, and keeps it', () => {
  const view = { width: 1000, height: 700 }, size = { width: 160, height: 26 }, clear = { view, labels: [], chrome: [], names: [] }
  assert.equal(labelSide({ x: 300, y: 300 }, size, clear, 'below'), 'right')
  assert.equal(labelSide({ x: 950, y: 300 }, size, clear, 'below'), 'left')
  assert.equal(labelSide({ x: 300, y: 690 }, size, clear, 'below'), 'right-up')
  const taken = { ...clear, labels: [labelRect({ x: 300, y: 300 }, size, 'right')] }
  assert.equal(labelSide({ x: 300, y: 300 }, size, taken, 'below'), 'right-up')
  assert.equal(labelSide({ x: 300, y: 300 }, size, clear, 'below', 'right-up'), 'right', 'back where it would rather be')
  assert.equal(labelSide({ x: 300, y: 300 }, size, clear, 'beside'), 'left-up')
})

test('off screen it waits at that edge, clear of what is there', () => {
  const view = { width: 1000, height: 700 }, size = { width: 160, height: 26 }
  assert.equal(edgeOf({ x: 500, y: 300 }, view), undefined)
  assert.equal(edgeOf({ x: 1400, y: 300 }, view), 'right')
  const label = edgeLabel({ x: 1400, y: 300 }, 'right', size, view, [])
  assert.deepEqual([label.x, label.y], [828, 287])
  const moved = edgeLabel({ x: 1400, y: 300 }, 'right', size, view, [label])
  assert.ok(Math.abs(moved.y - label.y) >= 26 && moved.x === label.x)
})

test('a flight leaves quickly and lands softly', () => {
  assert.deepEqual([flightEase(0), flightEase(1)], [0, 1])
  assert.ok(flightEase(0.5) > 0.7)
  for (let t = 0.1; t <= 1; t += 0.1) assert.ok(flightEase(t) >= flightEase(t - 0.1))
})
