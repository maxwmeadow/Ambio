import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

// The window can be covered or minimised, which all but stops its timers.
const page = new EventTarget()
page.visibilityState = 'visible'
globalThis.document = page
globalThis.window = globalThis
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 })
const { useGraphStore, placeAction } = await import('./graphStore.ts')
const { useAgentSessionStore } = await import('./agentSessionStore.ts')

const show = visible => { page.visibilityState = visible ? 'visible' : 'hidden'; page.dispatchEvent(new Event('visibilitychange')) }
const pass = ms => { for (let spent = 0; spent < ms; spent += 50) mock.timers.tick(50) }
const cursors = () => Object.values(useGraphStore.getState().agentCursors)
const system = (id, name, parentId = null) => ({ id, name, parentId })
const { cursorWords } = await import('../canvas/agentCursors.ts')
const store = () => useGraphStore.getState()
const act = (target, more = {}) => store().applyAgentAction({ id: ++count, agent: 'claude-code', kind: 'write', status: 'ok', summary: 'x', targets: [`s${target}`], ...more })
const step = (itemId, more = {}) => store().applyAgentFileStep({ workspaceId: 'w', threadId: 't', agent: 'claude-code', itemId, at: Date.now(), targets: [], ...more })
const read = (itemId, path, phase = 'running') => step(itemId, { ...(phase === 'done' ? {} : { phase }), work: { files: [{ path, operation: 'read' }], does: [] } })
const end = (outcome, threadId = 't') => step('end', { ended: true, outcome, threadId })
const working = (...ids) => useAgentSessionStore.setState({ sessions: ids.map(id => ({ id, title: id, agent: 'claude-code', working: true })) })
const words = () => cursors().map(cursor => `${cursorWords(cursor)} @${cursor.targets.join()}`)
let count = 0
const start = () => {
  show(true)
  pass(120000)
  useAgentSessionStore.setState({ sessions: [], workspaceId: '' })
  useGraphStore.setState({ currentProject: null })
  useGraphStore.setState({ currentProject: { id: 'w' }, systems: Array.from({ length: 30 }, (_, i) => system(`s${i}`, `S${i}`)),
    files: Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, relPath: `src/${i}.ts`, path: `/r/src/${i}.ts`, systemId: `s${i}` })), agentCursors: {}, agentActions: [] })
}
// Nothing is drawn here, so a pointer lands once the map has been dark for a while.
const LAND = 5000

test('a conversation has its pointer from the moment it works, before it touches anything', () => {
  start()
  working('t')
  assert.deepEqual(words(), ['Starting @'])
  pass(21000)
  assert.deepEqual(words(), ['Thinking @'])
  pass(600000)
  assert.equal(cursors().length, 1, 'however long it thinks')
})

test('steps of one reply are one stop, and what starts meanwhile is gathered into the next', () => {
  start()
  read('a', 'src/1.ts'); read('b', 'src/1.ts')
  pass(200)
  assert.deepEqual(words(), ['Reading 1.ts @f1'])
  for (let i = 2; i < 12; i++) { read(`c${i}`, 'src/3.ts'); read(`c${i}`, 'src/3.ts', 'done') }
  pass(300)
  assert.deepEqual(words(), ['Reading 1.ts @f1'], 'still where it can be read')
  pass(LAND)
  assert.equal(cursors()[0].targets[0], 'f3', 'one stop later it has caught up')
})

test('an agent whose calls name a message instead of its conversation still has one pointer', () => {
  // The second Claude (Max, 2026-12-28): its map calls belonged to a conversation nobody knew.
  start()
  working('t')
  for (let i = 0; i < 5; i++) { act(i, { threadId: 'message-2', sessionId: 'x' }); pass(400) }
  act(6, { sessionId: 'x' })
  pass(LAND * 2)
  assert.equal(cursors().length, 1)
  assert.equal(cursors()[0].id, 'thread:t')
  end()
  useAgentSessionStore.setState({ sessions: [{ id: 't', title: 't', working: false }] })
  act(7, { threadId: 'message-2', sessionId: 'x' })
  pass(LAND + 3500)
  assert.deepEqual(cursors(), [], 'and it leaves when the turn ends')
})

test('a turn that ends says how, whatever was still to show, and leaves', () => {
  start()
  for (let i = 0; i < 26; i++) act(i, { threadId: 't' })
  end('limit')
  assert.equal(store().agentActions.length, 26, 'the log never waits')
  pass(LAND + 1000)
  assert.match(words()[0], /^Stopped by a usage limit/)
  pass(4000)
  assert.deepEqual(cursors(), [])
})

test('a late word from a finished turn does not bring its pointer back; its next turn does', () => {
  start()
  working('t')
  read('a', 'src/1.ts'); pass(200)
  end(); pass(LAND + 4000)
  assert.deepEqual(cursors(), [])
  read('a', 'src/1.ts', 'done'); act(4, { threadId: 't' })
  useAgentSessionStore.setState({ sessions: [...useAgentSessionStore.getState().sessions] })
  pass(200)
  assert.deepEqual(cursors(), [])
  useAgentSessionStore.setState({ sessions: [{ id: 't', title: 't', working: false }] })
  working('t')
  assert.deepEqual(words(), ['Starting @f1'], 'where it last was')
})

test('work done while the window is hidden is not acted out when it comes back', () => {
  start()
  show(false)
  for (let i = 0; i < 26; i++) act(i, { threadId: 't' })
  assert.equal(cursors()[0].targets[0], 's25', 'nothing waits on a timer that hardly runs')
  end()
  assert.equal(cursors()[0].verb, 'done')
  mock.timers.setTime(Date.now() + 60000)
  show(true)
  pass(100)
  assert.deepEqual(cursors(), [])
})

test('hiding the window midway shows what still waited', () => {
  start()
  act(1, { threadId: 't' }); pass(200); act(2, { threadId: 't' })
  assert.equal(cursors()[0].targets[0], 's1')
  show(false)
  assert.equal(cursors()[0].targets[0], 's2')
})

test('an agent outside Ambio leaves by itself once it goes quiet', () => {
  start()
  act(1, { sessionId: 'x' })
  pass(LAND)
  assert.equal(cursors()[0].id, 'mcp:x')
  pass(60000)
  assert.deepEqual(cursors(), [])
})

test('a conversation with no turn running has no pointer for long, even if nothing said it ended', () => {
  start()
  working('t')
  step('a', { thinking: true })
  pass(100000)
  assert.equal(cursors().length, 1)
  useAgentSessionStore.setState({ sessions: [{ id: 't', title: 'T', working: false }] })
  pass(8000)
  assert.deepEqual(cursors(), [])
})

test('a command that is still running is what it is doing again after a quick look elsewhere', () => {
  start()
  working('t')
  step('test', { phase: 'running', work: { files: [], does: ['tests'] } })
  pass(4000)
  read('a', 'src/1.ts'); pass(300); read('a', 'src/1.ts', 'done')
  assert.deepEqual(words(), ['Reading 1.ts @f1'])
  pass(LAND)
  assert.deepEqual(words(), ['Running tests @f1'])
})

test('lines changed come after the edit, even while its stop still waits', () => {
  start()
  read('a', 'src/1.ts'); pass(200)
  step('e', { phase: 'running', targets: [{ path: '/r/src/2.ts', operation: 'edit' }] })
  step('e', { counts: [{ path: 'src/2.ts', added: 4, removed: 1 }] })
  pass(LAND)
  assert.equal(cursors()[0].targets[0], 'f2')
  assert.deepEqual(cursors()[0].counts, [{ path: 'src/2.ts', added: 4, removed: 1 }])
  end(); pass(LAND)
  assert.match(words()[0] ?? 'Done, 1 file changed', /^Done, 1 file changed/)
})

test('a system named by its path or name is where the agent goes', () => {
  const systems = [system('a', 'Player Controls'), system('b', 'Inspection', 'a'), system('c', 'World'), system('d', 'Inspection', 'c')]
  const at = target => placeAction({ targets: [target] }, systems).targets[0]
  assert.equal(at('Player Controls > Inspection'), 'b')
  assert.equal(at('world > inspection'), 'd')
  assert.equal(at('World'), 'c')
  assert.equal(at('b'), 'b')
  assert.equal(at('Inspection'), 'Inspection', 'two have that name')
  assert.equal(at('Player Controls > Gone'), 'Player Controls > Gone')
})
