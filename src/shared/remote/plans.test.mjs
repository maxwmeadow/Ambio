import assert from 'node:assert/strict'
import test from 'node:test'
import { parsePlans, parsePlanView, relationshipWords } from './plans.ts'

test('a plan keeps the changes it can read', () => {
  const plan = parsePlanView({ workspaceId: 'ws', sheetId: 's', name: 'Replay', revision: 3, items: [
    { key: 'planned:p', kind: 'addition', title: 'Add replay.ts', asksWhy: true, detail: 'File' },
    { key: 'x', kind: 'teleport', title: 'Odd' },
  ] })
  assert.deepEqual(plan.items, [{ key: 'planned:p', kind: 'addition', title: 'Add replay.ts', asksWhy: true, detail: 'File' }])
  assert.equal(parsePlanView({ name: 'No sheet' }), null)
})

test('the plan list keeps only plans with something waiting', () => {
  assert.deepEqual(parsePlans([{ workspaceId: 'ws', sheetId: 's', name: 'A', pending: 2, updatedAt: 1 }, { workspaceId: 'ws', sheetId: 't', name: 'B', pending: 0 }]).map(plan => plan.sheetId), ['s'])
  assert.deepEqual(parsePlans({ error: 'old computer' }), [])
  assert.equal(relationshipWords('CALLS'), 'calls')
})
