import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DeliveryEngine } from '../engines/deliveryEngine.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { HostStore } from '../store/hostStore.ts'
import { ConversationIndexer } from './conversationIndexer.ts'
import { SearchIndex } from './searchIndex.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1000 * DAY

const ids = hits => hits.map(hit => hit.conversationId)

test('titles come first, then the words as typed, then all of them, newest first', () => {
  const index = new SearchIndex(':memory:')
  const say = (id, at, text, title) => { index.describe(id, 'ws1', { client: 'codex', title }); index.put(id, `${id}-t`, 'request', at, text) }
  // Read newest first and oldest last: the order things were read in does not matter.
  say('new', 5000, 'When the usage window ends, reset it')
  say('phrase-new', 4000, 'The Usage\nReset came late')
  say('phrase-old', 1000, 'about the usage reset')
  say('titled', 10, 'Something else', 'Usage reset plan')
  say('other', 6000, 'usage only')
  const hits = index.search(['ws1'], 'usage reset', 8)
  assert.deepEqual(ids(hits), ['titled', 'phrase-new', 'phrase-old', 'new'])
  assert.equal(hits[0].part, 'title')
  assert.equal(hits[0].snippet, 'Something else')
  assert.equal(hits[1].turnId, 'phrase-new-t')
  assert.equal(hits[1].snippet, 'The Usage Reset came late')
  assert.equal(hits[1].title, 'The Usage', 'an untitled conversation is named by its first line')
  assert.deepEqual(ids(index.search(['ws1'], 'usage reset', 2)), ['titled', 'phrase-new'])
  assert.deepEqual(index.search(['ws2'], 'usage', 8), [])
  assert.deepEqual(index.search(['ws1'], '"" OR *', 8), [], 'a query is words, never index syntax')
  index.close()
})

test('accents, Chinese pairs and two letters are found; one letter is not looked for', () => {
  const index = new SearchIndex(':memory:')
  index.describe('a', 'ws1'); index.put('a', 't', 'request', 1, 'Le café est prêt')
  index.describe('b', 'ws1'); index.put('b', 't', 'request', 2, '会話を検索する')
  index.describe('c', 'ws1'); index.put('c', 't', 'step', 3, 'x qz y')
  assert.deepEqual(ids(index.search(['ws1'], 'CAFE', 8)), ['a'])
  assert.deepEqual(ids(index.search(['ws1'], '検索', 8)), ['b'])
  assert.deepEqual(ids(index.search(['ws1'], 'QZ', 8)), ['c'])
  assert.deepEqual(index.search(['ws1'], 'q', 8), [])
  index.close()
})

test('a changed message replaces what it said, and a deleted conversation stays gone', () => {
  const index = new SearchIndex(':memory:')
  index.describe('a', 'ws1'); index.put('a', 't', 'reply', 1, 'first wording')
  index.put('a', 't', 'reply', 1, 'second wording')
  assert.deepEqual(index.search(['ws1'], 'first wording', 8), [])
  assert.deepEqual(ids(index.search(['ws1'], 'second wording', 8)), ['a'])
  index.forget('a')
  index.describe('a', 'ws1'); index.put('a', 't', 'reply', 1, 'second wording')
  assert.deepEqual(index.search(['ws1'], 'second wording', 8), [])
  index.close()
})

test('a damaged index file is built again', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-search-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'search.sqlite')
  fs.writeFileSync(file, 'not a database, and long enough to be read as one'.repeat(50))
  const index = new SearchIndex(file)
  index.describe('a', 'ws1'); index.put('a', 't', 'request', 1, 'hello there')
  index.close()
  const again = new SearchIndex(file)
  assert.deepEqual(ids(again.search(['ws1'], 'hello', 8)), ['a'])
  again.close()
})

/** The host with archd's messages, saved runs and chats in memory. */
function world(t) {
  const said = []
  const runs = []
  const events = new Map()
  const chats = []
  const archd = async url => {
    const query = new URLSearchParams(url.split('?')[1])
    if (url.startsWith('/api/canvas/said?')) {
      const after = Number(query.get('after')), afterId = query.get('afterId')
      const rows = said.filter(item => item.changedAt > after || (item.changedAt === after && item.id > afterId)).sort((a, b) => a.changedAt - b.changedAt || (a.id < b.id ? -1 : 1))
      return { status: 200, body: { messages: rows.slice(0, 2) } }
    }
    if (url.startsWith('/api/canvas/message?')) {
      const found = said.find(item => item.id === query.get('messageId'))
      return found ? { status: 200, body: { note: found.note, createdAt: found.createdAt } } : { status: 404, body: {} }
    }
    return { status: 404, body: {} }
  }
  const source = { list: workspaceId => runs.filter(run => run.workspaceId === workspaceId), events: (_workspaceId, key) => events.get(key) ?? [], stop: async () => {} }
  const chat = { list: () => chats.map(item => item.conversation), cached: id => chats.find(item => item.conversation.id === id) }
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const index = new SearchIndex(':memory:')
  const make = () => new ConversationIndexer(index, service, { archd, runs: source, chat, workspaces: () => ['ws1'], title: (_workspaceId, id) => (id === 'old' ? 'Billing retries' : undefined) })
  const engine = new DeliveryEngine(service, { archd, deliver: async () => { throw new Error('not here') }, runs: source, workspaces: () => ['ws1'], now: () => NOW })
  t.after(async () => { engine.close(); store.close(); index.close() })
  return { said, runs, events, chats, store, service, index, make, engine }
}

const observed = (conversationId, turnId, text, at = NOW) => ({
  kind: 'engine.observed', conversationId, workspaceId: 'ws1', turnId, at, by: { kind: 'desktop' }, client: 'codex', request: { text, plan: false }, effective: 'edits', running: true,
})

test('what the host commits is found at once, and what it committed before is found after a start', async t => {
  const w = world(t)
  w.service.report(observed('before', 'm0', 'Written while the index was away'))
  const indexer = w.make()
  indexer.start()
  await indexer.ready()
  assert.deepEqual(ids(await indexer.search(['ws1'], 'index was away', 8)), ['before'])

  w.service.reportAll([
    observed('live', 'm1', 'Please look at the zebra crossing'),
    { kind: 'engine.item', conversationId: 'live', turnId: 'm1', item: { id: 'i1', kind: 'thinking', text: 'secret pondering' } },
    { kind: 'engine.item', conversationId: 'live', turnId: 'm1', item: { id: 'i2', kind: 'tool', text: 'Read · src/giraffe.ts', tool: { name: 'Read', output: 'printed walrus' } } },
    { kind: 'engine.item', conversationId: 'live', turnId: 'm1', item: { id: 'i3', kind: 'text', text: 'The crossing is painted.' } },
    { kind: 'engine.ended', conversationId: 'live', turnId: 'm1', outcome: 'completed', answer: 'The crossing is painted.' },
  ])
  const find = async query => (await indexer.search(['ws1'], query, 8)).map(hit => [hit.conversationId, hit.turnId, hit.part])
  assert.deepEqual(await find('zebra'), [['live', 'm1', 'request']])
  assert.deepEqual(await find('giraffe'), [['live', 'm1', 'step']])
  assert.deepEqual(await find('is painted'), [['live', 'm1', 'reply']], 'an answer is kept once')
  assert.deepEqual(await find('pondering'), [])
  assert.deepEqual(await find('walrus'), [])
  await indexer.close()
})

test('history from before the host is read: saved runs, chats and archd, with late answers, mapping left out', async t => {
  const w = world(t)
  w.said.push(
    { id: 'old', threadId: 'old', note: 'Why do invoices fail?', createdAt: 10 * DAY, agent: 'codex', replies: [{ body: 'The retry timer.', createdAt: 11 * DAY }], changedAt: 11 * DAY },
    { id: 'cursor', threadId: 'cursor', note: 'Asked from another agent', createdAt: 12 * DAY, changedAt: 12 * DAY },
    { id: 'map', threadId: 'map', note: 'Map the invoices', mapping: true, createdAt: 13 * DAY, changedAt: 13 * DAY },
  )
  w.runs.push({ key: 'k1', workspaceId: 'ws1', messageId: 'old', threadId: 'old', hostId: 'codex', state: 'completed', startedAt: 10 * DAY })
  w.events.set('k1', [{ at: 10 * DAY, kind: 'text', text: 'Checking the ledger first.' }, { at: 11 * DAY, kind: 'text', text: 'The retry timer.' }])
  w.chats.push({ conversation: { id: 'c1', workspaceId: 'ws1', title: 'Explain it', createdAt: 5 * DAY, updatedAt: 6 * DAY, state: 'idle' }, messages: [
    { id: 'u1', role: 'user', parts: [{ id: 'p1', kind: 'text', text: 'What is a floor?\n\nAttached Ambio context (read-only):\nsecret node' }], createdAt: 5 * DAY },
    { id: 'a1', role: 'assistant', parts: [{ id: 'p2', kind: 'text', text: 'The base map.' }] },
  ] })
  const indexer = w.make()
  indexer.start()
  await indexer.ready()
  const find = async (query, elsewhere) => ids(await indexer.search(['ws1'], query, 8, elsewhere))
  assert.deepEqual(await find('invoices'), ['old'])
  assert.deepEqual(await find('ledger'), ['old'])
  assert.deepEqual(await find('base map'), ['chat:c1'])
  assert.deepEqual(await find('secret node'), [])
  assert.deepEqual(await find('another agent'), ['cursor'])
  assert.deepEqual(await find('another agent', true), [], 'a phone cannot open what only archd has')
  assert.deepEqual(await find('invoices', true), ['old'])
  assert.equal((await indexer.search(['ws1'], 'ledger', 8))[0].title, 'Billing retries')

  // The answer to an old request arrives later, from an agent Ambio does not run.
  Object.assign(w.said[1], { replies: [{ body: 'A late pelican', createdAt: 20 * DAY }], changedAt: 20 * DAY })
  await indexer.close()
  const next = w.make()
  next.start()
  await next.ready()
  assert.deepEqual(ids(await next.search(['ws1'], 'pelican', 8)), ['cursor'])

  // Opening the old one from a phone reads it back as of when it happened.
  assert.equal(next.recallable('old'), 'ws1')
  await w.engine.recall('ws1', 'old')
  const summary = w.store.summary('old')
  assert.equal(summary.lastEndedAt, 11 * DAY)
  assert.equal(summary.updatedAt, 11 * DAY)
  assert.deepEqual(w.store.snapshot('old').turns[0].items.map(item => item.text), ['Checking the ledger first.', 'The retry timer.'])
  assert.deepEqual(ids(await next.search(['ws1'], 'retry timer', 8, true)), ['old'])
  await next.close()
})
