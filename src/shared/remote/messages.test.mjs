import assert from 'node:assert/strict'
import test from 'node:test'
import { forkedNote, forkedRequest } from '../conversationFork.ts'
import { findMessages, forkAt, messageKey, messagesOf, nearEnd, splitReply, withReply } from './messages.ts'

const turns = [
  { id: 'one', route: { client: 'a' }, request: { text: forkedNote('Hidden previous thread', 'Find x') }, ended: { answer: 'x = 1' } },
  { id: 'two', route: { client: 'b' }, request: { text: 'Double x' }, ended: { answer: 'x = 2' } },
  { id: 'three', route: { client: 'a' }, request: { text: 'Never include this' } },
]
const agent = id => id === 'a' ? 'Claude Code' : 'Codex'
const messages = turns.flatMap(turn => messagesOf(turn, agent(turn.route.client)))

test('forking a prompt prefills an edit and carries only the preceding exchange', () => {
  const edit = forkAt(turns, messages[2], agent)
  assert.equal(edit.initial, 'Double x')
  assert.equal(edit.transcript, 'You: Find x\n\nClaude Code: x = 1')
  assert.equal(forkAt(turns, messages[0], agent).transcript, '')
  assert.equal(forkAt(turns, { ...messages[0], id: 'missing' }, agent), undefined)
})

test('forking an answer includes it and nothing later, in the desktop format', () => {
  const fork = forkAt(turns, messages[3], agent)
  assert.equal(fork.initial, '')
  assert.equal(fork.transcript, 'You: Find x\n\nClaude Code: x = 1\n\nYou: Double x\n\nCodex: x = 2')
  assert.deepEqual(forkedRequest(forkedNote(fork.transcript, 'Triple x')), { text: 'Triple x', forked: true })
  assert.equal(messages.length, 5)
})

test('search returns only visible messages with literal matching and separate targets', () => {
  assert.equal(findMessages(messages, 'Hidden').length, 0)
  assert.equal(findMessages(messages, '  ').length, 0)
  assert.equal(findMessages(messages, '.*').length, 0)
  assert.deepEqual(findMessages(messages, ' X ').map(hit => messageKey(hit.message)), ['prompt:one', 'answer:one', 'prompt:two', 'answer:two'])
  const [hit] = findMessages([{ text: 'a'.repeat(900) + 'Laptop' }], 'laptop')
  assert.equal(hit.match, 'Laptop')
  assert(hit.before.length < 50)
})

test('quotes preserve blank lines and keep the new message separate', () => {
  const quote = { text: 'first\n\n> nested\nlast', author: 'Claude Code' }
  const text = withReply('  Test that. ', quote)
  assert.deepEqual(splitReply(text), { body: 'Test that.', quote })
  assert.deepEqual(splitReply('> A quote\n\nHello'), { body: '> A quote\n\nHello' })
  assert.equal(withReply(' hello '), 'hello')
})

test('following the end allows one touch target of slack and overscroll', () => {
  assert(nearEnd(900, 500, 356))
  assert(!nearEnd(900, 500, 355))
  assert(nearEnd(900, 500, 415))
  assert(nearEnd(100, 500, 0))
})
