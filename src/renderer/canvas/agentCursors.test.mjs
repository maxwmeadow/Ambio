import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CURSOR_DONE_LINGER_MS, CURSOR_IDLE_FORGET_MS, CURSOR_RUNNING_STALE_MS, CURSOR_THINKING_AFTER_MS,
  agentIdentity, applyActionToCursors, applyStepToCursors, applyWaitingToCursors, cursorActivity, cursorName, nextCursorChangeIn, settleCursors,
} from './agentCursors.ts'
import { bubblePlacement, cursorAnchor, cursorSpring, edgePoint } from './agentCursorMotion.ts'
import { planCursors } from './agentCursorPlan.ts'
import { splitFlapFrames } from './nodes/splitFlap.ts'

const files = { '/repo/src/a.ts': { id: 'a' }, '/repo/src/b.ts': { id: 'b' }, '/repo/src/c.ts': { id: 'c' } }
const resolve = path => files[path]
const step = (fields) => ({ workspaceId: 'w', threadId: 't1', itemId: 'i', at: 0, agent: 'claude-code', targets: [{ path: '/repo/src/a.ts', operation: 'read' }], ...fields })

test('a file step puts the agent on the file it reads, named and coloured as that agent', () => {
  const cursors = applyStepToCursors({}, step(), resolve, 1, 100)
  const cursor = cursors['thread:t1']
  assert.equal(cursor.name, 'Claude')
  assert.equal(cursor.color, agentIdentity('claude-code').color)
  assert.deepEqual(cursor.targets, ['a'])
  assert.equal(cursorActivity(cursor), 'reading a.ts')
  assert.equal(cursor.moveKey, 1)
})

test('a burst reads as one move to every file; a re-read stays put', () => {
  let cursors = applyStepToCursors({}, step(), resolve, 1, 100)
  cursors = applyStepToCursors(cursors, step({ targets: ['a', 'b', 'c'].map(name => ({ path: `/repo/src/${name}.ts`, operation: 'read' })) }), resolve, 2, 200)
  assert.deepEqual(cursors['thread:t1'].targets, ['a', 'b', 'c'])
  assert.equal(cursorActivity(cursors['thread:t1']), 'reading 3 files')
  assert.equal(cursors['thread:t1'].moveKey, 2)
  const again = applyStepToCursors(cursors, step({ targets: ['a', 'b', 'c'].map(name => ({ path: `/repo/src/${name}.ts`, operation: 'read' })) }), resolve, 3, 300)
  assert.equal(again['thread:t1'].moveKey, 2, 'the same files are not a new place')
})

test('edits, additions and deletions say so; a file with no place on the map takes the cursor into the open', () => {
  let cursors = applyStepToCursors({}, step(), resolve, 1, 100)
  cursors = applyStepToCursors(cursors, step({ targets: [{ path: '/repo/src/new.ts', operation: 'add' }] }), resolve, 2, 200)
  assert.equal(cursorActivity(cursors['thread:t1']), 'adding new.ts')
  assert.deepEqual(cursors['thread:t1'].targets, ['off-map'], 'never parked on an unrelated file')
  cursors = applyStepToCursors(cursors, step({ targets: [{ path: '/repo/src/b.ts', operation: 'edit' }], phase: 'running' }), resolve, 3, 300)
  assert.equal(cursors['thread:t1'].verb, 'editing')
  assert.equal(cursors['thread:t1'].running, true)
})

test('a failed step moves nothing, and an ended turn says done then leaves', () => {
  let cursors = applyStepToCursors({}, step({ phase: 'running' }), resolve, 1, 100)
  const failed = applyStepToCursors(cursors, step({ phase: 'failed', targets: [{ path: '/repo/src/b.ts', operation: 'read' }] }), resolve, 2, 200)
  assert.deepEqual(failed['thread:t1'].targets, ['a'])
  assert.equal(failed['thread:t1'].running, false)
  assert.deepEqual(applyStepToCursors({}, step({ phase: 'failed' }), resolve, 1, 100), {}, 'nothing appears for a failure')
  cursors = applyStepToCursors(cursors, step({ ended: true, targets: [] }), resolve, 3, 300)
  assert.equal(cursorActivity(cursors['thread:t1']), 'done')
  assert.ok(settleCursors(cursors, 300 + CURSOR_DONE_LINGER_MS)['thread:t1'] === undefined)
})

test('a quiet agent is thinking; a silent one is let go; a stuck running step stops counting', () => {
  let cursors = applyStepToCursors({}, step(), resolve, 1, 0)
  assert.equal(settleCursors(cursors, CURSOR_THINKING_AFTER_MS - 1), cursors, 'unchanged until it is due')
  assert.equal(nextCursorChangeIn(cursors, 0), CURSOR_THINKING_AFTER_MS)
  cursors = settleCursors(cursors, CURSOR_THINKING_AFTER_MS)
  assert.equal(cursorActivity(cursors['thread:t1']), 'thinking')
  assert.equal(settleCursors(cursors, CURSOR_IDLE_FORGET_MS)['thread:t1'], undefined)
  const running = applyStepToCursors({}, step({ phase: 'running' }), resolve, 1, 0)
  assert.equal(settleCursors(running, CURSOR_THINKING_AFTER_MS)['thread:t1'].verb, 'reading', 'a long read is not thinking')
  assert.equal(settleCursors(running, CURSOR_RUNNING_STALE_MS)['thread:t1'].running, false)
})

test('two chats with one agent are told apart, and an MCP call joins the thread that made it', () => {
  let cursors = applyStepToCursors({}, step(), resolve, 1, 100)
  cursors = applyStepToCursors(cursors, step({ threadId: 't2' }), resolve, 2, 200)
  assert.equal(cursorName(cursors['thread:t1']), 'Claude')
  assert.equal(cursorName(cursors['thread:t2']), 'Claude 2')
  const action = { id: 1, workspaceId: 'w', ts: 0, agent: 'claude-code', tool: 'edit_systems', kind: 'write', summary: 'Renamed', targets: ['sys'], durationMs: 1, status: 'ok' }
  cursors = applyActionToCursors(cursors, action, id => id === 'sys' ? 'Pantry API' : undefined, 3, 300)
  assert.equal(cursorActivity(cursors['thread:t2']), 'updating Pantry API', 'the most recent thread of that agent')
  assert.equal(Object.keys(cursors).length, 2)
  const outside = applyActionToCursors({}, { ...action, agent: 'codex', sessionId: 's9' }, () => 'Pantry API', 1, 100)
  assert.equal(outside['mcp:s9'].name, 'Codex')
  assert.deepEqual(applyActionToCursors({}, { ...action, status: 'error' }, () => 'x', 1, 1), {}, 'a failed call shows nothing')
  const overview = applyActionToCursors({}, { ...action, kind: 'read', targets: Array.from({ length: 40 }, (_, i) => `n${i}`) }, () => 'x', 1, 1)
  assert.deepEqual(Object.values(overview)[0].targets, [], 'reading the whole map is not a place to stand')
})

test('unknown agents still get a readable name and a stable colour', () => {
  const one = agentIdentity('acme-agent')
  assert.equal(one.name, 'Acme')
  assert.equal(agentIdentity('acme-agent').color, one.color)
  assert.equal(agentIdentity(undefined).name, 'Agent')
  assert.equal(agentIdentity('ambio-chat').name, 'Ambio')
})

test('the cursor rests inside a file corner at a fixed screen distance, and between several files', () => {
  const rect = { x: 0, y: 0, width: 200, height: 100 }
  assert.deepEqual(cursorAnchor([rect], false, 1), { x: 180, y: 84 })
  assert.deepEqual(cursorAnchor([rect], false, 2), { x: 190, y: 92 })
  assert.deepEqual(cursorAnchor([rect], true, 1), { x: 100, y: 50 }, 'on a container standing in for a hidden file: its middle')
  assert.deepEqual(cursorAnchor([rect, { x: 200, y: 0, width: 200, height: 100 }], false, 1), { x: 200, y: 50 })
  assert.equal(cursorAnchor([], false, 1), null)
})

test('the spring settles, and a new target mid-flight keeps its speed', () => {
  const motion = { x: 0, y: 0, vx: 0, vy: 0 }
  let frames = 0
  while (!cursorSpring(motion, { x: 300, y: 0 }, 1 / 60, 1) && frames < 600) frames++
  assert.ok(frames > 25 && frames < 90, `settles in about 0.7 s, took ${frames} frames`)
  assert.deepEqual(motion, { x: 300, y: 0, vx: 0, vy: 0 })
  const flying = { x: 0, y: 0, vx: 0, vy: 0 }
  for (let i = 0; i < 10; i++) cursorSpring(flying, { x: 300, y: 0 }, 1 / 60, 1)
  const speed = flying.vx
  cursorSpring(flying, { x: 300, y: 300 }, 1 / 60, 1)
  assert.ok(flying.vx > speed * 0.8, 'it curves toward the new target instead of stopping')
  assert.ok(flying.vy > 0)
})

test('off screen it waits at the edge pointing the way', () => {
  assert.equal(edgePoint({ x: 400, y: 300 }, 800, 600), null)
  const right = edgePoint({ x: 2000, y: 300 }, 800, 600)
  assert.deepEqual(right.point, { x: 784, y: 300 })
  assert.equal(right.angle, 0)
  const above = edgePoint({ x: 400, y: -900 }, 800, 600)
  assert.equal(above.point.y, 16)
})

test('a hidden file is shown through the container you can see, with the path down to it', () => {
  const nodes = [
    { id: 'house', position: { x: 0, y: 0 }, style: { width: 400, height: 400 }, data: { name: 'Household' } },
    { id: 'alerts', parentId: 'house', position: { x: 10, y: 40 }, style: { width: 200, height: 120 }, data: { name: 'Pantry Alerts' } },
    { id: 'reminders', parentId: 'alerts', position: { x: 10, y: 30 }, style: { width: 100, height: 80, opacity: 0 }, data: { name: 'Pantry Reminders' } },
    { id: 'file', parentId: 'reminders', position: { x: 5, y: 5 }, style: { width: 50, height: 40, opacity: 0 }, data: { displayName: 'reminders.js' } },
    { id: 'routes', position: { x: 500, y: 0 }, style: { width: 120, height: 90 }, data: { displayName: 'routes.js' } },
  ]
  const cursor = { id: 'thread:t', targets: ['file'], subject: 'reminders.js' }
  const [plan] = planCursors({ [cursor.id]: cursor }, nodes, {})
  assert.deepEqual(plan.spots, [{ x: 10, y: 40, width: 200, height: 120 }])
  assert.deepEqual(plan.hidden, [{ containerId: 'alerts', crumbs: ['Pantry Alerts', 'Pantry Reminders'], name: 'reminders.js' }])
  assert.equal(plan.crossings.length, 2, 'it enters Household, then Pantry Alerts')
  const [visible] = planCursors({ v: { id: 'v', targets: ['routes'], subject: 'routes.js' } }, nodes, {})
  assert.deepEqual(visible.hidden, [])
  assert.deepEqual(visible.crossings, [])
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

test('an agent that calls MCP before its first file step keeps one cursor', () => {
  const action = { id: 1, workspaceId: 'w', ts: 0, agent: 'claude-code', tool: 'get_architecture', kind: 'read', summary: 'Overview', targets: ['sys'], durationMs: 1, status: 'ok', sessionId: 's1' }
  let cursors = applyActionToCursors({}, action, () => 'Pantry API', 1, 100)
  cursors = applyStepToCursors(cursors, step(), resolve, 2, 200)
  assert.deepEqual(Object.keys(cursors), ['thread:t1'])
  assert.equal(cursorName(cursors['thread:t1']), 'Claude')
  assert.deepEqual(cursors['thread:t1'].targets, ['a'])
  assert.equal(cursors['thread:t1'].moveKey, 2, 'it moves on from where the MCP call put it')
})

test('every file gets its own code skeleton and scan pace, the same each time', async () => {
  const { skeletonLines, scanPace } = await import('./agentCursorPlan.ts')
  const names = ['routes.js', 'routes.test.js', 'fileStore.js', 'fileStore.test.js', 'reminders.js', 'restock.js', 'seed.js', 'server.js']
  const shapes = names.map(name => JSON.stringify(skeletonLines(name)))
  assert.equal(new Set(shapes).size, names.length, 'no two files look alike')
  assert.deepEqual(skeletonLines('routes.js'), skeletonLines('routes.js'), 'a file always looks the same')
  for (const name of names) {
    const lines = skeletonLines(name)
    assert.ok(lines.length >= 4 && lines.length <= 6)
    for (const line of lines) assert.ok(line.width > 0 && line.indent + line.width <= 100, `${name} stays inside the card`)
  }
  assert.ok(new Set(names.map(name => scanPace(name)['--scan-pace'] + scanPace(name)['--scan-delay'])).size > names.length / 2, 'cards do not sweep in step')
})

test('a turn that only used Ambio ends its cursor too, and a call landing as it ends starts no new one', () => {
  const action = { id: 1, workspaceId: 'w', ts: 0, agent: 'codex', tool: 'get_architecture', kind: 'read', summary: 'Overview', targets: ['sys'], durationMs: 1, status: 'ok', sessionId: 's9' }
  let cursors = applyActionToCursors({}, action, () => 'Pantry API', 1, 100)
  assert.deepEqual(Object.keys(cursors), ['mcp:s9'])
  cursors = applyStepToCursors(cursors, step({ threadId: 't9', agent: 'codex', ended: true, targets: [] }), resolve, 2, 200)
  assert.equal(cursors['mcp:s9'].verb, 'done', 'the Ambio-only cursor is told the turn ended')
  assert.equal(settleCursors(cursors, 200 + CURSOR_DONE_LINGER_MS)['mcp:s9'], undefined, 'and leaves, rather than thinking for 45 s')
  const late = applyActionToCursors(cursors, { ...action, id: 2, sessionId: 's10' }, () => 'Pantry API', 3, 210)
  assert.deepEqual(Object.keys(late), ['mcp:s9'], 'a late call joins the ending, not a new cursor')
  // Another agent is untouched.
  const other = applyActionToCursors({}, { ...action, agent: 'claude-code' }, () => 'X', 4, 100)
  assert.equal(applyStepToCursors(other, step({ threadId: 't9', agent: 'codex', ended: true, targets: [] }), resolve, 5, 200)['mcp:s9'].verb, 'reading')
})

test('a thought says what the agent is on without moving it, and a new step replaces it', () => {
  let cursors = applyStepToCursors({}, step({ targets: [], thought: 'Planning the retry queue' }), resolve, 1, 100)
  assert.equal(cursors['thread:t1'].verb, 'thinking', 'a thought before any file waits at home, thinking')
  assert.deepEqual(cursors['thread:t1'].targets, [])
  assert.equal(cursors['thread:t1'].thought, 'Planning the retry queue')
  cursors = applyStepToCursors(cursors, step(), resolve, 2, 200)
  assert.deepEqual(cursors['thread:t1'].targets, ['a'])
  assert.equal(cursors['thread:t1'].thought, undefined)
  cursors = applyStepToCursors(cursors, step({ targets: [], thought: 'Running npx tsx --test' }), resolve, 3, 300)
  assert.equal(cursors['thread:t1'].thought, 'Running npx tsx --test')
  assert.deepEqual(cursors['thread:t1'].targets, ['a'], 'a thought moves nothing')
  assert.equal(cursors['thread:t1'].moveKey, 2)
})

test('an Ambio call says one phrase, using its own summary when its target is gone', () => {
  const action = { id: 1, workspaceId: 'w', ts: 0, agent: 'codex', tool: 'edit_systems', kind: 'write', summary: 'Deleted a system', targets: ['gone'], durationMs: 1, status: 'ok' }
  const gone = applyActionToCursors({}, action, () => undefined, 1, 100)
  assert.equal(cursorActivity(Object.values(gone)[0]), 'deleted a system')
  const map = applyActionToCursors({}, { ...action, targets: [] }, () => undefined, 1, 100)
  assert.equal(cursorActivity(Object.values(map)[0]), 'updating the map')
  const named = applyActionToCursors({}, action, () => 'Durable Storage', 1, 100)
  assert.equal(cursorActivity(Object.values(named)[0]), 'updating Durable Storage')
})

test('a file being created takes the cursor to where it will appear, and onto it once the map has it', async () => {
  const { nearAgentTarget } = await import('./agentFileActivity.ts')
  const { resolvePendingCursors } = await import('./agentCursors.ts')
  const files = [
    { id: 'logger', path: '/repo/src/observability/logger.ts', relPath: 'src/observability/logger.ts', systemId: 'sys_obs' },
    { id: 'api', path: '/repo/src/api/api.ts', relPath: 'src/api/api.ts', systemId: 'sys_api' },
  ]
  assert.equal(nearAgentTarget(files, '/repo/src/observability/metrics.ts'), 'sys_obs', 'its folder\'s system')
  assert.equal(nearAgentTarget(files, '/repo/src/observability/health/checks.ts'), 'sys_obs', 'the nearest folder above with files')
  assert.equal(nearAgentTarget(files, '/wt/src/api/rate.ts', '/wt'), 'sys_api', 'by its place in a worktree')
  assert.equal(nearAgentTarget(files, '/elsewhere/new.ts'), undefined)
  const create = step({ targets: [{ path: '/repo/src/observability/metrics.ts', operation: 'add' }] })
  let cursors = applyStepToCursors({}, create, () => undefined, 1, 100, path => nearAgentTarget(files, path))
  assert.deepEqual(cursors['thread:t1'].targets, ['sys_obs'])
  assert.deepEqual(cursors['thread:t1'].pending.paths, ['/repo/src/observability/metrics.ts'])
  // Indexed: it moves onto the new file.
  cursors = resolvePendingCursors(cursors, path => path.endsWith('metrics.ts') ? 'metrics' : undefined, 2)
  assert.deepEqual(cursors['thread:t1'].targets, ['metrics'])
  assert.equal(cursors['thread:t1'].moveKey, 2)
  assert.equal(cursors['thread:t1'].pending, undefined)
})

test('a thought bubble floats to a clear side of its cursor and keeps it while clear', () => {
  const view = { width: 800, height: 600 }
  const size = { width: 200, height: 30 }
  // Open map: right and below, close in.
  const open = bubblePlacement({ x: 300, y: 300 }, size, view, [])
  assert.equal(open.side, 0)
  assert.ok(open.x > 0 && open.y > 0)
  // Another bubble there: it goes another way rather than moving the cursor.
  const other = { x: 300 + open.x, y: 300 + open.y, width: 200, height: 30 }
  const moved = bubblePlacement({ x: 300, y: 300 }, size, view, [other])
  assert.notEqual(moved.side, 0)
  const box = { x: 300 + moved.x, y: 300 + moved.y }
  assert.ok(box.x + 200 <= other.x - 6 || box.x >= other.x + 206 || box.y + 30 <= other.y - 6 || box.y >= other.y + 36)
  // Near the right edge it stays inside the view.
  const edge = bubblePlacement({ x: 780, y: 300 }, size, view, [])
  assert.ok(780 + edge.x >= 8 && 780 + edge.x + 200 <= 792)
  // Its old side wins while it is still clear at the same reach.
  assert.equal(bubblePlacement({ x: 300, y: 300 }, size, view, [], 1).side, 1)
})

test('a cursor stays for as long as its turn runs, however quiet the agent is', () => {
  const working = new Set(['thread:t1'])
  let cursors = settleCursors(applyStepToCursors({}, step(), resolve, 1, 0), CURSOR_THINKING_AFTER_MS, working)
  assert.equal(cursors['thread:t1'].verb, 'thinking')
  const later = CURSOR_IDLE_FORGET_MS * 4
  assert.equal(settleCursors(cursors, later, working), cursors, 'two minutes of thought is not the end of the turn')
  assert.equal(nextCursorChangeIn(cursors, later, working), CURSOR_IDLE_FORGET_MS, 'looked at again later, never in a busy loop')
  assert.equal(settleCursors(cursors, later)['thread:t1'], undefined, 'one nobody says is working is let go')
})

test('an agent waiting for an answer keeps its cursor, and leaves or goes on once it has one', () => {
  const ask = [{ threadId: 't1', client: 'claude-code' }]
  const none = new Set(), working = new Set(['thread:t1'])
  // One with nowhere to be yet gets a cursor to ask from.
  let cursors = applyWaitingToCursors({}, ask, working, 1, 0)
  assert.equal(cursorActivity(cursors['thread:t1']), 'needs you')
  assert.equal(applyWaitingToCursors(cursors, ask, working, 2, 10), cursors)
  assert.equal(settleCursors(cursors, CURSOR_IDLE_FORGET_MS * 10, none), cursors)
  // Its turn ending does not take the question away.
  cursors = applyStepToCursors(cursors, step({ targets: [], ended: true }), resolve, 2, 100)
  assert.notEqual(cursors['thread:t1'].verb, 'done')
  assert.equal(applyWaitingToCursors(cursors, [], none, 3, 200)['thread:t1'].verb, 'done')
  const on = applyWaitingToCursors(cursors, [], working, 3, 200)['thread:t1']
  assert.equal(on.asking, undefined)
  assert.equal(on.verb, 'thinking')
})

test('a cursor whose turn is known to be over leaves soon, even if nothing said it ended', () => {
  const cursors = applyActionToCursors({}, { id: 1, agent: 'claude-code', kind: 'write', status: 'ok', summary: 'x', targets: [], threadId: 't' }, () => undefined, 1, 0)
  const over = new Set(['thread:t'])
  assert.ok(nextCursorChangeIn(cursors, 3990, new Set(), over) <= 10)
  const done = settleCursors(cursors, 4000, new Set(), over)
  assert.equal(done['thread:t'].verb, 'done')
  assert.deepEqual(settleCursors(done, 6400, new Set(), over), {})
  // Still working or asking: it stays.
  assert.notEqual(settleCursors(cursors, 4000, over, new Set())['thread:t'].verb, 'done')
})
