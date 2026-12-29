import assert from 'node:assert/strict'
import test from 'node:test'
import { saidRequest } from './agentSessions.ts'
import { delegationMark, delegationOrder, delegationPage, delegationSentence, delegationTime, delegationWords, delegationsByTurn, leadMessage, moreTasksLabel, readLeadMessage, teamLine } from './teamTasks.ts'

const task = (id, state, more = {}) => ({ id, title: id, role: 'Executor', state, createdAt: 0, ...more })

test('a long list shows its first tasks, what needs the person and the open one', () => {
  const tasks = [...Array.from({ length: 38 }, (_, index) => task(`t${index}`, 'done')), task('asks', 'working', { waiting: 1 })]
  assert.deepEqual(delegationPage(tasks, 10).shown.map(item => item.id), [...Array.from({ length: 10 }, (_, index) => `t${index}`), 'asks'])
  assert.equal(delegationPage(tasks, 10).more, 28)
  assert.equal(delegationPage(tasks, 10, item => item.id === 't30').shown.at(-2).id, 't30')
  assert.deepEqual(delegationPage(tasks, 40), { shown: tasks, more: 0 })
  assert.deepEqual([moreTasksLabel(28), moreTasksLabel(4)], ['Show 10 more of 28', 'Show 4 more'])
})

test('the count line says what most needs saying', () => {
  const done = task('a', 'done'), works = task('b', 'working'), asks = task('c', 'working', { waiting: 2 }), out = task('d', 'waiting-reset')
  assert.deepEqual(teamLine([done, works, out]), { text: '1 of 3 team tasks working', needsYou: false })
  assert.deepEqual(teamLine([done, works, asks]), { text: '1 team task needs you', needsYou: true })
  assert.equal(teamLine([asks, asks]).text, '2 team tasks need you')
  assert.equal(teamLine([done, out]).text, '1 of 2 team tasks out of usage')
  assert.equal(teamLine([done, done]).text, '2 team tasks')
  assert.equal(teamLine([done]).text, '1 team task')
  assert.equal(teamLine([task('s', 'starting')]).text, '1 team task working')
  // A request left behind by one that stopped is no longer asked.
  assert.equal(delegationMark(task('x', 'stopped', { waiting: 1 })), 'stopped')
})

test('unfolded, what needs the person comes first and the newest finished last group first', () => {
  const tasks = [task('old', 'done', { endedAt: 10 }), task('new', 'failed', { endedAt: 90 }), task('out', 'waiting-reset'), task('works', 'working', { createdAt: 5 }), task('asks', 'working', { waiting: 1 })]
  assert.deepEqual(delegationOrder(tasks).map(item => item.id), ['asks', 'works', 'out', 'new', 'old'])
})

test('a line ends with its time, or with words when the person should know more', () => {
  const minute = 60_000
  assert.equal(delegationTime(task('a', 'done', { endedAt: 45_000 }), 0), '45s')
  assert.equal(delegationTime(task('a', 'done', { endedAt: 8.6 * minute }), 0), '8 min')
  assert.equal(delegationTime(task('a', 'working', { endedAt: 1 }), 65 * minute), '1 h 5 min')
  assert.equal(delegationTime(task('a', 'working'), 65 * minute, true), '1h 5m')
  assert.equal(delegationTime(task('a', 'working', { createdAt: undefined }), minute), '')
  assert.equal(delegationWords(task('a', 'failed', { endedAt: minute }), 0), 'Failed')
  assert.equal(delegationWords(task('a', 'working', { waiting: 1 }), minute), 'Needs you')
  assert.equal(delegationSentence(task('a', 'working'), 3 * minute), 'Working for 3 min')
  assert.equal(delegationSentence(task('a', 'done', { endedAt: 3 * minute }), 0), 'Done in 3 min')
})

test('each delegation stays under the turn that handed it out, whenever it ends', () => {
  const tasks = [task('late', 'done', { createdAt: 350, endedAt: 400 }), task('first', 'done', { createdAt: 120, endedAt: 900 }), task('second', 'working', { createdAt: 130 }), task('before', 'done', { createdAt: 10 })]
  const turns = [{ at: 100 }, { at: 260 }, { at: 300 }]
  const ids = places => places.map(place => place.map(item => item.id))
  assert.deepEqual(ids(delegationsByTurn(tasks, turns, true)), [['first', 'second'], [], ['late']])
  assert.deepEqual(ids(delegationsByTurn(tasks, turns)), [['before', 'first', 'second'], [], ['late']])
  assert.deepEqual(ids(delegationsByTurn([task('unknown', 'done', { createdAt: undefined })], turns)), [[], [], ['unknown']])
  assert.deepEqual(delegationsByTurn(tasks, []), [])
  // One that came back within the turn that handed it out is in that turn's work.
  assert.deepEqual(ids(delegationsByTurn(tasks, turns.map((turn, index) => index ? turn : { ...turn, returned: new Set(['first']) }), true)), [['second'], [], ['late']])
})

test('the lead’s words are read apart from Ambio’s instructions', () => {
  const brief = 'Move Mining to Phase 5.\n\nCheck </ambio-task> is untouched.'
  assert.deepEqual(readLeadMessage(leadMessage('You are doing one task.\n\nRole message:\nBuild.', brief)), { text: brief })
  assert.deepEqual(readLeadMessage(leadMessage('Go on.', brief, 'Claude "Opus" ran out of usage')), { text: brief, tookOver: 'Claude Opus ran out of usage' })
  assert.equal(readLeadMessage('Move Mining to Phase 5.'), undefined)
  assert.equal(readLeadMessage('<ambio-task>\nnever closed'), undefined)
  // Everything that shows a request reads it this way.
  assert.deepEqual(saidRequest(leadMessage('Go.', brief)), { text: brief, forked: false, lead: {} })
})

test('delegations saved before the marker still read as what the lead wrote', () => {
  const note = 'You are doing one task for the lead of an Ambio team ("Opus plans"), as its Executor. Do the task yourself; do not hand it to other agents. Ask the person only when you cannot go on without them. When you are done, end with a short report: what you did (or found), and anything left for the lead.'
  assert.deepEqual(readLeadMessage(`${note}\n\nRole message:\nCarries out a change.\n\nAdd ore.\n\nKeep it small.\n\nThe plan is on Ambio sheet s1; read its current revision with Ambio's tools.`), { text: 'Add ore.\n\nKeep it small.' })
  assert.deepEqual(readLeadMessage(`${note}\n\nAdd ore.`), { text: 'Add ore.' })
  assert.deepEqual(readLeadMessage('You are continuing a task another agent started for the lead of an Ambio team, as its Executor. Claude Code, opus 5.6 worked on it first; it ran out of usage.\n\nIts changes are already in the checkout.\n\nThe task:\nAdd ore.\n\nKeep it small.\n\nWhen you are done, end with a short report: what you did.'),
    { text: 'Add ore.\n\nKeep it small.', tookOver: 'Claude Code, opus 5.6 ran out of usage' })
})
