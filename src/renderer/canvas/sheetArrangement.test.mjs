import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareFloorGeometry } from './scene/sceneGeometry.ts'
import { arrangeSheetRoots, gatherSheetRoots } from './sheetArrangement.ts'

const overlap = (a, b, gap = 0) => a.x < b.x + b.width + gap - 1e-3 && b.x < a.x + a.width + gap - 1e-3 && a.y < b.y + b.height + gap - 1e-3 && b.y < a.y + a.height + gap - 1e-3
const home = (x, y, gather = true) => ({ x, y, gather })
const boxes = (roots, spots) => roots.map(root => ({ id: root.id, width: root.width, height: root.height, ...(spots.get(root.id) ?? { x: root.x, y: root.y }) }))
const clear = (rects, gap) => rects.forEach((a, i) => rects.slice(i + 1).forEach(b => assert.ok(!overlap(a, b, gap), `${a.id} meets ${b.id}`)))

test('systems far apart on the Floor come together on a sheet, in the same directions, and never overlap', () => {
  const items = [
    { id: 'north', width: 800, height: 600, home: { x: 0, y: -9000 } }, { id: 'middle', width: 2000, height: 1200, home: { x: 100, y: 200 } },
    { id: 'east', width: 1500, height: 1000, home: { x: 7000, y: 300 } }, { id: 'south', width: 320, height: 220, home: { x: -200, y: 8000 } },
  ]
  const at = gatherSheetRoots(items, 96)
  const rects = items.map(item => ({ id: item.id, x: at.get(item.id).x - item.width / 2, y: at.get(item.id).y - item.height / 2, width: item.width, height: item.height }))
  clear(rects, 96)
  assert.ok(at.get('north').y < at.get('middle').y && at.get('south').y > at.get('middle').y && at.get('east').x > at.get('middle').x)
  const span = axis => Math.max(...rects.map(r => r[axis] + r[axis === 'x' ? 'width' : 'height'])) - Math.min(...rects.map(r => r[axis]))
  assert.ok(span('x') < 4200 && span('y') < 2600, `${span('x')} by ${span('y')}`)
})

test('any mix of sizes and places is clear of each other', () => {
  let seed = 7
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  for (let round = 0; round < 60; round++) {
    const roots = Array.from({ length: 2 + round % 14 }, (_, i) => ({ id: `r${i}`, x: 0, y: 0, width: 200 + random() * 2000, height: 100 + random() * 1200, placed: false, home: home(random() * 6000 - 3000, random() * 6000 - 3000, random() > 0.2) }))
    clear(boxes(roots, arrangeSheetRoots(roots, 96).spots), 95)
  }
  const same = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, x: 0, y: 0, width: 400, height: 300, placed: false, home: home(50, 50) }))
  clear(boxes(same, arrangeSheetRoots(same, 96).spots), 95)
})

test('moving one item by hand leaves the others where they were', () => {
  const roots = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, x: 0, y: 0, width: 500, height: 400, placed: false, home: home(i * 3000, i % 2 * 2500) }))
  const before = arrangeSheetRoots(roots, 96).spots
  const after = arrangeSheetRoots(roots.map(root => root.id === 'b' ? { ...root, placed: true, x: 9000, y: 9000 } : root), 96).spots
  for (const id of ['a', 'c', 'd']) assert.deepEqual(after.get(id), before.get(id))
})

test('an item the Floor does not have keeps its earlier place, or is left for the caller', () => {
  const root = (id, extra) => ({ id, x: 0, y: 0, width: 300, height: 200, placed: false, ...extra })
  const { spots, homeless } = arrangeSheetRoots([root('live', { home: home(0, 0) }), root('new'), root('known', { kept: { x: 900, y: 40 } })], 96)
  assert.deepEqual(homeless.map(item => item.id), ['new'])
  assert.deepEqual(spots.get('known'), { x: 900, y: 40 })
})

const system = (id, parentId = null) => ({ id, parentId, positionX: 0, positionY: 0, width: null, height: null })
const row = (nodeId, parentNodeId, positionX, positionY, width, height, interiorScale = 1) => ({ nodeId, parentNodeId, positionX, positionY, width, height, scale: 1, interiorScale })
const siblingsClear = (geometry, gap = 0) => {
  for (const ids of geometry.siblingsByParent.values()) clear(ids.map(id => ({ id, ...geometry.geometryById.get(id) })), gap)
  for (const { id, parentId } of geometry.descriptors) if (parentId) {
    const child = geometry.geometryById.get(id), parent = geometry.geometryById.get(parentId)
    assert.ok((child.x + child.width) * parent.interiorScale <= parent.width + 0.5 && (child.y + child.height) * parent.interiorScale <= parent.height + 0.5, `${id} leaves ${parentId}`)
  }
}
/** A system hemmed in by its neighbours, its contents already shrunk as far as they go, as in Max's river plan. */
const crowded = () => ({
  systems: [system('terrain'), system('rivers', 'terrain'), system('tiles', 'terrain'), system('rock', 'terrain'), system('old', 'rivers')],
  layouts: [row('terrain', null, 0, 0, 1524, 1030), row('rivers', 'terrain', 680, 34.8, 320, 269, 0.404), row('tiles', 'terrain', 12, 316, 988, 702), row('rock', 'terrain', 1012, 316, 500, 580), row('old', 'rivers', 30, 63, 476, 420)],
})
const planned = [1, 2, 3].map(n => ({ ...system(`planned:${n}`, 'rivers'), width: 476, height: 270 }))

test('new systems planned inside a crowded one never cover its neighbours', () => {
  const { systems, layouts } = crowded()
  const homes = new Map([['terrain', home(760, 515)]])
  const sheet = prepareFloorGeometry([...systems, ...planned], [], [], [], layouts, new Map(), [], new Map(), homes, new Set())
  siblingsClear(sheet)
  assert.equal(sheet.geometryById.get('rivers').interiorScale, 1)
  // Systems nothing was added to stay as they were.
  for (const id of ['tiles', 'rock']) assert.deepEqual([sheet.geometryById.get(id).x, sheet.geometryById.get(id).width], [layouts.find(item => item.nodeId === id).positionX, layouts.find(item => item.nodeId === id).width])
})

test('the same arriving on the Floor moves the crowded system clear and keeps its container', () => {
  const { systems, layouts } = crowded()
  const floor = prepareFloorGeometry([...systems, ...planned], [], [], [], layouts)
  siblingsClear(floor)
  assert.deepEqual([floor.geometryById.get('terrain').width, floor.geometryById.get('terrain').height], [1524, 1030])
})
