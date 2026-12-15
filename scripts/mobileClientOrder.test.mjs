import assert from 'node:assert/strict'
import test from 'node:test'
import { clientOrder, dragSlot, edgeStep, moveClient, SLOT } from '../mobile/src/ui/clientOrder.ts'

test('the drop target stays put across finger jitter and advances with edge scroll', () => {
  let slot = 0
  const crossings = []
  for (const x of [SLOT - 1, SLOT + 2, SLOT + 5, SLOT - 2, SLOT + 1, SLOT - 6]) {
    const next = dragSlot(x, 0, 4, slot)
    if (next !== slot) crossings.push(next)
    slot = next
  }
  assert.deepEqual(crossings, [1, 0])
  assert.equal(dragSlot(20, SLOT * 2, 4, 0), 2)
  assert.equal(dragSlot(20, SLOT * 4, 4, 2), 3)
})
import { ROUTES } from '../src/shared/remote/routes.ts'

test('holding at the left edge can move the last client to first with a stationary finger', () => {
  const visible = [...ROUTES.map(route => route.client).filter(id => id !== 'grok'), 'grok']
  const width = SLOT * 4
  let offset = visible.length * SLOT - width
  const finger = 18
  assert.ok(dragSlot(finger, offset, visible.length) > 0)
  for (let i = 0; i < 90; i++) offset = Math.max(0, offset + edgeStep(finger, width))
  const reordered = moveClient(visible, visible, 'grok', dragSlot(finger, offset, visible.length))
  assert.deepEqual(reordered, ['grok', ...visible.slice(0, -1)])
  assert.deepEqual(clientOrder(reordered, visible), reordered)
  assert.equal(edgeStep(width / 2, width), 0)
  assert.ok(edgeStep(width, width) > 0)
  assert.equal(dragSlot(width, visible.length * SLOT - width, visible.length), visible.length - 1)
})

test('reordering preserves absent clients and appends newly offered ones only once', () => {
  const saved = ['claude-code', 'muse', 'codex', 'grok']
  const offered = ['claude-code', 'codex', 'grok', 'another-client']
  const order = clientOrder(saved, offered)
  assert.deepEqual(moveClient(order, offered, 'grok', 0), ['grok', 'muse', 'claude-code', 'codex', 'another-client'])
  assert.deepEqual(moveClient(order, offered, 'claude-code', 3), ['codex', 'muse', 'grok', 'another-client', 'claude-code'])
  assert.equal(moveClient(order, offered, 'muse', 1), order)
  assert.equal(moveClient(order, offered, 'grok', -1), order)
})
