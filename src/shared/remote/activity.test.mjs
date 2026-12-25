import test from 'node:test'
import assert from 'node:assert/strict'
import { activityTime, currentActivity } from './activity.ts'
import { remoteWorkItems, turnWork } from '../turnPresentation.ts'

const tool = (id, verb, target, status = 'completed', extra = {}) => ({
  id: String(id), kind: 'tool', text: verb + ' \u00b7 ' + target, tool: { name: verb, status, ...extra },
})
const now = events => currentActivity(turnWork(remoteWorkItems(events), { settling: true }), '/project')

test('says the step under way in words, even behind newer steps that finished', () => {
  assert.equal(now([tool(0, 'Bash', 'npm test -- scroll', 'in_progress')]), 'Running scroll tests…')
  assert.equal(now([tool(0, 'Bash', 'npx tsc', 'inProgress'), tool(1, 'Read', '/project/a.ts')]), 'Running TypeScript checks…')
  assert.equal(now([tool(0, 'Read', '/project/src/a.ts', 'in_progress')]), 'Reading a.ts…')
  assert.equal(now([tool(0, 'Edit', '/project/a.ts', 'pending')]), 'a.ts, waiting')
})

test('says it is thinking only while that is the latest thing, and nothing between steps', () => {
  const thought = { id: 't', kind: 'thinking', text: 'Which file is it?' }
  assert.equal(now([tool(0, 'Read', 'a'), thought]), 'Thinking…')
  assert.equal(now([thought, tool(0, 'Read', 'a')]), undefined)
  assert.equal(now([]), undefined)
})

test('a clock counts in seconds, minutes and hours', () => {
  assert.deepEqual([0, -2000, 59999, 60000, 134000, 3601000].map(activityTime), ['0s', '0s', '59s', '1m 0s', '2m 14s', '1h 0m'])
})
