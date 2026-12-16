import assert from 'node:assert/strict'
import test from 'node:test'
import { answerRequest, archiveStamp, homeSections, liveActivity, sessionKey, singleQuestion } from './liveInbox.ts'

const base = { id: 'chat', workspaceId: 'a', hostId: 'h', status: 'idle', updatedAt: 123 }
const request = { kind: 'question', id: 'q1', conversationId: 'chat', questions: [{ question: 'Where?', options: [{ label: 'Here' }] }] }

test('a suggestion and a custom answer use the exact same pending question', () => {
  for (const text of ['Here', 'Only on my laptop, please.']) {
    assert.deepEqual(answerRequest('chat', request, text), { conversationId: 'chat', attentionId: 'q1', answers: { 'Where?': text } })
  }
  assert.equal(answerRequest('other', request, 'Here'), undefined)
  assert.equal(answerRequest('chat', request, '  '), undefined)
  assert.equal(answerRequest('chat', request, 'a'.repeat(10001)), undefined)
  assert.equal(singleQuestion({ ...request, kind: 'permission' }), undefined)
  assert.equal(singleQuestion({ ...request, questions: [] }), undefined)
  assert.equal(singleQuestion({ ...request, questions: [...request.questions, { question: 'When?' }] }), undefined)
  assert.equal(singleQuestion({ ...request, questions: [{ question: 'Which?', multiSelect: true }] }), undefined)
})

test('filing stays on the right computer and project, and never hides a waiting task', () => {
  const items = [base, { ...base, hostId: 'another' }, { ...base, workspaceId: 'b' },
    { ...base, id: 'lead', teamWaiting: 1 }, { ...base, id: 'pending', waiting: 1 },
    { ...base, id: 'active', status: 'running' }, { ...base, id: 'started', status: 'starting' }]
  const saved = new Map([[sessionKey(base), 'archived'], [sessionKey(items[1]), 'pinned']])
  const { sections, archived } = homeSections(items, item => saved.get(sessionKey(item)))
  assert.deepEqual(archived, [base])
  assert.deepEqual(sections.map(section => section.data), [items.slice(3,5), items.slice(5), [items[1]], [items[2]]])
  assert.deepEqual(homeSections(items.slice(3,5), () => 'archived').archived, [])
  assert.notEqual(archiveStamp(base), archiveStamp({ ...base, activeTurnId: 'new' }))
  assert.notEqual(archiveStamp(base), archiveStamp({ ...base, lastEndedAt: 202 }))
})

test('only the current running turn supplies the timer and the activity label', () => {
  const summary = { ...base, activeTurnId: 'now', status: 'running' }
  const turn = { id: 'now', at: 55, items: [{ id: '1', kind: 'tool', text: 'Bash \u00b7 npm test -- scroll', tool: { status: 'running' } }] }
  const current = { summary, turns: [turn] }
  assert.deepEqual(liveActivity(summary, current), { start: 55, label: 'Running scroll tests…' })
  assert.equal(liveActivity(summary, { summary, turns: [{ ...turn, id: 'then' }] }), undefined)
  assert.equal(liveActivity(summary, { summary, turns: [{ ...turn, ended: {} }] }), undefined)
  assert.equal(liveActivity({ ...summary, status: 'stopping' }, current).label, undefined)
  assert.equal(liveActivity(summary, { summary, turns: [{ ...turn, items: [] }] }).label, undefined)
})
