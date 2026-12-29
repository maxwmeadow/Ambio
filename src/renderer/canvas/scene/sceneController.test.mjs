import test from 'node:test'
import assert from 'node:assert/strict'
import { createSceneController } from './sceneController.ts'
import { prepareFloorGeometry, prepareFloorGeometrySteps, numericGeometryInput } from './sceneGeometry.ts'
import { sameGeometryInput } from './sceneInputs.ts'
import { FRAME_ITEM_GAP, frameContentInsets } from '../frameGeometry.ts'
import { projectFloorNodes, savedFrame } from '../floorSceneProjection.ts'
import { canvasScaleFixture } from '../../../../tests/fixtures/canvasScale.ts'
import { readFileSync } from 'node:fs'

const input = (count = 1) => ({ systems: [], infraNodes: [], dependencies: [], placements: new Map(),
  files: Array.from({ length: count }, (_, i) => ({ id: String(i), systemId: null, positionX: 1 + i * 300, positionY: 20, width: 220, height: 110 })),
  layouts: Array.from({ length: count }, (_, i) => ({ nodeId: String(i), parentNodeId: null, positionX: 1 + i * 300, positionY: 20, width: 220, height: 110, scale: 1, interiorScale: 1 })) })
const prepare = data => prepareFloorGeometry(data.systems, data.files, data.infraNodes, data.dependencies, data.layouts, data.placements, [], undefined, undefined, undefined, data.separateOverlaps)

test('Floor nesting fits unplaced systems around their contents and keeps that geometry on refresh', () => {
  const system = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0 })
  const file = (id, systemId) => ({ id, systemId, positionX: 0, positionY: 0 })
  const row = (nodeId, parentNodeId, positionX, positionY, width, height, scale = 1, interiorScale = 1) =>
    ({ nodeId, parentNodeId, positionX, positionY, width, height, scale, interiorScale })
  const neighbor = system('neighbor')
  const group = system('group')
  const neighborLayout = row(neighbor.id, null, 80, 80, 410, 290, 0.8, 0.9)
  const floor = (systems, files, layouts, placements = new Map()) =>
    prepare(numericGeometryInput(systems, files, [], [], layouts, placements, [], false, true))
  const toRow = ({ id, parentId, geometry: { x, y, width, height, scale, interiorScale } }) =>
    row(id, parentId, x, y, width, height, scale, interiorScale)

  const empty = floor([neighbor, group], [], [neighborLayout])
  const emptyGroup = empty.descriptors.find(node => node.id === group.id)
  assert.deepEqual([emptyGroup.geometry.width, emptyGroup.geometry.height], [320, 220])

  const moved = system('moved', group.id)
  const adopted = system('adopted', group.id)
  const files = [file('held', moved.id), file('incoming', moved.id), file('one', adopted.id), file('two', adopted.id)]
  const heldLayout = row('held', moved.id, 12, 40, 220, 110, 0.9)
  const systems = [neighbor, group, moved, adopted]
  const layouts = [neighborLayout, toRow(emptyGroup), heldLayout]
  const nested = floor(systems, files, layouts, empty.generatedPlacements)
  const geometry = id => nested.geometryById.get(id)
  assert.deepEqual(geometry(neighbor.id), empty.geometryById.get(neighbor.id))
  assert.deepEqual(geometry('held'), { x: 12, y: 40, width: 220, height: 110, scale: 0.9, interiorScale: 1 })

  for (const system of [moved, adopted]) {
    const frame = geometry(system.id)
    assert.equal(frame.width, 320)
    assert.ok(frame.height >= 220 && frame.height < 420)
    const insets = frameContentInsets(frame.height, 1, nested.worldScaleById.get(system.id))
    for (const child of files.filter(file => file.systemId === system.id)) {
      const bounds = geometry(child.id)
      assert.ok(bounds.y >= insets.top)
      assert.ok(bounds.x + bounds.width * bounds.scale + FRAME_ITEM_GAP <= frame.width)
      assert.ok(bounds.y + bounds.height * bounds.scale + FRAME_ITEM_GAP <= frame.height)
    }
  }
  assert.equal(geometry(group.id).width, 344)
  assert.ok(geometry(group.id).height < 650)
  const refreshed = floor(systems, files, nested.descriptors.map(toRow))
  assert.deepEqual(refreshed.geometryById, nested.geometryById)
  assert.equal(refreshed.generatedLayoutNodeIds.size, 0)
})

test('Floor clears overlap between reviewed systems and inferred repository frames', () => {
  const systems = [
    { id: 'reviewed', source: 'agent' },
    { id: 'repository-a', kind: 'repository', source: 'repository' },
    { id: 'repository-b', kind: 'repository', source: 'repository' },
    { id: 'repository-c', kind: 'repository', source: 'repository' },
    { id: 'adopted', kind: 'repository', source: 'user' },
  ].map(system => ({ ...system, parentId: null, positionX: 0, positionY: 0 }))
  const files = [{ id: 'remaining-source', systemId: 'repository-a', positionX: 0, positionY: 0 }]
  const layouts = [
    ['reviewed', null, 100, 120, 1200, 800, 1],
    ['repository-a', null, 700, 200, 2100, 1200, 0.8],
    ['repository-b', null, 900, 200, 2800, 1200, 1],
    ['repository-c', null, 4100, 200, 900, 1200, 1],
    ['adopted', null, 5300, 200, 900, 1200, 1],
    ['remaining-source', 'repository-a', 80, 160, 220, 110, 1],
  ].map(([nodeId, parentNodeId, positionX, positionY, width, height, scale]) => ({
    nodeId, parentNodeId, positionX, positionY, width, height, scale, interiorScale: 1,
  }))
  const inputFor = (rows, repair) => numericGeometryInput(systems, files, [], [], rows, new Map(), [], repair)
  const original = prepare(inputFor(layouts, false))
  const repaired = prepare(inputFor(layouts, true))
  assert.deepEqual([...repaired.resizedContainerIds].sort(), ['repository-a', 'repository-b'])
  for (const id of ['reviewed', 'repository-c', 'adopted', 'remaining-source']) {
    assert.deepEqual(repaired.geometryById.get(id), original.geometryById.get(id))
  }
  const roots = repaired.descriptors.filter(node => node.parentId === null)
  for (const [index, { geometry: a }] of roots.entries()) {
    for (const { geometry: b } of roots.slice(index + 1)) {
      assert.ok(a.x + a.width * a.scale <= b.x || b.x + b.width * b.scale <= a.x ||
        a.y + a.height * a.scale <= b.y || b.y + b.height * b.scale <= a.y)
    }
  }
  const saved = layouts.map(row => {
    const { x, y } = repaired.geometryById.get(row.nodeId)
    return { ...row, positionX: x, positionY: y }
  })
  assert.equal(prepare(inputFor(saved, true)).resizedContainerIds.size, 0)
})

const overlapping = prepared => {
  const pairs = []
  for (const siblings of prepared.siblingsByParent.values()) for (const [index, a] of siblings.entries()) for (const b of siblings.slice(index + 1)) {
    const [A, B] = [a, b].map(id => prepared.geometryById.get(id))
    if (A.x + A.width * A.scale - B.x > 0.5 && B.x + B.width * B.scale - A.x > 0.5 &&
      A.y + A.height * A.scale - B.y > 0.5 && B.y + B.height * B.scale - A.y > 0.5) pairs.push(`${a} ${b}`)
  }
  return pairs
}
const row = (nodeId, positionX, positionY, width, height, parentNodeId = null, placedBy = 'auto', updatedAt = 1) =>
  ({ nodeId, nodeType: 'system', parentNodeId, positionX, positionY, width, height, scale: 1, interiorScale: 1, placedBy, updatedAt })
const system = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0, width: null, height: null, source: 'agent' })
const floor = (systems, files, rows, placements = new Map()) => numericGeometryInput(systems, files, [], [], rows, placements, [], true, true)
const file = (id, systemId) => ({ id, systemId, positionX: 0, positionY: 0, width: null, height: null })

test('systems an agent adds one after another each get their own place, whatever order their ids sort in', () => {
  const rows = [row('b-saved', 0, 0, 1200, 900)]
  const placements = new Map()
  // The spot given to `z` is taken when `m` and then `a`, which sort before it, look for theirs.
  for (const ids of [['z'], ['z', 'm'], ['z', 'm', 'a']]) {
    const data = floor([system('b-saved'), ...ids.map(id => system(id))], [], rows, placements)
    // Without the final separation: the places themselves must differ.
    const prepared = prepare({ ...data, separateOverlaps: false, placements })
    assert.deepEqual(overlapping(prepared), [])
  }
})

test('a system Ambio has not saved yet does not grow over its neighbours as files arrive', () => {
  const rows = [row('home', 0, 0, 1200, 900), row('below', 1296, 500, 1200, 900)]
  const placements = new Map([['new', { parentId: null, x: 1296, y: 0 }]])
  const files = Array.from({ length: 20 }, (_, index) => file('f' + index, 'new'))
  const prepared = prepare({ ...floor([system('home'), system('below'), system('new')], files, rows, placements), separateOverlaps: false, placements })
  assert.deepEqual(overlapping(prepared), [])
})

test('a saved map with overlapping systems is separated at every level, once, moving as little as it can', () => {
  const systems = [system('colonist'), system('saving'), system('shelter'), system('farming'), system('far'), system('format', 'saving'), system('contents', 'saving')]
  const rows = [
    row('colonist', -103, 2381, 1988, 1262), row('saving', 1688, 1400, 1096, 1414), row('shelter', 1688, 1400, 476, 523),
    row('farming', 1688, 1400, 832, 682), row('far', 6000, 0, 800, 600),
    row('format', 476, 60, 476, 513, 'saving'), row('contents', 144, 548, 940, 800, 'saving'),
  ]
  const prepared = prepare(floor(systems, [], rows))
  assert.deepEqual(overlapping(prepared), [])
  assert.equal(prepared.geometryById.get('colonist').x, -103, 'the largest keeps its place')
  assert.ok(!prepared.resizedContainerIds.has('far') && !prepared.resizedContainerIds.has('colonist'))
  const saved = rows.map(before => {
    const { x, y, width, height, interiorScale } = prepared.geometryById.get(before.nodeId)
    return { ...before, positionX: x, positionY: y, width, height, interiorScale }
  })
  const again = prepare(floor(systems, [], saved))
  assert.equal(again.resizedContainerIds.size, 0, 'nothing moves the next time')
})

test('a map with no saved layout puts nothing on top of a large system', () => {
  const systems = [system('commerce'), ...['orders', 'carts', 'prices', 'stock'].map(id => system(id, 'commerce')), system('storage'), system('web')]
  const files = systems.flatMap(({ id }) => id === 'commerce' ? [] : Array.from({ length: 6 }, (_, index) => file(id + index, id)))
  assert.deepEqual(overlapping(prepare(floor(systems, files, []))), [])
})

test('what you placed keeps its place, unless it lies under the title of its system', () => {
  const systems = [system('a'), system('b')]
  const files = [file('title', 'b'), file('first', 'b')]
  const rows = [row('a', 0, 0, 3000, 2000), row('b', 2900, 0, 500, 400, null, 'hand'),
    { ...row('title', 0, 0, 220, 110, 'b', 'hand'), nodeType: 'file' }, { ...row('first', 12, 60, 220, 110, 'b'), nodeType: 'file' }]
  const prepared = prepare(floor(systems, files, rows))
  assert.deepEqual(overlapping(prepared), [])
  assert.equal(prepared.geometryById.get('b').x, 2900)
  assert.equal(prepared.geometryById.get('first').x, 12)
  assert.ok(prepared.geometryById.get('title').y >= 12)
})

test('numeric extraction matches frozen output from the pre-refactor layout', () => {
  const fixtures = JSON.parse(readFileSync(new URL('./sceneGeometry.fixtures.json', import.meta.url), 'utf8'))
  for (const fixture of fixtures.cases) {
    const result = prepareFloorGeometry(fixture.systems, fixture.files, fixture.infra, fixture.dependencies, fixture.layouts, new Map())
    const actual = JSON.parse(JSON.stringify({ descriptors: result.descriptors, generated: [...result.generatedLayoutNodeIds].sort(),
      resized: [...result.resizedContainerIds].sort(), placements: [...result.generatedPlacements] }))
    assert.deepEqual(actual, fixture.expected, fixture.name)
    const numeric = numericGeometryInput(fixture.systems, fixture.files, fixture.infra, fixture.dependencies, fixture.layouts, new Map())
    assert.deepEqual(prepare(numeric), result, `${fixture.name}: transfer projection preserves geometry`)
  }
})
test('source/save echoes reuse numeric preparation; actual geometry and workspace inputs still invalidate it', () => {
  const data = input(3), first = numericGeometryInput(data.systems, data.files, data.infraNodes, data.dependencies, data.layouts, data.placements)
  const echo = numericGeometryInput(data.systems, data.files.map(file => ({ ...file, positionX: 999, width: 900, indexedAt: 100 })), [],
    [{ src: '0', dst: '1' }], [...data.layouts].reverse().map(row => ({ ...row, updatedAt: 200 })), data.placements)
  assert.equal(sameGeometryInput(first, echo), true)
  assert.equal(sameGeometryInput(first, { ...echo, layouts: echo.layouts.map(row => ({ ...row, interiorScale: .8 })) }), false)
  assert.equal(sameGeometryInput(first, { ...echo, layouts: echo.layouts.slice(1) }), false)
  assert.equal(sameGeometryInput(first, { ...echo, placements: new Map([['0', { parentId: null, x: 3, y: 4 }]]) }), false)
})
test('superseded jobs and late worker replies cannot publish over a newer model', async () => {
  const messages = [], port = { postMessage: data => messages.push(data), terminate() {}, onmessage: null, onerror: null }
  const controller = createSceneController(() => port)
  const first = controller.prepare('floor', input())
  const cancelled = assert.rejects(first, { name: 'AbortError' })
  const second = controller.prepare('floor', input(2))
  await cancelled
  let published = false
  second.then(() => { published = true })
  port.onmessage({ data: { op: 'prepared', channel: 'floor', token: messages[0].token, geometry: 'stale' } })
  await Promise.resolve(); assert.equal(published, false)
  const latest = messages.findLast(m => m.op === 'prepare')
  port.onmessage({ data: { op: 'prepared', channel: 'floor', token: latest.token, geometry: 'current' } })
  assert.equal(await second, 'current')
  controller.stop()
})
test('crash rejects pending jobs; restart uses a new token and visibility subscription survives', async () => {
  const ports = [], events = []
  const controller = createSceneController(() => {
    const port = { postMessage(data) { this.last = data }, terminate() {}, onmessage: null, onerror: null }
    ports.push(port); return port
  })
  const stop = controller.subscribe(data => events.push(data), () => events.push('crash'))
  const first = controller.prepare('sheet', input()), failed = assert.rejects(first, /worker stopped/)
  const token = ports[0].last.token
  ports[0].onerror({}); await failed
  controller.restart()
  const second = controller.prepare('sheet', input())
  assert.ok(ports[1].last.token > token)
  ports[1].onmessage({ data: { scene: 2, request: 1 } })
  ports[1].onmessage({ data: { op: 'prepared', channel: 'sheet', token: ports[1].last.token, geometry: 'recovered' } })
  assert.equal(await second, 'recovered')
  assert.deepEqual(events, ['crash', { scene: 2, request: 1 }])
  stop(); controller.stop()
})
test('small worker fallback is asynchronous and preserves geometry; large fallback refuses a UI-thread rebuild', async () => {
  const controller = createSceneController(() => { throw Error('unavailable') })
  const data = input(4)
  let settled = false
  const small = controller.prepare('floor', data).then(value => { settled = true; return value })
  await Promise.resolve(); assert.equal(settled, false)
  assert.deepEqual(await small, prepare(data))
  assert.equal((await controller.prepare('floor', input(1500))).descriptors.length, 1500, 'authored rows do not count as a second set of scene entities')
  await assert.rejects(controller.prepare('floor', input(2001)), /Background canvas preparation is unavailable/)
  controller.stop()
})
test('large numeric preparation yields before completion and preserves authored frames', () => {
  const data = input(1000)
  const steps = prepareFloorGeometrySteps(data.systems, data.files, data.infraNodes, data.dependencies, data.layouts, data.placements)
  assert.equal(steps.next().done, false)
  let result
  do { result = steps.next() } while (!result.done)
  const first = result.value.descriptors.find(d => d.id === '0')
  assert.deepEqual(first.geometry, { x: 1, y: 20, width: 220, height: 110, scale: 1, interiorScale: 1 })
})

test('an unresponsive cancelled primitive is terminated instead of starving the newer model indefinitely', async () => {
  let terminated = false
  const controller = createSceneController(() => ({ postMessage() {}, terminate() { terminated = true }, onmessage: null, onerror: null }), { cancelTimeoutMs: 10 })
  const first = controller.prepare('floor', input())
  const cancelled = assert.rejects(first, { name: 'AbortError' })
  const second = controller.prepare('floor', input(2))
  await cancelled
  await assert.rejects(second, /did not yield/)
  assert.equal(terminated, true)
  controller.stop()
})

test('invalid legacy dimensions retain semantic fallbacks during numeric transfer', () => {
  const data = input(1)
  data.files[0].width = 450
  data.layouts[0].width = 0
  const numeric = numericGeometryInput(data.systems, data.files, data.infraNodes, data.dependencies, data.layouts, data.placements)
  assert.deepEqual(prepare(numeric), prepare(data))
})


test('large geometry uploads are acknowledged, bounded and superseded independently of late transfer replies', async () => {
  const messages = [], port = { postMessage: data => messages.push(data), terminate() {}, onmessage: null, onerror: null }
  const controller = createSceneController(() => port)
  const first = controller.prepare('floor', input(3000))
  const aborted = assert.rejects(first, { name: 'AbortError' })
  const old = messages[0]
  assert.equal(old.op, 'prepare-start')
  port.onmessage({ data: { op: 'prepare-input-next', channel: 'floor', token: old.token } })
  assert.equal(messages.at(-1).op, 'prepare-chunk')
  assert.equal(messages.at(-1).chunk.rows.length, 512)
  const second = controller.prepare('floor', input(4000))
  await aborted
  const latest = messages.at(-1), count = messages.length
  port.onmessage({ data: { op: 'prepare-input-next', channel: 'floor', token: old.token } })
  assert.equal(messages.length, count)
  port.onmessage({ data: { op: 'prepare-cancelled', token: old.token } })
  port.onmessage({ data: { op: 'prepared-start', channel: 'floor', token: latest.token } })
  port.onmessage({ data: { op: 'prepared-chunk', channel: 'floor', token: latest.token,
    chunk: { field: 'geometryById', kind: 'map', rows: [['current', { x: 42 }]] } } })
  port.onmessage({ data: { op: 'prepared', channel: 'floor', token: old.token, geometry: 'stale' } })
  port.onmessage({ data: { op: 'prepared', channel: 'floor', token: latest.token } })
  assert.equal((await second).geometryById.get('current').x, 42)
  controller.stop()
})

test('new visibility scenes replace in-flight uploads, including a large-to-small transition', () => {
  const messages = [], port = { postMessage: data => messages.push(data), terminate() {}, onmessage: null, onerror: null }
  const controller = createSceneController(() => port)
  const records = Array.from({ length: 3000 }, (_, id) => ({ id: String(id) }))
  controller.post({ op: 'scene', scene: 1, records, relationships: [] })
  const first = messages[0]
  assert.equal(first.op, 'scene-start')
  controller.post({ op: 'scene', scene: 2, records: [], relationships: [] })
  const count = messages.length
  port.onmessage({ data: { op: 'scene-input-next', token: first.token } })
  assert.equal(messages.length, count)
  assert.equal(messages.at(-1).scene, 2)
  controller.stop()
})

test('a map saved as it is drawn settles, however deep it is nested', () => {
  for (const depth of [2, 8, 16, 30]) {
    const { systems, files, floorLayouts } = canvasScaleFixture({ entities: 210, visibleSystems: 30, depth })
    let layouts = floorLayouts, placements = new Map(), moved = Infinity
    for (let pass = 0; pass < 12 && moved > 0; pass++) {
      const input = numericGeometryInput(systems, files, [], [], layouts, placements, [], true, true)
      const geometry = prepare(input)
      placements = new Map(geometry.generatedPlacements)
      const drawn = new Map(projectFloorNodes({ systems, files, infraNodes: [], ...geometry, currentZoom: 1 }).map(node => [node.id, savedFrame(node)]))
      moved = 0
      layouts = layouts.map(row => {
        if (!geometry.resizedContainerIds.has(row.nodeId)) return row
        const { x, y, width, height, scale, interiorScale } = drawn.get(row.nodeId)
        const next = { ...row, positionX: x, positionY: y, width, height, scale, interiorScale, placedBy: 'auto' }
        // Rounding in the last digits is not a move.
        const same = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a))
        if (!['positionX', 'positionY', 'width', 'height', 'scale', 'interiorScale'].every(key => same(row[key], next[key]))) moved++
        return next
      })
    }
    assert.equal(moved, 0, `${depth} deep`)
  }
})
