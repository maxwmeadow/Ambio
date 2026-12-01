import assert from 'node:assert/strict'
import test from 'node:test'
import { handleWsMessage, useGraphStore } from './graphStore.ts'

function project(id) {
  return {
    id,
    name: id,
    rootPath: `/${id}`,
    ignoredPaths: [],
    languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 },
    openedAt: 0,
  }
}

function summary(claims) {
  return { since: 0, until: 10, empty: false, counts: {}, claims, sessions: [] }
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

test('showing an entry frames the whole entry until a change is chosen, and ending acknowledges nothing', async () => {
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = (url, init) => { requests.push([String(url), init?.method ?? 'GET']); return Promise.resolve(jsonResponse([])) }
  try {
    useGraphStore.getState().setCurrentProject(project('alpha'))
    useGraphStore.getState().showDelta(summary([{ id: 'first' }, { id: 'second' }]))
    assert.equal(useGraphStore.getState().deltaReviewing, true)
    assert.equal(useGraphStore.getState().deltaClaimId, null)

    useGraphStore.getState().showDelta(summary([{ id: 'first' }, { id: 'second' }]), 'second')
    assert.equal(useGraphStore.getState().deltaClaimId, 'second')

    useGraphStore.getState().endDeltaReview()
    assert.equal(useGraphStore.getState().deltaReviewing, false)
    assert.equal(useGraphStore.getState().delta, null)
    assert.deepEqual(requests.filter(([, method]) => method === 'POST'), [], 'Review Changes is not a queue: nothing is acknowledged')
  } finally {
    useGraphStore.getState().setCurrentProject(null)
    globalThis.fetch = originalFetch
  }
})

test('delta readiness closes the indexing boundary and reads who is working', async () => {
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = url => {
    requests.push(String(url))
    return Promise.resolve(jsonResponse([
      { id: 'live', workspaceId: 'alpha', goal: 'Working', notes: [], startedAt: 1, endedAt: 0 },
      { id: 'done', workspaceId: 'alpha', goal: 'Finished', notes: [], startedAt: 1, endedAt: 2 },
    ]))
  }
  try {
    useGraphStore.getState().setCurrentProject(project('alpha'))
    useGraphStore.getState().beginIndexing()
    handleWsMessage({ type: 'delta:ready', payload: { workspaceId: 'alpha' } })
    assert.equal(useGraphStore.getState().isIndexing, false)
    await useGraphStore.getState().loadActiveWork()
    assert.ok(requests.some(url => url.includes('/api/work/active')))
    assert.deepEqual(useGraphStore.getState().activeWorkSessions.map(session => session.id), ['live'])
  } finally {
    useGraphStore.getState().setCurrentProject(null)
    globalThis.fetch = originalFetch
  }
})
