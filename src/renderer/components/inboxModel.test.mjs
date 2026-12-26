import assert from 'node:assert/strict'
import test from 'node:test'
import { listedConversations, conversations, canvasReference, codeReference, referenceLines, referenceTarget, messageReferences, inboxStatus } from './inboxModel.ts'
test('attached lines of code are a file reference that also names the lines', () => {
  const lines = codeReference('file-1', 'mobile/hooks/useDeviceSensors.ts', { start: 12, end: 20 })
  assert.deepEqual(referenceTarget(lines), { id: 'file-1', label: 'mobile/hooks/useDeviceSensors.ts:12-20' })
  assert.deepEqual(referenceLines(lines), { start: 12, end: 20 })
  assert.ok(lines.startsWith('ambio://file/file-1?'))
  assert.deepEqual(referenceLines(codeReference('file-1', 'a.ts', { start: 7, end: 7 })), { start: 7, end: 7 })
  // The whole file is the same reference selecting it on the map makes, so the two never both attach.
  assert.equal(codeReference('file-1', 'a.ts'), canvasReference('file', 'file-1', 'a.ts'))
  assert.equal(referenceLines(codeReference('file-1', 'a.ts')), null)
  assert.equal(referenceLines('ambio://system/s?lines=1-2'), null)
  assert.equal(referenceLines('ambio://file/f?lines=9-3'), null)
})
test('canvas references keep identity separate from mutable, Unicode display labels', () => {
  const first = canvasReference('file', 'stable/identifier', 'src/日本語 & payments.ts')
  assert.deepEqual(referenceTarget(first), { id: 'stable/identifier', label: 'src/日本語 & payments.ts' })
  assert.equal(referenceTarget(canvasReference('file', 'stable/identifier', 'renamed')).id, referenceTarget(first).id)
  assert.equal(referenceTarget(canvasReference('planned', 'plan', 'Plan')).id, 'planned:plan')
  assert.deepEqual(messageReferences('malformed'), [])
})
test('a claim is never displayed as proof that the agent is actively working', () => {
  assert.equal(inboxStatus({ status: 'delivered', agent: 'Codex', leaseExpiresAt: 200 }, 100), 'Picked up by Codex')
  assert.equal(inboxStatus({ status: 'delivered', agent: 'Claude Code', deliveredTo: 'a1234567-1111', leaseExpiresAt: 200 }, 100), 'Picked up by Claude Code')
  assert.equal(inboxStatus({ status: 'delivered', leaseExpiresAt: 200 }, 201), 'Not started')
  assert.equal(inboxStatus({ status: 'answered' }), 'Answered')
  assert.equal(inboxStatus({ status: 'answered', review: { decision: 'accepted' } }), 'Accepted')
})

test('every listed conversation shows once, with its own start, whatever messages are loaded', () => {
  const record = (id, startedAt, lastAt, more = {}) => ({ id, title: `First words of ${id}`, turns: 40, startedAt, lastAt, lastId: `${id}-last`, status: 'answered', ...more })
  const turn = (threadId, createdAt, more = {}) => ({ id: `${threadId}@${createdAt}`, threadId, note: `Words at ${createdAt}`, createdAt, status: 'answered', ...more })
  const records = [record('busy', 5, 100, { repliedAt: 101 }), record('quiet', 1, 20), record('held', 2, 30, { status: 'delivered', leaseExpiresAt: 1_000 })]
  const from = messages => listedConversations(records, conversations(messages, 500), 500)
  const before = from([turn('busy', 90), turn('busy', 100)])
  assert.deepEqual(before.map(item => [item.id, item.title, item.startedAt, item.lastAt, item.stage]), [
    ['busy', 'First words of busy', 5, 100, 'answered'], ['held', 'First words of held', 2, 30, 'working'], ['quiet', 'First words of quiet', 1, 20, 'answered'],
  ])
  assert.deepEqual(from([turn('busy', 50), turn('busy', 90), turn('busy', 100)]), before, 'reading earlier messages changes nothing')
  // A turn just sent, to one listed and one not listed yet, shows before the list is read again.
  const after = from([turn('quiet', 400, { status: 'queued' }), turn('new', 450, { status: 'queued' })])
  assert.deepEqual(after.map(item => [item.id, item.startedAt, item.stage]).slice(0, 2), [['new', 450, 'waiting'], ['quiet', 1, 'waiting']])
})
