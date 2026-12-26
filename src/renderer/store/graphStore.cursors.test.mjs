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
const act = (index, more = {}) => useGraphStore.getState().applyAgentAction({ id: index, agent: 'claude-code', kind: 'write', status: 'ok', summary: 'x', targets: [`s${index}`], ...more })
const end = () => useGraphStore.getState().applyAgentFileStep({ workspaceId: 'w', threadId: 't', agent: 'claude-code', itemId: 'end', at: Date.now(), targets: [], ended: true })
const start = () => {
  show(true)
  pass(120000)
  useAgentSessionStore.setState({ sessions: [] })
  useGraphStore.setState({ currentProject: { id: 'w' }, systems: Array.from({ length: 30 }, (_, i) => system(`s${i}`, `S${i}`)), files: [], agentCursors: {}, agentActions: [] })
}

test('work done while the window is hidden is not acted out when it comes back', () => {
  start()
  show(false)
  for (let i = 0; i < 26; i++) act(i, { threadId: 't' })
  assert.equal(useGraphStore.getState().agentActions.length, 26, 'nothing waits on a timer that hardly runs')
  end()
  assert.equal(cursors()[0].verb, 'done')
  mock.timers.setTime(Date.now() + 60000)
  show(true)
  pass(100)
  assert.deepEqual(cursors(), [])
})

test('hiding the window midway shows what still waited', () => {
  start()
  for (let i = 0; i < 10; i++) act(i, { threadId: 't' })
  pass(100)
  assert.ok(useGraphStore.getState().agentActions.length < 10)
  show(false)
  assert.equal(useGraphStore.getState().agentActions.length, 10)
})

test('a finished turn does not leave its agent acting out a long queue', () => {
  start()
  for (let i = 0; i < 26; i++) act(i, { threadId: 't' })
  end()
  assert.equal(useGraphStore.getState().agentActions.length, 23)
  pass(30000)
  assert.deepEqual(cursors(), [])
})

test('calls that named no conversation end with their agent\'s turn too', () => {
  start()
  for (let i = 0; i < 26; i++) act(i, { sessionId: 'x' })
  pass(100)
  end()
  pass(30000)
  assert.deepEqual(cursors(), [])
})

test('a cursor put on the map any other way still leaves by itself', () => {
  start()
  useGraphStore.setState({ agentCursors: { 'mcp:x': { id: 'mcp:x', agent: 'claude-code', name: 'Claude', color: '#000', ordinal: 1, verb: 'thinking', subject: '', targets: [], running: false, moveKey: 1, at: Date.now() } } })
  pass(46000)
  assert.deepEqual(cursors(), [])
})

test('a conversation with no turn running has no cursor for long', () => {
  start()
  useAgentSessionStore.setState({ sessions: [{ id: 't', title: 'T', working: true }] })
  useGraphStore.getState().applyAgentFileStep({ workspaceId: 'w', threadId: 't', agent: 'claude-code', itemId: 'a', at: Date.now(), targets: [], thought: 'Looking.' })
  pass(100000)
  assert.equal(cursors().length, 1)
  useAgentSessionStore.setState({ sessions: [{ id: 't', title: 'T', working: false }] })
  pass(7000)
  assert.deepEqual(cursors(), [])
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
