import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeFloorLayoutUpdates, mergeLayoutParents, placedByForAutoWrite } from './floorLayoutUpdates.ts'
const row = (id, extra = {}) => ({ nodeId: id, nodeType: 'file', workspaceId: 'demo', parentNodeId: 'parent',
  parentNodeType: 'system', containmentKind: 'part_of', positionX: 10, positionY: 20, width: 220, height: 110, scale: 1, interiorScale: 1, updatedAt: 1, ...extra })
test('timestamp-only layout echoes preserve geometry collections and semantic node identities', () => {
  const current = [row('a'), row('b')]
  assert.equal(mergeFloorLayoutUpdates(current, [row('b', { updatedAt: 22 }), row('a', { updatedAt: 23 })]), current)
  const files = [{ id: 'a', systemId: 'parent' }, { id: 'b', systemId: 'parent' }]
  assert.equal(mergeLayoutParents(files, new Map([['file:a', row('a')]]), 'file'), files)
  const moved = mergeLayoutParents(files, new Map([['file:a', row('a', { parentNodeId: 'other' })]]), 'file')
  assert.equal(moved[0].systemId, 'other'); assert.equal(moved[1], files[1])
  assert.equal(mergeLayoutParents(files, new Map([['file:a', row('a', { parentNodeId: 'infra', containmentKind: 'hosted_by' })]]), 'file'), files)
})
test('real changes and appended rows preserve stable order and do not corrupt cached lookup indexes', () => {
  const current = [row('a'), row('b')]
  const next = mergeFloorLayoutUpdates(current, [row('a', { positionX: 99 }), row('c')])
  assert.deepEqual(next.map(n => n.nodeId), ['a', 'b', 'c'])
  assert.equal(next[1], current[1]); assert.equal(current[0].positionX, 10)
  assert.equal(mergeFloorLayoutUpdates(next, [row('c', { updatedAt: 100 })]), next)
  assert.equal(mergeFloorLayoutUpdates(current, [row('a', { updatedAt: 100 })]), current)
})

test('a gap closed behind a departing member reaches the live Floor, and who placed a row is not an echo', () => {
  // archd closed the gap Restock left: Pantry Reminders slid left and the
  // frame tightened. The patch carries exactly those rows.
  const current = [row('alerts', { nodeType: 'system', width: 524, placedBy: 'auto' }), row('reminders', { nodeType: 'system', positionX: 268, placedBy: 'auto' })]
  const next = mergeFloorLayoutUpdates(current, [
    row('alerts', { nodeType: 'system', width: 268, placedBy: 'auto', updatedAt: 9 }),
    row('reminders', { nodeType: 'system', positionX: 12, placedBy: 'auto', updatedAt: 9 }),
  ])
  assert.deepEqual(next.map(n => [n.nodeId, n.positionX, n.width]), [['alerts', 10, 268], ['reminders', 12, 220]])
  const handed = mergeFloorLayoutUpdates(next, [{ ...next[1], placedBy: 'hand' }])
  assert.equal(handed[1].placedBy, 'hand')
})

test('Ambio writes a first placement as its own and keeps a placement you made yours', () => {
  const placedBy = placedByForAutoWrite([row('mine', { placedBy: 'hand' }), row('ambio', { placedBy: 'auto' })])
  assert.equal(placedBy('file', 'mine'), 'hand')
  assert.equal(placedBy('file', 'ambio'), 'auto')
  assert.equal(placedBy('file', 'new'), 'auto')
  assert.equal(placedBy('system', 'mine'), 'auto')
})
