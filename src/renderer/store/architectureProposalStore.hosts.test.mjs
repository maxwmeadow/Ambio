import test from 'node:test'
import assert from 'node:assert/strict'
import { useProposalStore } from './architectureProposalStore.ts'
import { useGraphStore } from './graphStore.ts'

const frame = { hostId: 'netlify', parentHostId: '', positionX: 60, positionY: 500, width: 900, height: 600, scale: 1, interiorScale: 1 }

function review({ refuse } = {}) {
  const calls = []
  const systems = ['api', 'web'].map(systemKey => ({ systemKey, name: systemKey, parentRefType: 'scope', parentRefId: null, hostRefId: 'netlify', depth: 0, decision: 'pending' }))
  const layouts = systems.map((system, index) => ({ nodeType: 'system', nodeKey: system.systemKey, parentRefType: 'scope', parentRefId: '', positionX: 12 + index * 400, positionY: 35, width: 380, height: 300, scale: 1, interiorScale: 1 }))
  const proposal = { id: 'p', workspaceId: 'ws', currentRevision: 1, systems, memberships: [], layouts }
  useGraphStore.setState({ infraNodes: [{ id: 'netlify', status: 'proposed', category: 'platform' }] })
  useProposalStore.setState({ proposal, deciding: [], refusals: {}, hostFrames: [frame] })
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname
    const body = options.body ? JSON.parse(options.body) : undefined
    if (options.method) calls.push([options.method, path, body])
    const key = path.match(/systems\/([^/]+)\/decision/)?.[1]
    if (key === refuse && key) return new Response('refused', { status: 500 })
    if (key) systems.find(system => system.systemKey === key).decision = body.decision
    return new Response(JSON.stringify({ ...proposal, systems: systems.map(system => ({ ...system })) }), { status: 200 })
  }
  return calls
}

test('keeping a host approves its systems before the host, with the frames on screen', async () => {
  const calls = review()
  await useProposalStore.getState().decideHost(['netlify'], 'confirmed', ['api', 'web'])
  assert.deepEqual(calls.map(([, path]) => path.split('/').slice(3).join('/')), ['p/systems/api/decision', 'p/systems/web/decision', 'netlify'])
  assert.deepEqual(calls[0][2].hostFrames, [frame])
})

test('a host is not confirmed while a system inside it was refused', async () => {
  const calls = review({ refuse: 'web' })
  await useProposalStore.getState().decideHost(['netlify'], 'confirmed', ['api', 'web'])
  assert.equal(calls.some(([method]) => method === 'PUT'), false)
  assert.equal(useProposalStore.getState().refusals.web, 'refused')
})

test('dismissing a host leaves its systems where they were drawn', async () => {
  const calls = review()
  await useProposalStore.getState().decideHost(['netlify'], 'dismissed', [])
  const saved = calls.find(([, path]) => path.endsWith('/layouts'))[2].layouts
  assert.deepEqual(saved.map(layout => [layout.nodeKey, layout.positionX, layout.positionY, layout.hostRefId]), [['api', 72, 535, ''], ['web', 472, 535, '']])
})
