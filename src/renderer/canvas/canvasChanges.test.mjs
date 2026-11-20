import assert from 'node:assert/strict'
import test from 'node:test'
import { canvasChanges, canvasSummary } from './canvasChanges.ts'

const summary = {
  since: 0, until: 10, edges: [{ srcId: 'a', dstId: 'b', change: 'added' }], counts: {}, sessions: [], empty: false,
  claims: [{ id: 'coupling', kind: 'system.coupling', title: 'Items now depends on Lookup' }, { id: 'uses', kind: 'infra.linked', title: 'Items now uses DynamoDB' }],
  systems: [{ id: 'sys_items', name: 'Items', change: 'created', actor: 'agent', ts: 1 }],
  meaning: [
    { kind: 'grouped', subjectId: 'sys_lookup', subjectLabel: 'Inventory Item Lookup', fileIds: ['f_lookup'], actor: 'agent', eventIds: [7], undoable: true },
    { kind: 'renamed', subjectId: 'sys_lookup', fromLabel: 'Inventory Item Lookup', toLabel: 'Inventory Item Search', actor: 'agent', eventIds: [8], undoable: true },
    { kind: 'renamed', subjectId: 'sys_old', fromLabel: 'Store', toLabel: 'Storage', actor: 'human', eventIds: [9], undoable: true },
    { kind: 'moved', subjectId: 'f_routes', subjectLabel: 'src/api/routes.py', fromId: 'sys_http', fromLabel: 'HTTP', toId: 'sys_items', toLabel: 'Items', fileIds: ['f_routes'], fileLabels: ['src/api/routes.py'], actor: 'agent', eventIds: [10], undoable: true },
  ],
  files: [
    { id: 'f_items', relPath: 'backend/handlers/items.py', change: 'created', systemName: 'Items' },
    { id: 'f_loose', relPath: 'tests/test_items.py', change: 'created' },
    { id: 'f_edit', relPath: 'infra/api_stack.py', change: 'updated', systemName: 'Infra' },
    { id: 'f_gone', relPath: 'src/low_stock.py', change: 'deleted', systemName: 'Items' },
  ],
  infraNodes: [{ id: 'infra_dynamo', name: 'Amazon DynamoDB', change: 'created', actor: 'agent', ts: 2 }],
  infra: [{ srcId: 'f_items', infraId: 'infra_dynamo', change: 'added' }],
}

test('only what appears, changes or leaves on the canvas is listed, grouped and in order', () => {
  const rows = canvasChanges(summary).map(row => [row.group, row.change, row.name, row.detail ?? ''])
  assert.deepEqual(rows, [
    ['systems', 'added', 'Inventory Item Search', '1 file grouped into it'],
    ['systems', 'added', 'Items', ''],
    ['systems', 'changed', 'Storage', 'renamed from Store'],
    ['files', 'added', 'items.py', 'in Items'],
    ['files', 'added', 'test_items.py', 'not in a system yet'],
    ['files', 'changed', 'routes.py', 'HTTP → Items'],
    ['files', 'removed', 'low_stock.py', 'from Items'],
    ['infrastructure', 'added', 'Amazon DynamoDB', ''],
  ])
})

test('a new file is shown in the system it is in now', () => {
  const rows = canvasChanges(summary, id => id === 'f_loose' ? 'Tests' : undefined)
  assert.equal(rows.find(row => row.name === 'test_items.py').detail, 'in Tests')
})

test('the canvas frames these rows in place of archd\'s claims, and meaning edits keep their undo', () => {
  const framed = canvasSummary(summary)
  assert.equal(framed.claims.length, 8)
  assert.ok(!framed.claims.some(claim => /depends on|now uses/.test(claim.title)))
  assert.deepEqual(framed.claims.find(claim => claim.title === 'Items').focusSystemIds, ['sys_items'])
  assert.deepEqual(framed.claims.find(claim => claim.title === 'Amazon DynamoDB').focusFileIds, ['infra_dynamo'])
  assert.deepEqual(canvasChanges(summary).find(row => row.name === 'Storage').undoEventIds, [9])
  assert.deepEqual(canvasChanges(null), [])
})
