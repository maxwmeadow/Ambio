import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { connectToArchd, disconnectFromArchd, useGraphStore } from './graphStore.ts'

const flush = async () => { for (let i = 0; i < 4; i++) await setImmediate() }
const snapshot = id => ({ workspaceId: id, systems: [], files: [], infraNodes: [], dependencies: [] })

test('async snapshot loading replays buffered updates and an old connection cannot publish into a new project', async () => {
  const before = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, setTimeout: globalThis.setTimeout }
  const sockets = [], requests = []
  globalThis.WebSocket = class {
    constructor() { sockets.push(this) }
    close() { this.onclose?.() }
  }
  // No real network or persistent background timers belong to this fixture.
  globalThis.setTimeout = (callback, ms, ...args) => ms === 250 ? 0 : before.setTimeout(callback, ms, ...args)
  globalThis.fetch = async url => {
    if (String(url).includes('/api/snapshot/')) return await new Promise(resolve => requests.push({ url, resolve }))
    return new Response('[]', { headers: { 'Content-Type': 'application/json' } })
  }
  try {
    useGraphStore.getState().setCurrentProject({ id: 'first' })
    connectToArchd('ws://snapshot-fixture/ws'); sockets[0].onopen(); await flush()
    sockets[0].onmessage({ data: JSON.stringify({ seq: 1, type: 'indexing:progress', payload: { indexed: 7, total: 9 } }) })
    assert.equal(useGraphStore.getState().indexingProgress, null)
    requests[0].resolve(new Response(JSON.stringify(snapshot('first')))); await flush()
    assert.deepEqual(useGraphStore.getState().indexingProgress, { indexed: 7, total: 9 })

    // Pause inside body decoding, where the old reader used to keep working
    // after a workspace switch. A generation guard alone must not leak a job.
    sockets[0].onmessage({ data: JSON.stringify({ type: 'workspace:invalidate' }) }); await flush()
    let release
    requests[1].resolve({ ok: true, arrayBuffer: () => new Promise(resolve => { release = resolve }) }); await flush()
    useGraphStore.getState().setCurrentProject({ id: 'second' })
    connectToArchd('ws://snapshot-fixture/ws'); sockets[1].onopen(); await flush()
    const current = snapshot('second'); current.files = [{ id: 'current', relPath: 'current.ts' }]
    requests[2].resolve(new Response(JSON.stringify(current))); await flush()
    release(new TextEncoder().encode(JSON.stringify(snapshot('first'))).buffer); await flush()
    assert.equal(useGraphStore.getState().currentProject.id, 'second')
    assert.equal(useGraphStore.getState().files[0].id, 'current')
  } finally {
    useGraphStore.getState().setCurrentProject(null)
    disconnectFromArchd()
    Object.assign(globalThis, before)
  }
})

test('project open takes one baseline after registration and retains early indexing signals', async () => {
  const before = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, setTimeout: globalThis.setTimeout }
  let socket, snapshots = 0, adopted = 0, release
  const registered = new Promise(resolve => { release = resolve })
  globalThis.WebSocket = class {
    constructor() { socket = this }
    close() { this.onclose?.() }
  }
  globalThis.setTimeout = (callback, ms, ...args) => ms === 250 ? 0 : before.setTimeout(callback, ms, ...args)
  globalThis.fetch = async url => {
    if (String(url).includes('/api/snapshot/')) {
      snapshots++
      return new Response(JSON.stringify(snapshot('opening')))
    }
    return new Response('[]')
  }
  try {
    useGraphStore.getState().setCurrentProject({ id: 'opening' })
    useGraphStore.getState().beginIndexing()
    connectToArchd('ws://snapshot-fixture/ws', { registered, onSnapshot: () => adopted++, onTimeout: () => assert.fail('timed out') })
    socket.onopen()
    socket.onmessage({ data: JSON.stringify({ seq: 1, type: 'workspace:invalidate', payload: { workspaceId: 'opening' } }) })
    socket.onmessage({ data: JSON.stringify({ seq: 2, type: 'indexing:complete', payload: { workspaceId: 'opening' } }) })
    await flush()
    assert.equal(snapshots, 0)
    assert.equal(useGraphStore.getState().isIndexing, true)
    release(true)
    await flush()
    assert.equal(snapshots, 1)
    assert.equal(adopted, 1)
    assert.equal(useGraphStore.getState().isIndexing, false)
  } finally {
    disconnectFromArchd()
    useGraphStore.getState().setCurrentProject(null)
    Object.assign(globalThis, before)
  }
})

test('a live socket takes over from an HTTP fallback without adopting its stale response', async () => {
  const before = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, setTimeout: globalThis.setTimeout }
  let socket, runFallback, resolveFallback
  const requests = []
  globalThis.WebSocket = class {
    constructor() { socket = this }
    close() { this.onclose?.() }
  }
  globalThis.setTimeout = (callback, ms, ...args) => {
    if (ms === 1500 && !runFallback) { runFallback = callback; return 0 }
    return ms === 250 ? 0 : before.setTimeout(callback, ms, ...args)
  }
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/api/snapshot/')) return new Response('[]')
    requests.push(init.signal)
    if (requests.length === 1) return new Promise(resolve => { resolveFallback = resolve })
    const current = { ...snapshot('recovering'), files: [{ id: 'current', relPath: 'current.ts' }] }
    return new Response(JSON.stringify(current), { headers: { 'X-Ambio-Indexing': 'false' } })
  }
  try {
    useGraphStore.getState().setCurrentProject({ id: 'recovering' })
    useGraphStore.getState().beginIndexing()
    connectToArchd('ws://snapshot-fixture/ws', { registered: Promise.resolve(true), onSnapshot() {}, onTimeout: () => assert.fail('timed out') })
    await flush()
    runFallback()
    await flush()
    assert.equal(requests.length, 1)
    socket.onopen()
    assert.equal(requests[0].aborted, true)
    resolveFallback(new Response(JSON.stringify(snapshot('recovering'))))
    await flush()
    assert.equal(requests.length, 2)
    assert.equal(useGraphStore.getState().files[0].id, 'current')
    assert.equal(useGraphStore.getState().isIndexing, false)
  } finally {
    disconnectFromArchd()
    useGraphStore.getState().setCurrentProject(null)
    Object.assign(globalThis, before)
  }
})
