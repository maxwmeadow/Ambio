import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ConversationTitles } from './conversationTitles.ts'
import { claudeSessionTitle } from './agentDrivers.ts'

test('a native name replaces the agent’s title, never the other way round, and names last', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-titles-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const titles = new ConversationTitles(directory)
  assert.equal(titles.set('ws', 'c1', 'Add item route', 'agent'), true)
  assert.equal(titles.set('ws', 'c1', 'Add item route', 'agent'), false)
  assert.equal(titles.set('ws', 'c1', 'Pantry quantity endpoint', 'native'), true)
  assert.equal(titles.set('ws', 'c1', 'Something the agent said later', 'agent'), false)
  assert.equal(new ConversationTitles(directory).get('ws', 'c1'), 'Pantry quantity endpoint')
  assert.equal(new ConversationTitles(directory).get('other', 'c1'), undefined)
})

test('the person’s name wins over the agent’s, keeps it underneath, and clearing it brings it back', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-titles-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const titles = new ConversationTitles(directory)
  titles.set('ws', 'c1', 'Add item route', 'agent')
  assert.equal(titles.rename('ws', 'c1', '  Pantry   work '), true)
  assert.equal(titles.rename('ws', 'c1', 'Pantry work'), false)
  // An agent naming it later changes nothing the person sees.
  assert.equal(titles.set('ws', 'c1', 'Pantry quantity endpoint', 'native'), false)
  const reopened = new ConversationTitles(directory)
  assert.equal(reopened.get('ws', 'c1'), 'Pantry work')
  assert.deepEqual(reopened.people('ws'), { c1: 'Pantry work' })
  assert.equal(reopened.rename('ws', 'c1', ''), true)
  assert.equal(reopened.get('ws', 'c1'), 'Pantry quantity endpoint')
  // A conversation no agent named can still be named, and cleared away entirely.
  reopened.rename('ws', 'c2', 'Mine')
  assert.deepEqual(reopened.names('ws'), { c1: 'Pantry quantity endpoint', c2: 'Mine' })
  reopened.rename('ws', 'c2', '')
  assert.deepEqual(new ConversationTitles(directory).names('ws'), { c1: 'Pantry quantity endpoint' })
})

test('Claude Code’s own session title is read from its transcript', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-claude-home-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const id = '796ed304-d0f3-4f2c-bd34-17a68d9bdb89'
  const folder = path.join(home, '.claude', 'projects', 'C--work-pantry')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, `${id}.jsonl`), [
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
    JSON.stringify({ type: 'ai-title', aiTitle: 'First guess', sessionId: id }),
    JSON.stringify({ type: 'ai-title', aiTitle: 'Pantry quantity route', sessionId: id }),
  ].join('\n'))
  assert.equal(claudeSessionTitle(id, {}, home), 'Pantry quantity route')
  assert.equal(claudeSessionTitle('00000000-0000-0000-0000-000000000000', {}, home), undefined)
  assert.equal(claudeSessionTitle('../escape', {}, home), undefined)
})
