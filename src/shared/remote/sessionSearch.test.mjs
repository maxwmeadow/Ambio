import assert from 'node:assert/strict'
import test from 'node:test'
import { searchSessions } from './sessionSearch.ts'

const session = (id, title, updatedAt, hostId = 'pc') => ({ hostId, id, workspaceId: 'ws1', title, client: 'codex', updatedAt, status: 'idle' })
const hit = (conversationId, at, extra = {}) => ({ hostId: 'pc', workspaceId: 'ws1', conversationId, title: 'Old title', client: 'codex', at, turnId: 't1', part: 'reply', snippet: 'the usage reset', ...extra })

test('titles and messages make one list, newest first, each conversation once', () => {
  const results = searchSessions([session('a', 'Usage reset', 50), session('b', 'Renamed', 90), session('c', 'Other', 99)], [hit('b', 10), hit('gone', 70)], 'usage reset', () => [])
  assert.deepEqual(results.map(row => [row.conversationId, row.title, row.at, row.turnId]), [['gone', 'Old title', 70, 't1'], ['a', 'Usage reset', 50, undefined], ['b', 'Renamed', 10, 't1']])
})

test('a title the computer found opens the conversation as usual, and the same id on two computers stays apart', () => {
  const results = searchSessions([session('a', 'Reset', 5), session('a', 'Reset', 9, 'laptop')], [hit('a', 5, { turnId: undefined, part: 'title' })], 'reset', () => [])
  assert.deepEqual(results.map(row => [row.hostId, row.turnId, row.snippet]), [['laptop', undefined, undefined], ['pc', undefined, undefined]])
})

test('a project or agent name still finds its conversations', () => {
  assert.equal(searchSessions([session('a', 'Fix it', 5)], [], 'codex', item => [item.client]).length, 1)
})
