import test from 'node:test'
import assert from 'node:assert/strict'
import { activityRows, activityTime, recentActivity } from './activity.ts'
import { remoteWorkItems, turnWork } from '../turnPresentation.ts'

const tool = (id, verb, target, status = 'completed', extra = {}) => ({
  id: String(id), kind: 'tool', text: verb + ' \u00b7 ' + target, tool: { name: verb, status, ...extra },
})
const rows = (events, working = true) => activityRows(remoteWorkItems(events), '/project', working)

test('phone activity uses real file paths, changes and commands, retaining earlier work', () => {
  const all = rows([
    tool(0, 'List', 'mobile'), tool(1, 'Search', 'onScroll'),
    ...Array.from({ length: 8 }, (_, i) => tool(i+2, 'Read', '/project/' + i + '/index.ts')),
    tool(10, 'Edit', '/project/ChatScreen.tsx', 'completed', { diff: '+ scroll' }),
    tool(11, 'Bash', 'npm test -- scroll', 'in_progress', { input: 'npm test -- scroll' }),
  ])
  assert.equal(all.length, 5)
  const recent = recentActivity(all)
  assert.deepEqual(recent.map(row => row.label), ['Read 8 files', 'Updated ChatScreen.tsx', 'Running scroll tests…'])
  assert.equal(recent[0].steps[7].fullName, '7/index.ts')
  assert.equal(recent[1].steps[0].details[0].text, '+ scroll')
  assert.equal(recent[2].steps[0].details[0].text, 'npm test -- scroll')
  assert.equal(recent[2].state, 'live')
})

test('parallel work, waiting, interrupted and unsuccessful operations never get a completed check', () => {
  const events = [tool(0, 'Shell', 'build', 'inProgress'), tool(1, 'Read', 'a'), tool(2, 'Edit', 'b'), tool(3, 'Search', 'something')]
  assert.equal(recentActivity(rows(events))[0].state, 'live')
  assert.equal(rows(events, false)[0].state, 'interrupted')
  const problems = rows([tool(1, 'Read', 'a', 'pending'), tool(2, 'Read', 'b', 'declined'),
    tool(3, 'Shell', 'build', 'completed', { exitCode: 1 }), { kind: 'error', text: 'Disconnected', id: '4' }])
  assert.deepEqual(problems.map(row => row.state), ['waiting', 'failed', 'failed', 'failed'])
  assert.match(problems[2].label, /exit 1/)
})

test('keeps updates between reads and excludes the streamed answer', () => {
  const events = [tool(1, 'Read', 'a'), { id: '2', kind: 'sent', text: 'Also check iOS' },
    tool(3, 'Read', 'a'), tool(4, 'Read', 'a'), { id: '5', kind: 'text', text: 'Done' }]
  const work = turnWork(remoteWorkItems(events), { answer: 'Done', settling: false })
  assert.deepEqual(activityRows(work, undefined, false).map(row => row.label), ['Read a', 'You  Also check iOS', 'Read a'])
  assert.deepEqual([0, -2000, 59999, 60000, 134000, 3601000].map(activityTime), ['0s', '0s', '59s', '1m 0s', '2m 14s', '1h 0m'])
})
