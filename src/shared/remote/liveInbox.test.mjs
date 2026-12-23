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
  assert.deepEqual(answerRequest('chat', { ...request, pinned: {} }, '')?.answers, { 'Where?': '' })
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

test('sessions stay under the one that started them, in the section of the busiest', () => {
  const make = (id, more = {}) => ({ ...base, id, createdAt: 1, ...more })
  const items = [make('other'), make('b', { parentId: 'a', createdAt: 3 }), make('a'), make('deep', { parentId: 'c' }), make('c', { parentId: 'a', createdAt: 2 }),
    make('asks', { parentId: 'a', waiting: 1 }), make('orphan', { parentId: 'gone' }), make('loop1', { parentId: 'loop2' }), make('loop2', { parentId: 'loop1' })]
  const ids = result => result.sections.map(section => [section.key, section.data.map(item => item.id)])
  const quiet = homeSections(items, () => undefined)
  assert.deepEqual(ids(quiet)[0], ['needs', ['asks']])
  assert.deepEqual(ids(quiet)[1][1].slice(0, 6), ['other', 'a', 'c', 'deep', 'b', 'orphan'])
  assert.deepEqual([...ids(quiet)[1][1]].sort(), items.filter(item => !item.waiting).map(item => item.id).sort(), 'nothing is lost, a loop included')
  assert.deepEqual(['a', 'c', 'deep', 'b', 'other'].map(id => quiet.nesting.get(sessionKey(make(id)))?.depth), [0, 1, 2, 1, undefined])
  assert.equal(quiet.nesting.get(sessionKey(items[2])).children, 3)

  const busy = homeSections(items.map(item => item.id === 'deep' ? { ...item, status: 'running' } : item), () => undefined, item => item.id === 'a')
  assert.deepEqual(ids(busy)[1], ['working', ['a']], 'the whole family is where work goes on')
  assert.equal(busy.nesting.get(sessionKey(items[2])).speaks.id, 'deep')
  assert.equal(busy.nesting.get(sessionKey(items[2])).folded, true)
  // The same id on another computer is another session.
  assert.equal(homeSections([make('a', { hostId: 'x' }), make('b', { parentId: 'a' })], () => undefined).nesting.size, 0)
})
