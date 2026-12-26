import assert from 'node:assert/strict'
import test from 'node:test'
import { allAsks, askActions, askWords } from './agentAskStore.ts'

const request = fields => ({ id: 'r1', workspaceId: 'w', hostId: 'claude-code', title: 'Run npm install', askedAt: 1, ...fields })
const ask = fields => ({ id: 'r1', workspaceId: 'w', agent: 'claude-code', rowId: 't1', request: request(fields) })
const labels = item => askActions(item).map(action => action.label)

test('a permission is allowed or not, with its command shown once', () => {
  assert.deepEqual(labels(ask()), ['Allow', 'Don’t allow'])
  assert.deepEqual(askWords(ask({ detail: 'npm install left-pad' })), { text: 'Run npm install', code: 'npm install left-pad' })
  assert.deepEqual(askWords(ask({ detail: 'npm install' })), { text: 'Run npm install' })
})

test('a plain question is answered in place; a longer one in the conversation', () => {
  const options = ['Desert', 'Tundra'].map(label => ({ label }))
  const one = { question: 'Which biome first?', options }
  assert.deepEqual(labels(ask({ questions: [one] })), ['Desert', 'Tundra', 'Skip'])
  assert.deepEqual(labels(ask({ questions: [{ ...one, multiSelect: true }] })), ['Answer', 'Skip'])
  assert.deepEqual(labels(ask({ questions: [one, { question: 'When?' }] })), ['Answer', 'Skip'])
  assert.equal(askWords(ask({ questions: [one, { question: 'When?' }] })).text, 'Which biome first? (and 1 more)')
})

test('a request no conversation claims is still asked, and an answered one is not', () => {
  const claimed = ask()
  assert.deepEqual(allAsks([claimed], [claimed.request, request({ id: 'r2' })]).map(item => [item.id, item.rowId]), [['r1', 't1'], ['r2', undefined]])
  assert.deepEqual(allAsks([claimed], []), [])
})
