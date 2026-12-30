import assert from 'node:assert/strict'
import test from 'node:test'
import { workOrderNotice } from './workOrderNotice.ts'

const order = (patch = {}) => ({
  id: 'wo1', workspaceId: 'ws', sheetId: 's', sentSheetName: 'Payment flow', note: 'Build it', deliveryMode: 'open',
  status: 'queued', deliveredTo: null, createdAt: 1, ...patch,
})
const answered = (patch = {}, reply = {}) => order({ status: 'answered', reply: { agent: 'codex', body: '\nAdded the **Payments** system.\n\nDetails', createdAt: 9, ...reply }, ...patch })

test('only a reply says so, once', () => {
  assert.equal(workOrderNotice(undefined, order()), null)
  const claimed = order({ status: 'delivered', agent: 'codex' })
  assert.equal(workOrderNotice(order(), claimed), null)
  assert.deepEqual(workOrderNotice(claimed, answered()), { title: 'Codex finished', body: 'Payment flow\nAdded the Payments system.' })
  assert.equal(workOrderNotice(answered(), answered()), null)
  // A second reply after a reopen is news again.
  assert.equal(workOrderNotice(answered(), answered({}, { body: 'Fixed.', createdAt: 12 })).body, 'Payment flow\nFixed.')
})

test('the agents Ambio runs are told of by the host, not here', () => {
  assert.equal(workOrderNotice(order(), answered({ deliveryMode: 'addressed' })), null)
})

test("the person's own review and cancelling say nothing", () => {
  assert.equal(workOrderNotice(answered(), answered({ review: { id: 'r', decision: 'accepted', note: '', createdAt: 10 } })), null)
  assert.equal(workOrderNotice(order(), order({ status: 'cancelled' })), null)
})

test('an order without a sheet is named by its note', () => {
  assert.equal(workOrderNotice(undefined, answered({ sentSheetName: undefined, note: 'Make the code match the map' })).body.split('\n')[0], 'Make the code match the map')
})
