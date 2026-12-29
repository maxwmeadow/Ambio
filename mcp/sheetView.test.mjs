import assert from 'node:assert/strict'
import test from 'node:test'
import { pendingChanges, sheetChanges } from './sheetView.ts'

const record = {
  sheet: { name: 'Shoreline', revision: 3 },
  planned: [
    { id: 'p1', kind: 'system', name: 'Water', approvalStatus: 'pending' },
    { id: 'p2', kind: 'file', name: 'Lily pads', approvalStatus: 'pending' },
    { id: 'p3', kind: 'system', name: 'Reeds', approvalStatus: 'approved' },
  ],
  elements: [
    { id: 'e1', systemId: 'ui', label: 'UI', approvalStatus: 'pending' },
    { id: 'e2', systemId: 'api', label: 'API', renameStatus: 'pending', proposedName: 'Gateway' },
    { id: 'e3', systemId: 'db', label: 'DB' },
  ],
  plannedEdges: [
    { id: 'g1', kind: 'CALLS', srcPlanned: 'p1', dstPlanned: 'p3', approvalStatus: 'pending' },
    { id: 'g2', kind: 'CALLS', srcPlanned: 'p1', dstPlanned: 'p2', approvalStatus: 'pending' },
  ],
}
const nameOf = id => ({ ui: 'App / UI', api: 'App / API' })[id] ?? ''
const keys = members => pendingChanges(record, nameOf, members).map(item => `${item.kind}:${item.id}`)

test('a yes to the plan covers everything that waits on it', () => {
  assert.deepEqual(keys(), ['addition:p1', 'addition:p2', 'move:e1', 'rename:e2', 'relationship:g1', 'relationship:g2'])
  assert.match(sheetChanges(record, nameOf), /6 still wait;.*edit_sheet approve/)
})

test('a yes to part of it covers that, and the connections it completes', () => {
  assert.deepEqual(keys(['water', 'UI']), ['addition:p1', 'move:e1', 'relationship:g1'])
  assert.throws(() => keys(['Willows']), /"Willows" waits on this sheet. Waiting: Water, Lily pads/)
})
