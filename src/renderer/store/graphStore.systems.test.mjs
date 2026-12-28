import assert from 'node:assert/strict'
import test from 'node:test'
import { useGraphStore } from './graphStore.ts'

const authored = { id: 'sys-tax', name: 'Tax', source: 'agent', workspaceId: 'ws' }
const inferred = { id: 'cluster_refund', name: 'Refund', source: 'cluster', workspaceId: 'ws' }

test('a live session shows the same systems a reload would', () => {
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored, inferred], files: [], infraNodes: [], dependencies: [], floorLayouts: [] })
  const afterReload = useGraphStore.getState().systems.map(system => system.id)
  assert.deepEqual(afterReload, ['sys-tax'], 'the snapshot withholds inferred groupings')

  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  try {
    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: { ...inferred, id: 'cluster_new' } })
    assert.deepEqual(useGraphStore.getState().systems.map(system => system.id), afterReload,
      'a live inferred system is withheld too, rather than appearing now and vanishing at the next launch')
    assert.equal(useGraphStore.getState().nodeFx.cluster_new, undefined, 'and gets no arrival animation')

    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: { ...authored, id: 'sys-new', name: 'Refunds' } })
    assert.ok(useGraphStore.getState().systems.some(system => system.id === 'sys-new'), 'an authored system still arrives live')
    assert.equal(useGraphStore.getState().nodeFx['sys-new'].kind, 'enter')

    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: { ...authored, source: 'cluster' } })
    assert.equal(useGraphStore.getState().systems.some(system => system.id === 'sys-tax'), false,
      'a system that becomes inferred leaves the canvas, as it would on reload')
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test('a saved layout forgets rows about something that went meanwhile', () => {
  const row = nodeId => ({ workspaceId: 'ws', nodeId, nodeType: 'system', positionX: 1, positionY: 1 })
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored], files: [], infraNodes: [], dependencies: [], floorLayouts: [row('sys-tax'), row('sys-gone')] })
  withTimersOff(() => useGraphStore.getState().applyDbPatch({ type: 'floor:layouts', payload: { revision: 9, layouts: [{ ...row('sys-tax'), positionX: 5 }], skipped: [{ nodeId: 'sys-gone', nodeType: 'system' }] } }))
  assert.deepEqual(useGraphStore.getState().floorLayouts.map(item => [item.nodeId, item.positionX]), [['sys-tax', 5]])
})

function withTimersOff(fn) {
  const original = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  try { return fn() } finally { globalThis.setTimeout = original }
}

test('a live system reparent drops its old layout and preserves matching or hosted layouts', () => {
  const parent = { ...authored, id: 'sys-parent' }
  const rootLayout = {
    workspaceId: 'ws', nodeId: authored.id, nodeType: 'system',
    parentNodeId: null, parentNodeType: null, containmentKind: 'root',
    positionX: 120, positionY: 80, width: 300, height: 200, scale: 1, interiorScale: 1, updatedAt: 0,
  }
  const matchingLayout = { ...rootLayout, parentNodeId: parent.id, parentNodeType: 'system', containmentKind: 'part_of' }
  const hostedLayout = { ...rootLayout, parentNodeId: 'infra-host', parentNodeType: 'infra', containmentKind: 'hosted_by' }
  const unrelatedLayout = { ...rootLayout, nodeId: parent.id }
  const cases = [
    { layout: rootLayout, keep: false },
    { layout: matchingLayout, keep: true },
    { layout: hostedLayout, keep: true },
  ]
  for (const { layout, keep } of cases) {
    useGraphStore.getState().applySnapshot({
      workspaceId: 'ws', systems: [authored, parent], files: [], infraNodes: [], dependencies: [],
      floorLayouts: [layout, unrelatedLayout],
    })
    useGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: { ...authored, parentId: parent.id } })
    const state = useGraphStore.getState()
    assert.equal(state.systems.find(system => system.id === authored.id).parentId, parent.id)
    assert.deepEqual(state.floorLayouts, keep ? [layout, unrelatedLayout] : [unrelatedLayout])
  }
})

test('files an agent builds wait in Unsorted, even when the clusterer guessed a system', () => {
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored, inferred], files: [], infraNodes: [], dependencies: [], floorLayouts: [] })
  withTimersOff(() => {
    const before = useGraphStore.getState().unsortedArrivalKey
    const patch = file => useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: file })
    patch({ id: 'new-a', relPath: 'src/refunds/refund.ts', systemId: null })
    patch({ id: 'new-b', relPath: 'src/refunds/policy.ts', systemId: 'cluster_refund' })
    const state = useGraphStore.getState()
    assert.equal(state.unsortedArrivalKey, before + 2, 'both went to the bin')
    assert.equal(state.nodeFx['new-a'], undefined, 'no arrival plays on the canvas')
    assert.equal(state.nodeFx['new-b'], undefined, 'a guessed system is not a place on the canvas')
  })
})

test('assignment is when a new file arrives on the canvas', () => {
  useGraphStore.getState().applySnapshot({
    workspaceId: 'ws', systems: [authored, { ...authored, id: 'sys-other', name: 'Other' }],
    files: [{ id: 'waiting', systemId: null }, { id: 'placed', systemId: 'sys-tax' }],
    infraNodes: [], dependencies: [], floorLayouts: [],
  })
  withTimersOff(() => {
    const assign = (fileId, systemId) => useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId, systemId } })
    assign('waiting', 'sys-tax')
    assert.equal(useGraphStore.getState().nodeFx.waiting.kind, 'enter', 'leaving the bin plays the arrival')
    assign('placed', 'sys-other')
    assert.equal(useGraphStore.getState().nodeFx.placed.kind, 'classify', 'moving between systems is a quieter re-file')
    assign('placed', 'cluster_hidden')
    assert.equal(useGraphStore.getState().files.find(f => f.id === 'placed').systemId, 'cluster_hidden')
  })
})

// archd sent null for a map with files and no systems yet (mid-way through a
// first index), and applying it threw: the canvas stayed empty.
test('a snapshot with null lists still applies', () => {
  const file = { id: 'f1', rootId: 'r', path: '/r/a.ts', relPath: 'a.ts', language: 'typescript', lineCount: 1 }
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: null, files: [file], infraNodes: null, dependencies: null, floorLayouts: null })
  assert.deepEqual(useGraphStore.getState().files.map(item => item.id), ['f1'])
  assert.deepEqual(useGraphStore.getState().systems, [])
})

test('empty Git boundaries stay off the Floor while adopted and populated frames survive', () => {
  const repo = { id: 'web', name: 'web', source: 'repository', kind: 'repository', parentId: null, workspaceId: 'ws' }
  const snap = { workspaceId: 'ws', files: [], infraNodes: [], dependencies: [], floorLayouts: [],
    systems: [repo, { ...repo, id: 'api' }, { ...repo, id: 'manual', source: 'user' },
      { id: 'cart', name: 'Cart', source: 'agent', parentId: 'api' }] }
  const store = useGraphStore.getState
  store().applySnapshot(snap)
  assert.deepEqual(store().systems.map(s => s.id), ['api', 'manual', 'cart'])
  store().applyDbPatch({ type: 'system:upserted', payload: repo })
  assert.equal(store().systems.some(s => s.id === 'web'), false)
  withTimersOff(() => store().applyClassification(snap))
  assert.deepEqual(store().systems.map(s => s.id), ['api', 'manual', 'cart'])
})

test('repository frames preserve explicit membership and leave other files unassigned', () => {
  const web = { id: 'repo-web', name: 'web', source: 'repository', kind: 'repository', parentId: null, workspaceId: 'ws' }
  const file = (id, systemId) => ({ id, rootId: 'r', path: '/r/' + id, relPath: id, language: 'typescript', lineCount: 1, systemId })
  useGraphStore.getState().applySnapshot({
    workspaceId: 'ws', systems: [web], files: [file('a.ts', null), file('b.ts', 'repo-web')],
    infraNodes: [], dependencies: [], floorLayouts: [],
  })
  const state = useGraphStore.getState()
  assert.deepEqual(state.systems.map(system => system.id), ['repo-web'])
  assert.deepEqual(Object.fromEntries(state.files.map(item => [item.id, item.systemId])), { 'a.ts': null, 'b.ts': 'repo-web' })

  withTimersOff(() => useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: { file: file('c.ts', null), change: 'created', animate: true } }))
  assert.equal(useGraphStore.getState().files.find(item => item.id === 'c.ts').systemId, null)
})

// An agent placed two newly indexed files while archd's watcher was still
// rebuilding dependencies for them. file:assigned reached the renderer before
// the file did, was dropped, and the watcher's file:updated then put both in
// Unsorted until a reload.
test('an assignment that arrives before its file is kept for the file', () => {
  const engine = (systemId) => ({ id: 'engine', rootId: 'r', path: '/r/engine.go', relPath: 'engine.go', language: 'go', lineCount: 3, systemId })
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored], files: [], infraNodes: [], dependencies: [], floorLayouts: [] })
  withTimersOff(() => {
    const before = useGraphStore.getState().unsortedArrivalKey
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'engine', systemId: 'sys-tax' } })
    assert.equal(useGraphStore.getState().files.length, 0, 'the file itself has not arrived')
    useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: { file: engine(null), change: 'created', animate: true } })
    const state = useGraphStore.getState()
    assert.equal(state.files.find(file => file.id === 'engine').systemId, 'sys-tax', 'the saved assignment wins over the older watcher read')
    assert.equal(state.unsortedArrivalKey, before, 'nothing went to Unsorted')
    assert.equal(state.nodeFx.engine.kind, 'enter', 'the file arrives in its system')
    assert.deepEqual(state.pendingAssignments, {}, 'the held assignment is spent')

    useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: { file: engine(null), change: 'updated', animate: true } })
    assert.equal(useGraphStore.getState().files.find(file => file.id === 'engine').systemId, null,
      'once the file is here, later watcher updates apply as before')
  })
})

test('an early unassignment is kept too, and a snapshot settles what it holds', () => {
  const file = (id, systemId) => ({ id, rootId: 'r', path: '/r/' + id, relPath: id, language: 'go', lineCount: 1, systemId })
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored], files: [], infraNodes: [], dependencies: [], floorLayouts: [] })
  withTimersOff(() => {
    const before = useGraphStore.getState().unsortedArrivalKey
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'a.go', systemId: 'sys-tax' } })
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'a.go', systemId: null } })
    useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: { file: file('a.go', 'sys-tax'), change: 'created', animate: true } })
    assert.equal(useGraphStore.getState().files.find(item => item.id === 'a.go').systemId, null, 'the newest assignment is the one kept')
    assert.equal(useGraphStore.getState().unsortedArrivalKey, before + 1, 'so the file waits in Unsorted')

    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'b.go', systemId: 'sys-tax' } })
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: 'c.go', systemId: 'sys-tax' } })
    useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [authored], files: [file('b.go', 'sys-tax')], infraNodes: [], dependencies: [], floorLayouts: [] })
    assert.deepEqual(useGraphStore.getState().pendingAssignments, { 'c.go': 'sys-tax' }, 'a snapshot settles the files it brings')
  })
})
