import test from 'node:test'
import assert from 'node:assert/strict'
import { incomingHostingParents } from './hostingPlan.ts'
import { liftOutOfHost, reviewDecidesHosting, reviewHostFrames } from './reviewHostFrames.ts'

const frame = (hostId, parentHostId, positionX, positionY, scale = 1, interiorScale = 1) =>
  ({ hostId, parentHostId, positionX, positionY, width: 900, height: 600, scale, interiorScale })

test('an approval carries the host frames as the review draws them', () => {
  const row = { nodeId: 'netlify', nodeType: 'infra', parentNodeId: null, parentNodeType: null, containmentKind: 'root', positionX: 60, positionY: 500, width: 900, height: 600, scale: 1, interiorScale: 1, placedBy: 'auto' }
  assert.deepEqual(reviewHostFrames([row, { ...row, nodeId: 'api', nodeType: 'system', parentNodeId: 'netlify' }]), [frame('netlify', '', 60, 500)])
})

test('a system let out of a dismissed host stays where it was drawn', () => {
  const frames = [frame('railway', '', 1000, 200, 1, 0.5), frame('docker', 'railway', 40, 60)]
  assert.deepEqual(liftOutOfHost({ positionX: 12, positionY: 34, scale: 1 }, 'docker', frames), { positionX: 1026, positionY: 247, scale: 0.5 })
  assert.deepEqual(liftOutOfHost({ positionX: 12, positionY: 34, scale: 1 }, 'gone', frames), { positionX: 12, positionY: 34, scale: 1 })
})

test('hosting waits for the review of the open project only', () => {
  const proposal = { workspaceId: 'ws', systems: [{ decision: 'approved' }, { decision: 'pending' }] }
  assert.equal(reviewDecidesHosting(proposal, 'ws'), true)
  assert.equal(reviewDecidesHosting(proposal, 'other'), false)
  assert.equal(reviewDecidesHosting({ ...proposal, systems: [{ decision: 'approved' }, { decision: 'rejected' }] }, 'ws'), false)
  assert.equal(reviewDecidesHosting(null, 'ws'), false)
})

test('a host saved with its reviewed systems never collects the ones the review left out', () => {
  const nodes = [{ id: 'netlify', service: 'netlify/platform', category: 'platform', status: 'confirmed', detectedBy: {} }]
  const contents = [{ infraId: 'netlify', kind: 'hosts', detail: { config: 'netlify.toml', dir: '.' } }]
  const systems = [{ id: 'tests', parentId: null }]
  const files = [{ id: 'a', relPath: 'tests/a.ts', systemId: 'tests' }]
  const testsRow = { nodeId: 'tests', nodeType: 'system', parentNodeId: null }
  // Folder evidence alone claims the whole project, which is what filled the
  // frame with the unhosted test suite.
  assert.deepEqual([...incomingHostingParents(nodes, contents, systems, files, [], [testsRow])], [['tests', 'netlify']])
  // archd now saves the host with the first system approved onto it.
  const saved = [testsRow, { nodeId: 'netlify', nodeType: 'infra', parentNodeId: null }, { nodeId: 'api', nodeType: 'system', parentNodeId: 'netlify', parentNodeType: 'infra' }]
  assert.equal(incomingHostingParents(nodes, contents, [...systems, { id: 'api', parentId: null }], files, [], saved), undefined)
})
