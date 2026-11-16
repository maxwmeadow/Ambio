import assert from 'node:assert/strict'
import test from 'node:test'
import { incomingHostingParents, planHosting, reviewHosting, reviewRows } from './hostingPlan.ts'
import { prepareFloorGeometry } from './scene/sceneGeometry.ts'

const systems = [
  { id: 'api', parentId: null }, { id: 'api_routes', parentId: 'api' },
  { id: 'worker', parentId: null }, { id: 'shared', parentId: null },
]
const files = [
  { id: 'f1', relPath: 'api/src/index.ts', systemId: 'api' },
  { id: 'f2', relPath: 'api/src/routes/orders.ts', systemId: 'api_routes' },
  { id: 'f3', relPath: 'worker/tasks.py', systemId: 'worker' },
  { id: 'f4', relPath: 'packages/types/index.ts', systemId: 'shared' },
]
const platforms = [
  { id: 'docker_api', key: 'docker/docker#api', name: 'Docker / api', hosts: [{ dir: 'api' }] },
  { id: 'docker_worker', key: 'docker/docker#worker', name: 'Docker / worker', hosts: [{ dir: 'worker' }] },
  { id: 'fly', key: 'fly/platform', name: 'Fly.io', hosts: [{ dir: 'api', via: 'docker/docker#api' }] },
]

test('code sits in its container and the container sits on its platform', () => {
  const parentOf = planHosting({ platforms, systems, files, runsOn: [] })
  assert.equal(parentOf.get('api'), 'docker_api', 'the api system (and its nested routes) is in the api image')
  assert.equal(parentOf.get('docker_api'), 'fly', 'Fly runs the api image')
  assert.equal(parentOf.get('worker'), 'docker_worker')
  assert.equal(parentOf.has('shared'), false, 'code no host runs stays outside every frame')
  assert.equal(parentOf.has('api_routes'), false, 'only top-level systems are hosted; nested ones come along')
})

test('a file named as running on a platform beats a folder', () => {
  const parentOf = planHosting({
    platforms: [{ id: 'vercel', key: 'vercel/platform', name: 'Vercel', hosts: [{ dir: '.' }] }, platforms[0]],
    systems, files, runsOn: [{ src: 'f3', srcType: 'file', dst: 'vercel' }],
  })
  assert.equal(parentOf.get('worker'), 'vercel')
  assert.equal(parentOf.get('api'), 'docker_api', 'a narrower folder beats the whole app')
  assert.equal(parentOf.has('shared'), false, 'Vercel names what it runs, so its root config claims nothing more')
  const whole = planHosting({
    platforms: [{ id: 'railway', key: 'railway/platform', name: 'Railway', hosts: [{ dir: '.' }] }],
    systems, files, runsOn: [],
  })
  assert.equal(whole.get('shared'), 'railway', 'a root config with nothing narrower runs the whole app')
})


test('multiple source paths can together account for a system', () => {
  const parents = planHosting({
    platforms: [{ id: 'render', key: 'docker/docker#render', hosts: [{ file: 'render/main.py' }, { dir: 'shared' }] }],
    systems: [{ id: 'renderCode', parentId: null }],
    files: [
      { id: 'r', relPath: 'render/main.py', systemId: 'renderCode' },
      { id: 's', relPath: 'shared/types.py', systemId: 'renderCode' },
      { id: 't', relPath: 'render/tests/test_main.py', systemId: 'renderCode' },
    ],
    runsOn: [],
  })
  assert.equal(parents.get('renderCode'), 'render')
})

test('a new outer platform takes an already placed Docker frame with its contents intact', () => {
  const nodes = [
    { id: 'docker', service: 'docker/docker', detectedBy: { instance: 'app' } },
    { id: 'kube', service: 'kubernetes/kubernetes' },
  ]
  const contents = [
    { infraId: 'docker', kind: 'hosts', detail: { dir: 'api' } },
    { infraId: 'kube', kind: 'hosts', detail: { dir: 'api', via: 'docker/docker#app' } },
  ]
  const saved = [{ nodeId: 'docker', parentNodeId: null }, { nodeId: 'api', parentNodeId: 'docker', parentNodeType: 'infra' }]
  assert.deepEqual([...incomingHostingParents(nodes, contents, systems, files, [], saved)], [['docker', 'kube']])
  // Once the Floor has saved the outer platform, it is placed: no second collection.
  assert.equal(incomingHostingParents(nodes, contents, systems, files, [], [...saved, { nodeId: 'kube', parentNodeId: null }]), undefined)
})

test('a host collects once: a saved frame, even one emptied on purpose, stays as authored', () => {
  const node = { id: 'host', service: 'azure/static-web-apps' }
  const contents = [{ infraId: 'host', kind: 'hosts', detail: { dir: 'api' } }]
  assert.deepEqual([...incomingHostingParents([node], contents, systems, files, [], [])], [['api', 'host']])
  // The saved layout row is the record that it was placed; it lives in the
  // project, so another machine or a reset browser profile agrees.
  assert.equal(incomingHostingParents([node], contents, systems, files, [], [{ nodeId: 'host', parentNodeId: null }]), undefined)
})

test('Confirm All packs final host sizes together and leaves saved systems and notes in place', () => {
  const node = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0 })
  const row = (nodeId, parentNodeId, positionX, positionY, width, height) =>
    ({ nodeId, parentNodeId, positionX, positionY, width, height, scale: 1, interiorScale: 1 })
  const layouts = [
    row('api', null, 0, 0, 850, 700), row('worker', null, 950, 0, 750, 850),
    row('shared', null, 0, 1000, 620, 420), row('note:sticky', null, 720, 1000, 260, 160),
  ]
  const ids = ['docker_api', 'docker_worker', 'fly', 'unknown']
  const infra = ids.map(id => ({ ...node(id), category: 'platform' }))
  const parents = planHosting({ platforms, systems, files, runsOn: [] })
  const { descriptors, geometryById, generatedLayoutNodeIds } = prepareFloorGeometry(
    [node('api'), node('worker'), node('shared')], [], infra, [], layouts, new Map(),
    [{ id: 'note:sticky', systemId: null, positionX: 0, positionY: 0 }], parents,
  )
  assert.deepEqual(descriptors.filter(d => d.parentId).map(d => [d.id, d.parentId]),
    [['docker_api', 'fly'], ['worker', 'docker_worker'], ['api', 'docker_api']])
  assert.ok(generatedLayoutNodeIds.has('api') && generatedLayoutNodeIds.has('worker'))
  assert.equal(geometryById.get('shared').y, 1000)
  assert.equal(geometryById.get('note:sticky').x, 720)
  const roots = descriptors.filter(d => !d.parentId)
  for (const [index, { id, geometry: a }] of roots.entries()) {
    for (const { id: other, geometry: b } of roots.slice(index + 1)) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x ||
        a.y + a.height <= b.y || b.y + b.height <= a.y, `${id} overlaps ${other}`)
    }
  }
})

test('a mapping review shows the hosts the agent chose, nested as on the Floor', () => {
  const node = (id, service, instance, extra = {}) => ({
    id, workspaceId: 'ws', name: id, infraType: '', category: 'platform', provider: '', service, subtype: '',
    status: 'proposed', detectedBy: instance ? { instance } : {}, positionX: 0, positionY: 0, ...extra,
  })
  const nodes = [
    node('docker_api', 'docker/docker', 'api'), node('railway', 'railway/railway'),
    node('vercel', 'vercel/vercel'), node('gone', 'fly/platform', '', { status: 'dismissed' }),
    node('pg', 'aws/rds', '', { category: 'database' }),
  ]
  const contents = [
    { id: 'c1', workspaceId: 'ws', infraId: 'railway', kind: 'hosts', name: 'api via api', detail: { dir: 'api', via: 'docker/docker#api' }, source: 'parser' },
    { id: 'c2', workspaceId: 'ws', infraId: 'vercel', kind: 'hosts', name: 'web', detail: { dir: 'web' }, source: 'parser' },
  ]
  const hosting = reviewHosting([
    { nodeId: 'p:api', hostRefId: 'docker_api', topLevel: true, rejected: false },
    { nodeId: 'p:routes', hostRefId: 'vercel', topLevel: false, rejected: false },
    { nodeId: 'p:old', hostRefId: 'gone', topLevel: true, rejected: false },
    { nodeId: 'p:no', hostRefId: 'vercel', topLevel: true, rejected: true },
    { nodeId: 'p:db', hostRefId: 'pg', topLevel: true, rejected: false },
  ], nodes, contents, 'ws')
  assert.deepEqual(hosting.infraNodes.map(n => n.id).sort(), ['docker_api', 'railway'],
    'the chosen host and the platform running it; no empty, dismissed or non-hosting frames')
  assert.deepEqual(hosting.infraContents.map(c => c.id), ['c1'], 'only nesting comes along, never folder claims')
  assert.deepEqual(hosting.dependencies.map(d => [d.src, d.dst]), [['p:api', 'docker_api']])

  const parents = incomingHostingParents(hosting.infraNodes, hosting.infraContents,
    [{ id: 'p:api', parentId: null }], [], hosting.dependencies, [])
  assert.equal(parents.get('p:api'), 'docker_api')
  assert.equal(parents.get('docker_api'), 'railway')
})

test('the review list starts folded and holds systems under their hosts', () => {
  const host = (id, name) => ({ id, name, category: 'platform', status: 'proposed' })
  const system = (systemKey, name, extra = {}) => ({ systemKey, name, parentRefType: 'scope', decision: 'pending', hostRefId: '', children: [], ...extra })
  const routes = system('routes', 'Routes', { parentRefType: 'proposed_system', parentRefId: 'api' })
  const api = system('api', 'API', { hostRefId: 'docker', children: [routes] })
  const web = system('web', 'Web')
  const sent = system('old', 'Old', { hostRefId: 'docker', decision: 'rejected' })
  const hosting = { infraNodes: [host('docker', 'Docker'), host('railway', 'Railway')], outer: new Map([['docker', 'railway']]) }
  const keys = expanded => reviewRows([api, web, sent], hosting, new Set(expanded)).map(row => `${'  '.repeat(row.depth)}${row.key}`)
  assert.deepEqual(keys([]), ['host:railway', 'web', 'old'], 'folded: the outer host and what no host runs')
  assert.deepEqual(keys(['host:railway', 'host:docker', 'api']),
    ['host:railway', '  host:docker', '    api', '      routes', 'web', 'old'])
  const rows = reviewRows([api, web, sent], hosting, new Set(['host:railway']))
  assert.equal(rows.find(row => row.key === 'host:railway').childCount, 1)
  assert.equal(rows.find(row => row.key === 'host:docker').childCount, 1, 'a sent-back system is not on its host')
})

test('a first arrangement treats a host as the systems it runs', () => {
  const node = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0 })
  const names = ['web', 'api', 'jobs', 'billing', 'search', 'docs', 'tools', 'tests']
  const fileOf = name => ({ id: `${name}.ts`, systemId: name, positionX: 0, positionY: 0 })
  const hosts = ['edge', 'functions'].map(id => ({ ...node(id), category: 'platform' }))
  // The agent put web on the edge host and api and jobs on functions.
  const parents = new Map([['web', 'edge'], ['api', 'functions'], ['jobs', 'functions']])
  // billing leans on api, which runs on functions; nothing else is connected.
  const dependencies = Array.from({ length: 6 }, () => ({ src: 'billing.ts', dst: 'api.ts' }))
  const placements = new Map()
  const first = prepareFloorGeometry(names.map(name => node(name)), names.map(fileOf), hosts, dependencies, [], placements, [], parents)

  const roots = first.descriptors.filter(d => !d.parentId)
  assert.deepEqual(roots.map(d => d.id).sort(), ['billing', 'docs', 'edge', 'functions', 'search', 'tests', 'tools'],
    'hosted systems are inside their hosts, not standing at the top level')
  // What billing leans on decides which host it settles beside.
  const apart = (geometry, a, b) => {
    const [p, q] = [geometry.get(a), geometry.get(b)]
    const dx = Math.max(0, p.x - (q.x + q.width * q.scale), q.x - (p.x + p.width * p.scale))
    const dy = Math.max(0, p.y - (q.y + q.height * q.scale), q.y - (p.y + p.height * p.scale))
    return Math.hypot(dx, dy)
  }
  assert.ok(apart(first.geometryById, 'billing', 'functions') < apart(first.geometryById, 'billing', 'edge'), 'billing sits by the host running api')
  const onEdge = prepareFloorGeometry(names.map(name => node(name)), names.map(fileOf), hosts,
    Array.from({ length: 6 }, () => ({ src: 'billing.ts', dst: 'web.ts' })), [], new Map(), [], parents)
  assert.ok(apart(onEdge.geometryById, 'billing', 'edge') < apart(onEdge.geometryById, 'billing', 'functions'), 'and by the host running web when it leans on web')
  for (const [index, { id, geometry: a }] of roots.entries()) {
    for (const { id: other, geometry: b } of roots.slice(index + 1)) {
      assert.ok(a.x + a.width * a.scale <= b.x || b.x + b.width * b.scale <= a.x ||
        a.y + a.height * a.scale <= b.y || b.y + b.height * b.scale <= a.y, `${id} overlaps ${other}`)
    }
  }
  // The frame is sized by what it holds, and nothing else moved in to fill a hole.
  const functions = first.geometryById.get('functions')
  for (const hosted of ['api', 'jobs']) {
    const inner = first.geometryById.get(hosted)
    assert.ok(inner.x + inner.width * inner.scale <= functions.width && inner.y + inner.height * inner.scale <= functions.height, `${hosted} fits in its host`)
  }

  // A review saves its systems but never a host frame. The frame stays put.
  const row = d => ({ nodeId: d.id, parentNodeId: null, positionX: d.geometry.x, positionY: d.geometry.y, width: d.geometry.width, height: d.geometry.height, scale: 1, interiorScale: 1 })
  const saved = first.descriptors.filter(d => names.includes(d.id)).map(row)
  const second = prepareFloorGeometry(names.map(name => node(name)), names.map(fileOf), hosts, dependencies, saved, placements, [], parents)
  for (const host of ['edge', 'functions']) {
    assert.deepEqual([second.geometryById.get(host).x, second.geometryById.get(host).y], [first.geometryById.get(host).x, first.geometryById.get(host).y], `${host} keeps its place`)
  }
})

test('a host in a reopened review finds its place once and keeps it when a system moves', () => {
  const node = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0 })
  const row = (nodeId, positionX, positionY) => ({ nodeId, parentNodeId: null, positionX, positionY, width: 320, height: 220, scale: 1, interiorScale: 1 })
  const hosts = [{ ...node('functions'), category: 'platform' }]
  const parents = new Map([['api', 'functions']])
  const systems = ['api', 'browser', 'docs'].map(id => node(id))
  const placements = new Map()
  // The review's saved rows: a hosted system is saved at the top level.
  const saved = [row('api', 12, 35), row('browser', 0, 0), row('docs', 400, 0)]
  const first = prepareFloorGeometry(systems, [], hosts, [], saved, placements, [], parents)
  const moved = [row('api', 12, 35), row('browser', 900, 700), row('docs', 400, 0)]
  const second = prepareFloorGeometry(systems, [], hosts, [], moved, placements, [], parents)
  assert.deepEqual([second.geometryById.get('functions').x, second.geometryById.get('functions').y],
    [first.geometryById.get('functions').x, first.geometryById.get('functions').y])
  // Put somewhere by hand, it stays there.
  placements.set('functions', { parentId: null, x: 1500, y: 40, arranged: true })
  const third = prepareFloorGeometry(systems, [], hosts, [], moved, placements, [], parents)
  assert.deepEqual([third.geometryById.get('functions').x, third.geometryById.get('functions').y], [1500, 40])
})

test('the Floor draws a host only when it holds something or was asked for', async () => {
  const { hostsOnMap } = await import('./hostingPlan.ts')
  const hosts = ['lambda', 'cloudfront', 'gateway', 'railway', 'docker'].map(id => ({ id }))
  const live = new Set(['lambda', 'cloudfront', 'gateway', 'railway', 'docker', 'api', 'web', 'gone'])
  const row = (nodeId, parentNodeId, nodeType = 'system') => ({ nodeId, parentNodeId, nodeType })
  // lambda holds a system, railway holds docker which holds one; the rest hold nothing.
  const layouts = [row('api', 'lambda'), row('docker', 'railway', 'infra'), row('web', 'docker'),
    row('cloudfront', null, 'infra'), row('note:1', 'gateway', 'note'), row('removed', 'gateway')]
  const none = new Set()
  assert.deepEqual([...hostsOnMap(hosts, layouts, undefined, live, none)].sort(), ['docker', 'lambda', 'railway'])
  // A host about to collect a system is drawn before any row says so.
  assert.deepEqual([...hostsOnMap(hosts, layouts, new Map([['gone', 'cloudfront']]), live, none)].sort(), ['cloudfront', 'docker', 'lambda', 'railway'])
  // Asked for, an empty host is drawn so systems can be dropped into it.
  assert.deepEqual([...hostsOnMap(hosts, layouts, undefined, live, new Set(['gateway']))].sort(), ['docker', 'gateway', 'lambda', 'railway'])
  // A host that only runs an empty host is empty too.
  assert.deepEqual([...hostsOnMap(hosts, [row('docker', 'railway', 'infra')], undefined, live, none)], [])
})

test('a gateway is never a host frame, in review or on the Floor', async () => {
  const { holdsSystems, roleLabel } = await import('./infraRoles.ts')
  assert.equal(holdsSystems({ category: 'platform', subtype: 'gateway' }), false)
  assert.equal(holdsSystems({ category: 'platform', subtype: 'cdn' }), true)
  assert.equal(holdsSystems({ category: 'platform' }), true)
  assert.equal(holdsSystems({ category: 'database' }), false)
  assert.equal(roleLabel({ category: 'platform', subtype: 'gateway' }), 'Gateway')
  assert.equal(roleLabel({ category: 'platform' }), 'Hosting')
  const host = (id, subtype = '') => ({ id, workspaceId: 'ws', name: id, infraType: '', category: 'platform', provider: '', service: id, subtype, status: 'confirmed', detectedBy: {}, positionX: 0, positionY: 0 })
  const shown = reviewHosting(
    [{ nodeId: 'a', hostRefId: 'gw', topLevel: true, rejected: false }, { nodeId: 'b', hostRefId: 'fn', topLevel: true, rejected: false }],
    [host('gw', 'gateway'), host('fn')], [], 'ws')
  assert.deepEqual(shown.infraNodes.map(node => node.id), ['fn'])
})
