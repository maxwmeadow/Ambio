import assert from 'node:assert/strict'
import test from 'node:test'
import { workOrderStage, workOrderStageCounts } from './inboxModel.ts'

test('every work order lands in one stage, matching what the inbox says about it', () => {
  const now = 1000
  const orders = [
    { status: 'queued' },
    { status: 'delivered', leaseExpiresAt: 2000 },
    { status: 'delivered', leaseExpiresAt: 500 }, // claim expired: available again
    { status: 'queued', review: { decision: 'reopened' } },
    { status: 'answered' },
    { status: 'answered', review: { decision: 'accepted' } },
    { status: 'cancelled' },
  ]
  assert.deepEqual(orders.map(order => workOrderStage(order, now)),
    ['waiting', 'working', 'waiting', 'waiting', 'answered', 'accepted', 'cancelled'])
  assert.deepEqual(workOrderStageCounts(orders, now), { waiting: 3, working: 1, accepted: 1, answered: 1, cancelled: 1 })
})

test('only a /plan turn is labelled; any other turn is just what the person wrote', async () => {
  const { turnLabel } = await import('./inboxModel.ts')
  assert.deepEqual([true, false, undefined].map(turnLabel), ['Plan', '', ''])
})

test('a turn reads as the person wrote it, and says whether it was sent with /plan', async () => {
  const { turnRequest } = await import('./inboxModel.ts')
  assert.deepEqual(turnRequest({ note: 'Why is checkout slow?' }), { plan: false, text: 'Why is checkout slow?' })
  assert.deepEqual(turnRequest({ note: 'Split the store', plan: true }), { plan: true, text: 'Split the store' })
})

test('requests that share a thread are one conversation, newest conversation first', async () => {
  const { conversations } = await import('./inboxModel.ts')
  const now = 1000
  const threads = conversations([
    { id: 'b2', threadId: 'b1', note: 'Build it.', status: 'queued', createdAt: 40 },
    { id: 'a1', note: 'An older, separate question', status: 'answered', createdAt: 10 },
    { id: 'b1', threadId: 'b1', note: 'Where is retry handled?\nIn the worker?', status: 'answered', createdAt: 20 },
    { id: 'b3', threadId: 'b1', note: 'Never mind', status: 'cancelled', createdAt: 50 },
  ], now)
  assert.deepEqual(threads.map(thread => thread.id), ['b1', 'a1'])
  assert.deepEqual(threads[0].turns.map(turn => turn.id), ['b1', 'b2', 'b3'])
  assert.equal(threads[0].title, 'Where is retry handled?')
  // The conversation stands where its latest turn that still counts stands.
  assert.equal(threads[0].stage, 'waiting')
  // A request with no thread is a conversation of one.
  assert.equal(threads[1].turns.length, 1)
  assert.equal(threads[1].stage, 'answered')
})

test('a mapping turn reads as its title, not its brief', async () => {
  const { turnRequest, requestText, MAPPING_CONTRACT, MAPPING_TITLE } = await import('./inboxModel.ts')
  const note = `${MAPPING_CONTRACT}\n\n# Ambio - map this codebase's architecture\n...`
  // Mapping is not a /plan turn, so it carries no Plan label.
  assert.deepEqual(turnRequest({ note, plan: true }), { plan: false, text: MAPPING_TITLE })
  assert.equal(requestText(note), MAPPING_TITLE)
  assert.equal(requestText('Why is checkout slow?'), 'Why is checkout slow?')
})

test('answered turns are complete, plans and builds with changes', async () => {
  const { workOrderStage, inboxStatus } = await import('./inboxModel.ts')
  const answered = { status: 'answered' }
  assert.equal(workOrderStage({ ...answered, plan: true }), 'answered')
  const built = { ...answered, changes: [{ kind: 'file.created' }] }
  assert.equal(workOrderStage(built), 'answered')
  assert.equal(inboxStatus(answered), 'Answered')
  assert.equal(inboxStatus(built), 'Answered')
})

test('a forked conversation carries the old one to the agent and shows only what was written', async () => {
  const { forkedNote, forkTranscript, turnRequest, requestText } = await import('./inboxModel.ts')
  const transcript = forkTranscript([{ you: 'Add 2 and 3', agent: 'Codex', reply: 'The sum is 5.' }, { you: 'Still there?' }])
  assert.equal(transcript, 'You: Add 2 and 3\n\nCodex: The sum is 5.\n\nYou: Still there?')
  const note = forkedNote(transcript, 'Now multiply them')
  assert.ok(note.includes(transcript))
  assert.deepEqual(turnRequest({ note }), { plan: false, text: 'Now multiply them', forked: true })
  assert.equal(requestText(note), 'Now multiply them')
  assert.deepEqual(turnRequest({ note: 'Plain' }), { plan: false, text: 'Plain' })
})
