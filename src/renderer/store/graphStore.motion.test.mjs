import assert from 'node:assert/strict'
import test from 'node:test'
import { useGraphStore } from './graphStore.ts'
import { entryFocusTargets } from '../canvas/deltaReview.ts'

const system = (id, name, parentId = null) => ({ id, workspaceId: 'w', name, parentId, source: 'agent', kind: '', depth: parentId ? 1 : 0 })

/** Runs with timers held, so effects stay put until the test fires them. */
function withHeldTimers(run) {
  const timers = []
  const original = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
  try { run(timers) } finally { globalThis.setTimeout = original }
}

function reset() {
  useGraphStore.setState({
    systems: [system('api', 'HTTP Interface'), system('alerts', 'Pantry Alerts'), system('rem', 'Pantry Reminders'), system('old', 'Old')],
    files: [{ id: 'f1', relPath: 'a.js', systemId: 'api' }],
    floorLayouts: [], nodeFx: {}, withheldSystemHomes: {}, expandedSystemIds: new Set(), layoutGliding: 0,
  })
}

test('a renamed system types its new name in over the old one, without a glide', () => {
  reset()
  withHeldTimers(() => {
    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: system('api', 'Pantry API') })
    const state = useGraphStore.getState()
    assert.equal(state.nodeFx.api.kind, 'rename')
    assert.equal(state.nodeFx.api.fromName, 'HTTP Interface')
    assert.equal(state.layoutGliding, 0)
  })
})

test('a nested system glides in and its new parent pulses as it takes it in', () => {
  reset()
  withHeldTimers(timers => {
    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: system('rem', 'Pantry Reminders', 'alerts') })
    const state = useGraphStore.getState()
    assert.equal(state.nodeFx.alerts.kind, 'receive')
    assert.notEqual(state.layoutGliding, 0)
    // The glide ends on its own.
    for (const timer of timers) timer.fn()
    assert.equal(useGraphStore.getState().layoutGliding, 0)
  })
})

test('a file moving between systems glides and pulses the system it joins', () => {
  reset()
  withHeldTimers(() => {
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'f1', systemId: 'alerts' } })
    const state = useGraphStore.getState()
    assert.equal(state.nodeFx.f1.kind, 'classify')
    assert.equal(state.nodeFx.alerts.kind, 'receive')
    assert.notEqual(state.layoutGliding, 0)
  })
})

test('a removed system dissolves before it leaves, and an undo in time keeps it', () => {
  reset()
  withHeldTimers(timers => {
    useGraphStore.getState().applyDbPatch({ type: 'system:deleted', payload: { id: 'old' } })
    assert.equal(useGraphStore.getState().nodeFx.old.kind, 'dissolve')
    assert.ok(useGraphStore.getState().systems.some(s => s.id === 'old'), 'still on the canvas while it dissolves')
    timers.find(timer => timer.ms === 480).fn()
    assert.ok(!useGraphStore.getState().systems.some(s => s.id === 'old'), 'gone once it has dissolved')
  })
  reset()
  withHeldTimers(timers => {
    useGraphStore.getState().applyDbPatch({ type: 'system:deleted', payload: { id: 'old' } })
    const finalize = timers.find(timer => timer.ms === 480).fn
    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: system('old', 'Old') })
    finalize()
    assert.ok(useGraphStore.getState().systems.some(s => s.id === 'old'), 'restored before it finished dissolving')
  })
})

test('an entry with no change chosen frames everything it touched, once each', () => {
  const known = new Set(['api', 'store', 'f1'])
  const claims = [
    { id: 'a', focusSystemIds: ['api'] },
    { id: 'b', focusSystemIds: ['store', 'gone'] },
    { id: 'c', focusFileIds: ['f1'] },
    { id: 'd', focusSystemIds: ['api'] },
  ]
  assert.deepEqual(entryFocusTargets(claims, known), ['api', 'store', 'f1'])
})

test('setup mapping draws no cursor on the Floor; other agents still do', () => {
  reset()
  globalThis.window ??= globalThis
  withHeldTimers(() => {
    useGraphStore.setState({ currentProject: { id: 'w' }, replay: null, agentCursors: {}, agentFileSteps: [] })
    const store = useGraphStore.getState()
    store.applyAgentFileStep({ workspaceId: 'w', threadId: 'map', itemId: 'i1', at: 1, agent: 'antigravity', mapping: true, targets: [{ path: 'a.js', operation: 'read' }] })
    store.applyAgentAction({ id: 1, workspaceId: 'w', ts: 1, agent: 'antigravity', tool: 'edit_systems', kind: 'plan', summary: '', targets: ['api'], durationMs: 0, status: 'ok', mapping: true })
    assert.deepEqual(useGraphStore.getState().agentCursors, {})
    // performAgentAction is what a timeline beat plays.
    store.performAgentAction({ id: 2, workspaceId: 'w', ts: 2, agent: 'codex', tool: 'get_architecture', kind: 'read', summary: '', targets: ['api'], durationMs: 0, status: 'ok' })
    assert.equal(Object.keys(useGraphStore.getState().agentCursors).length, 1)
  })
})

test('an agent\'s change plays on its timeline: it waits while the cursor flies and shows as it lands', async () => {
  const { markCursorArrived, markCursorMoving } = await import('../canvas/cursorArrivals.ts')
  globalThis.window ??= globalThis
  reset()
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const edit = (lineCount) => ({ type: 'file:updated', payload: { file: { id: 'f1', relPath: 'a.js', path: '/a.js', systemId: 'api', lineCount }, change: 'updated', animate: true } })
  // Nobody at work: as before.
  useGraphStore.setState({ currentProject: { id: 'w' }, replay: null, agentCursors: {}, files: [{ id: 'f1', relPath: 'a.js', path: '/a.js', systemId: 'api' }] })
  useGraphStore.getState().applyDbPatch(edit(10))
  assert.equal(useGraphStore.getState().files[0].lineCount, 10)

  // The agent edits a.js: its beat starts and the cursor sets off.
  useGraphStore.getState().applyAgentFileStep({ workspaceId: 'w', threadId: 't', agent: 'codex', itemId: 'e', at: Date.now(), phase: 'running', targets: [{ path: '/a.js', operation: 'edit' }] })
  await wait(30)
  assert.deepEqual(useGraphStore.getState().agentCursors['thread:t'].targets, ['f1'])
  markCursorMoving('thread:t')
  useGraphStore.getState().applyDbPatch(edit(20))
  await wait(150)
  assert.equal(useGraphStore.getState().files[0].lineCount, 10, 'held while the cursor flies')
  // It lands: the edit shows there.
  markCursorArrived('thread:t', ['f1'])
  await wait(150)
  assert.equal(useGraphStore.getState().files[0].lineCount, 20)
  useGraphStore.setState({ agentCursors: {} })
  await wait(700)
})
