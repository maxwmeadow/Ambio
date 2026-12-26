import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LIVING_FILE_DELETE_MS,
  useGraphStore,
} from './graphStore.ts'

function resetLivingState() {
  useGraphStore.setState({
    files: [{ id: 'file-b' }],
    dependencies: [],
    floorLayouts: [],
    nodeFx: {},
    pendingFileDeletions: {},
    selectedNodeId: null,
    inspectedNodeId: null,
  })
}

test('relationship activity cannot cancel a committed file deletion', () => {
  resetLivingState()
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  try {
    useGraphStore.getState().applyDbPatch({
      type: 'file:deleted',
      payload: { id: 'file-b', relPath: 'file-b.ts' },
    })
    const deletionKey = useGraphStore.getState().pendingFileDeletions['file-b']
    assert.ok(deletionKey)
    assert.equal(useGraphStore.getState().nodeFx['file-b'].kind, 'exit')

    useGraphStore.getState().applyDbPatch({
      type: 'relationship:changed',
      payload: {
        src: 'file-a',
        dst: 'file-b',
        relationship: 'IMPORTS',
        dependencyId: 'import',
        change: 'removed',
      },
    })

    assert.equal(useGraphStore.getState().nodeFx['file-b'].kind, 'exit')
    assert.equal(useGraphStore.getState().pendingFileDeletions['file-b'], deletionKey)
    useGraphStore.getState().finalizeFileDeletion('file-b', deletionKey)
    assert.equal(useGraphStore.getState().files.some(file => file.id === 'file-b'), false)
    assert.equal(useGraphStore.getState().pendingFileDeletions['file-b'], undefined)
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test('a deleted file stays for its exit animation', () => {
  resetLivingState()
  const originalSetTimeout = globalThis.setTimeout
  const scheduled = []
  globalThis.setTimeout = (fn, ms) => { scheduled.push(ms); return 0 }
  try {
    useGraphStore.getState().applyDbPatch({
      type: 'file:deleted',
      payload: { id: 'file-b', relPath: 'file-b.ts', traceId: 'L1' },
    })
    assert.equal(Math.max(...scheduled), LIVING_FILE_DELETE_MS)
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test('a newly created file on the Floor materializes instead of popping in', () => {
  resetLivingState()
  useGraphStore.setState({
    floorLayouts: [{ nodeId: 'file-new', nodeType: 'file', containmentKind: 'root' }],
  })
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = () => 0
  try {
    useGraphStore.getState().applyDbPatch({
      type: 'file:updated',
      payload: {
        file: { id: 'file-new', relPath: 'services/new_thing.py' },
        change: 'created',
        animate: true,
        traceId: 'L2',
      },
    })
    const state = useGraphStore.getState()
    assert.ok(state.files.some(file => file.id === 'file-new'))
    // 'enter' is what drives the green materialize, the creation ring, and the
    // CREATED pop-out card. An existing file would resolve to 'edit'.
    assert.equal(state.nodeFx['file-new'].kind, 'enter')
    assert.equal(state.nodeFx['file-new'].traceId, 'L2')
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test('an import that comes or goes updates the graph and shows nothing on the map', () => {
  resetLivingState()
  const patch = payload => useGraphStore.getState().applyDbPatch({ type: 'relationship:changed', payload: { src: 'file-a', dst: 'file-b', relationship: 'IMPORTS', ...payload } })
  const dependency = { id: 'dep', src: 'file-a', dst: 'file-b', dependencyType: 'IMPORTS' }
  patch({ change: 'added', dependency })
  patch({ change: 'added', dependency: { ...dependency, id: 'dep-2' } })
  assert.deepEqual(useGraphStore.getState().dependencies.map(item => item.id), ['dep-2'])
  assert.deepEqual(useGraphStore.getState().nodeFx, {})
  patch({ change: 'removed', dependencyId: 'dep-2' })
  assert.deepEqual(useGraphStore.getState().dependencies, [])
  assert.deepEqual(useGraphStore.getState().nodeFx, {})
})

// ── Where an arrival is announced ───────────────────────────────────────────
// A file nobody has placed is not drawn on the Floor, so playing the green
// create on its node spends the signal on nothing the user can see.

test('an unplaced file announces itself on the bin, not the canvas', () => {
  useGraphStore.setState({
    files: [], systems: [{ id: 'sys-1' }], nodeFx: {}, unsortedArrivalKey: 0,
  })
  useGraphStore.getState().applyDbPatch({
    type: 'file:updated',
    payload: { file: { id: 'loose.py', relPath: 'loose.py', systemId: null }, animate: true },
  })
  const state = useGraphStore.getState()
  assert.equal(state.unsortedArrivalKey, 1, 'the bin should have been pulsed')
  assert.equal(state.nodeFx['loose.py'], undefined, 'no canvas animation for a node that is not drawn')
})

test('a placed file still materialises on the canvas', () => {
  useGraphStore.setState({
    files: [], systems: [{ id: 'sys-1' }], nodeFx: {}, unsortedArrivalKey: 0,
  })
  useGraphStore.getState().applyDbPatch({
    type: 'file:updated',
    payload: { file: { id: 'placed.py', relPath: 'placed.py', systemId: 'sys-1' }, animate: true },
  })
  const state = useGraphStore.getState()
  assert.equal(state.nodeFx['placed.py']?.kind, 'enter')
  assert.equal(state.unsortedArrivalKey, 0, 'the bin is not involved when the file is drawn')
})

test('the first unplaced file pulses Unsorted before a system exists', () => {
  useGraphStore.setState({
    files: [], systems: [], nodeFx: {}, unsortedArrivalKey: 0,
  })
  useGraphStore.getState().applyDbPatch({
    type: 'file:updated',
    payload: { file: { id: 'first.py', relPath: 'first.py', systemId: null }, animate: true },
  })
  const state = useGraphStore.getState()
  assert.equal(state.nodeFx['first.py'], undefined)
  assert.equal(state.unsortedArrivalKey, 1)
})

test('each arrival in a burst restarts the pulse rather than being swallowed', () => {
  useGraphStore.setState({
    files: [], systems: [{ id: 'sys-1' }], nodeFx: {}, unsortedArrivalKey: 0,
  })
  for (const name of ['a.py', 'b.py', 'c.py']) {
    useGraphStore.getState().applyDbPatch({
      type: 'file:updated',
      payload: { file: { id: name, relPath: name, systemId: null }, animate: true },
    })
  }
  assert.equal(useGraphStore.getState().unsortedArrivalKey, 3)
})

test('removing a connection the map does not have leaves it untouched', () => {
  const dependencies = [{ id: 'd1', src: 'a', dst: 'b', dependencyType: 'IMPORTS' }]
  useGraphStore.setState({ dependencies })
  useGraphStore.getState().applyDbPatch({ type: 'relationship:changed', payload: { src: 'a', dst: 'c', originId: 'a', relationship: 'IMPORTS', change: 'removed', dependencyId: 'gone' } })
  assert.equal(useGraphStore.getState().dependencies, dependencies)
})
