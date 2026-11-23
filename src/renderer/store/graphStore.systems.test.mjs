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

test('file assignment patches restore the files of a newly adopted system', () => {
  const file = { id: 'refund', systemId: inferred.id }
  useGraphStore.getState().applySnapshot({
    workspaceId: 'ws', systems: [authored, inferred], files: [file], infraNodes: [], dependencies: [], floorLayouts: [],
  })
  assert.equal(useGraphStore.getState().files[0].systemId, null)
  assert.ok(inferred.id in useGraphStore.getState().withheldSystemHomes)

  withTimersOff(() => {
    useGraphStore.getState().applyDbPatch({
      type: 'system:upserted', payload: { ...inferred, source: 'agent', parentId: authored.id },
    })
    assert.equal(inferred.id in useGraphStore.getState().withheldSystemHomes, false)
    useGraphStore.getState().applyDbPatch({ type: 'file:assigned', payload: { fileId: file.id, systemId: inferred.id } })
  })
  const state = useGraphStore.getState()
  assert.equal(state.systems.find(system => system.id === inferred.id).parentId, authored.id)
  assert.equal(state.files[0].systemId, inferred.id)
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

// In a folder holding several repositories each repository is a frame, though
// the clusterer made it; a file whose own system is an inferred guess is drawn
// in its repository's frame, and a file in no repository stays unplaced.
test('repository frames show, and files in inferred systems sit in their repository', () => {
  const web = { id: 'repo-web', name: 'web', source: 'cluster', kind: 'repository', parentId: null, workspaceId: 'ws' }
  const inner = { id: 'cluster_web_ui', name: 'Ui', source: 'cluster', parentId: 'repo-web', workspaceId: 'ws' }
  const loose = { id: 'cluster_loose', name: 'Loose', source: 'cluster', parentId: null, workspaceId: 'ws' }
  const file = (id, systemId) => ({ id, rootId: 'r', path: '/r/' + id, relPath: id, language: 'typescript', lineCount: 1, systemId })
  useGraphStore.getState().applySnapshot({ workspaceId: 'ws', systems: [web, inner, loose], files: [file('a.ts', 'cluster_web_ui'), file('b.ts', 'cluster_loose'), file('c.ts', 'repo-web')], infraNodes: [], dependencies: [], floorLayouts: [] })
  const state = useGraphStore.getState()
  assert.deepEqual(state.systems.map(system => system.id), ['repo-web'])
  assert.deepEqual(Object.fromEntries(state.files.map(item => [item.id, item.systemId])), { 'a.ts': 'repo-web', 'b.ts': null, 'c.ts': 'repo-web' })

  withTimersOff(() => useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: { file: file('d.ts', 'cluster_web_ui'), change: 'created', animate: true } }))
  assert.equal(useGraphStore.getState().files.find(item => item.id === 'd.ts').systemId, 'repo-web', 'a live file lands in its repository too')
})
