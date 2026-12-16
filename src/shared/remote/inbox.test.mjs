import assert from 'node:assert/strict'
import test from 'node:test'
import { ago, inboxSections, standing } from './inbox.ts'

const summary = (id, extra = {}) => ({ id, workspaceId: 'ws1', client: 'claude-code', status: 'idle', createdAt: 0, updatedAt: 0, ...extra })

test('what waits on the person comes first, then each project, newest first, an empty project included', () => {
  const sections = inboxSections([
    summary('old', { updatedAt: 1, lastOutcome: 'completed' }),
    summary('asking', { status: 'running', waiting: 1, updatedAt: 2, workspaceId: 'ws2' }),
    summary('busy', { status: 'running', updatedAt: 3 }),
    summary('elsewhere', { workspaceId: 'gone' }),
  ], [{ id: 'ws1', name: 'Ambio' }, { id: 'ws2', name: 'Radial' }])
  assert.deepEqual(sections.map(section => [section.title, section.conversations.map(item => item.id)]), [
    ['Needs you', ['asking']], ['Ambio', ['busy', 'old']], ['Radial', []],
  ])
  assert.deepEqual(inboxSections([], []), [])
})

test('a conversation says how it stands in a word or two', () => {
  assert.deepEqual(standing(summary('a', { status: 'running', waiting: 1 })), { tone: 'attention', label: 'Needs you' })
  assert.deepEqual(standing(summary('a', { status: 'running', waiting: 2 })), { tone: 'attention', label: '2 requests' })
  assert.deepEqual(standing(summary('a', { status: 'running', teamWaiting: 1 })), { tone: 'attention', label: 'A task needs you' })
  assert.deepEqual(standing(summary('a', { status: 'running' })), { tone: 'working', label: 'Working' })
  assert.deepEqual(standing(summary('a', { lastOutcome: 'launch-failed' })), { tone: 'failed', label: "Didn't start" })
  assert.deepEqual(standing(summary('a', { lastOutcome: 'completed' })), { tone: 'quiet', label: 'Finished' })
  assert.deepEqual(standing(summary('a')), { tone: 'quiet', label: '' })
})

test('selecting a project scopes conversations and approval requests together', () => {
  const feed = [
    summary('waiting-here', { waiting: 1 }),
    summary('working-here', { status: 'running' }),
    summary('waiting-elsewhere', { workspaceId: 'ws2', waiting: 1 }),
  ]
  const sections = inboxSections(feed, [{ id: 'ws1', name: 'Ambio' }])
  assert.deepEqual(sections.map(section => section.conversations.map(item => item.id)), [
    ['waiting-here'], ['working-here'],
  ])
  assert.deepEqual(inboxSections(feed, []), [])
})

test('times read as a person says them', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime()
  assert.equal(ago(now - 20_000, now), 'just now')
  assert.equal(ago(now - 5 * 60_000, now), '5 min ago')
  assert.equal(ago(now - 3 * 3600_000, now), '3 h ago')
  assert.equal(ago(new Date(2026, 11, 7, 9, 0).getTime(), now), 'Yesterday')
})
