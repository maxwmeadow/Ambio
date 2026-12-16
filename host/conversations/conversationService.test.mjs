import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from './conversationService.ts'
import { EffectWorker } from '../effects/effectWorker.ts'
import { foldChanges } from '../../src/shared/remote/projection.ts'

const desktop = { kind: 'desktop' }
const phone = { kind: 'device', deviceId: 'dev1', name: 'Phone' }

// Removed once every test has closed its store: Windows cannot delete an open database.
const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
function storeFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-host-'))
  dirs.push(dir)
  return path.join(dir, 'host.sqlite')
}

function setup(t, { file = ':memory:', handlers = {}, replayWindow } = {}) {
  const store = new HostStore(file, { replayWindow })
  let ids = 0
  let clock = 1_000
  const service = new ConversationService(store, { now: () => clock++, newId: prefix => `${prefix}${++ids}` })
  const calls = []
  const fixture = {
    'save-work-order': async effect => { calls.push(['save', effect.input.turnId]); return { status: 'done', result: { messageId: `msg-${effect.input.turnId}` } } },
    launch: async effect => { calls.push(['launch', effect.input.turnId]); return { status: 'done', result: { runKey: `run-${effect.input.turnId}` } } },
    stop: async effect => { calls.push(['stop', effect.input.turnId]); return { status: 'done' } },
    decide: async effect => { calls.push(['decide', effect.input.attentionId]); return { status: 'done' } },
    ...handlers,
  }
  const worker = new EffectWorker(service, fixture)
  t.after(() => { worker.close(); try { store.close() } catch {} })
  return { store, service, worker, calls }
}

const send = (overrides = {}) => ({ op: 'send', workspaceId: 'ws1', text: 'Fix the login bug', client: 'claude-code', effective: 'edits', ...overrides })

test('a send starts a conversation and its effects carry the turn to running', async t => {
  const { service, worker, calls } = setup(t)
  const receipt = service.execute(desktop, 'r1', send())
  assert.equal(receipt.outcome, 'accepted')
  const { conversationId, turnId } = receipt.result
  assert.equal(service.store.summary(conversationId).status, 'starting')
  await worker.drain()
  assert.deepEqual(calls, [['save', turnId], ['launch', turnId]])
  assert.equal(service.store.summary(conversationId).status, 'running')
  const launch = service.store.effects().find(effect => effect.kind === 'launch')
  assert.equal(launch.input.prepared.messageId, `msg-${turnId}`)
})

test('a duplicate request id returns the first result and runs nothing again', async t => {
  const { service, worker, calls } = setup(t)
  const first = service.execute(phone, 'same', send())
  await worker.drain()
  const again = service.execute(phone, 'same', send())
  assert.deepEqual(again, first)
  await worker.drain()
  assert.equal(calls.filter(([kind]) => kind === 'launch').length, 1)
  assert.equal(service.store.listConversations('ws1').length, 1)

  // The same id with another payload is refused and changes nothing.
  const other = service.execute(phone, 'same', send({ text: 'Something else' }))
  assert.equal(other.outcome, 'rejected')
  assert.equal(other.error.code, 'invalid')
  assert.deepEqual(service.store.receipt('device:dev1', 'same'), first)

  // Ids belong to a principal: the desktop's 'same' is a different request.
  assert.equal(service.execute(desktop, 'same', send()).outcome, 'accepted')
})

test('two racing sends to one conversation serialize: one starts a turn, the other is a conflict', async t => {
  const { service, worker } = setup(t)
  const { conversationId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  service.report({ kind: 'engine.ended', conversationId, turnId: service.store.summary(conversationId).activeTurnId, outcome: 'completed' })

  const [a, b] = await Promise.all([
    Promise.resolve().then(() => service.execute(desktop, 'r2', send({ conversationId, text: 'Now the tests' }))),
    Promise.resolve().then(() => service.execute(phone, 'r3', send({ conversationId, text: 'Now the docs' }))),
  ])
  assert.deepEqual([a.outcome, b.outcome].sort(), ['accepted', 'conflict'])
  const snapshot = service.store.snapshot(conversationId)
  assert.equal(snapshot.turns.length, 2)
  // The refusal is a receipt too, so retrying it returns the same answer.
  const loser = a.outcome === 'conflict' ? a : b
  assert.deepEqual(service.execute(loser.principal === 'desktop' ? desktop : phone, loser.requestId, send({ conversationId, text: loser.requestId === 'r2' ? 'Now the tests' : 'Now the docs' })), loser)
})

test('a reader after rev N gets later updates to items it already has', async t => {
  const { service, worker } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i1', kind: 'tool', text: 'npm test', tool: { name: 'Bash', status: 'running' } } })
  service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i2', kind: 'text', text: 'Running the tests.' } })
  const cursor = service.store.rev(conversationId)
  // i1 was created before the cursor and finishes after it.
  service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i1', kind: 'tool', text: 'npm test', tool: { name: 'Bash', status: 'completed', exitCode: 0 } } })

  const tail = service.open(conversationId, cursor)
  assert.equal(tail.kind, 'tail')
  assert.deepEqual(tail.changes.map(change => [change.rev, change.change.kind, change.change.item?.id]), [[cursor + 1, 'item.settled', 'i1']])
  assert.equal(tail.changes[0].change.item.tool.status, 'completed')

  // Folding the tail onto what the reader had gives the host's current state.
  const before = foldChanges(service.open(conversationId, 0).changes.filter(change => change.rev <= cursor))
  assert.deepEqual(foldChanges(tail.changes, before), service.store.snapshot(conversationId))
  assert.deepEqual(service.store.snapshot(conversationId).turns[0].items.map(item => item.id), ['i1', 'i2'])
})

test('a cursor older than the replay window gets a snapshot equal to the full fold', async t => {
  const { service, worker } = setup(t, { replayWindow: 3 })
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  const everything = []
  service.subscribe(changes => everything.push(...changes))
  const head = service.open(conversationId, 0).changes
  await worker.drain()
  for (let i = 0; i < 6; i++) service.report({ kind: 'engine.item', conversationId, turnId, item: { id: `i${i % 2}`, kind: 'text', text: `part ${i}` } })

  const stale = service.open(conversationId, 1)
  assert.equal(stale.kind, 'snapshot')
  assert.deepEqual(stale.state, foldChanges([...head, ...everything]))
  assert.equal(service.open(conversationId, stale.rev - 1).kind, 'tail')
  // A cursor from the future (another host, a reset store) also gets a snapshot.
  assert.equal(service.open(conversationId, stale.rev + 5).kind, 'snapshot')
})

test('the first decision wins; a later one is a conflict, and a decision must name the request it saw', async t => {
  const { service, worker, calls } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', conversationId, title: 'Run npm test', requestHash: 'h1', askedAt: 1 } })

  assert.equal(service.execute(phone, 'd0', { op: 'decide', conversationId, attentionId: 'p1', allow: true, requestHash: 'stale' }).outcome, 'conflict')
  assert.equal(service.execute(phone, 'd1', { op: 'decide', conversationId, attentionId: 'p1', allow: true, requestHash: 'h1' }).outcome, 'accepted')
  assert.equal(service.execute(desktop, 'd2', { op: 'decide', conversationId, attentionId: 'p1', allow: false, requestHash: 'h1' }).outcome, 'conflict')
  await worker.drain()
  assert.deepEqual(calls.filter(([kind]) => kind === 'decide'), [['decide', 'p1']])
  const closed = service.open(conversationId, 0).changes.find(change => change.change.kind === 'attention.closed')
  assert.deepEqual(closed.change, { kind: 'attention.closed', id: 'p1', outcome: 'allowed', by: phone, delivered: false })
  assert.equal(service.store.snapshot(conversationId).attention.length, 0)
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: 'Done.' })
  assert.equal(service.store.summary(conversationId).status, 'idle')
})

test('a turn that ends cancels what it was still asking', async t => {
  const { service, worker } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'q1', kind: 'question', workspaceId: 'ws1', title: 'Which database?', askedAt: 1, questions: [{ question: 'Which database?' }] } })
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'stopped' })
  const state = service.store.snapshot(conversationId)
  assert.deepEqual(state.attention, [])
  assert.equal(state.summary.lastOutcome, 'stopped')
  assert.equal(state.summary.activeTurnId, null)
  assert.equal(service.execute(phone, 'a1', { op: 'answer', conversationId, attentionId: 'q1', answers: { 'Which database?': 'Postgres' } }).outcome, 'conflict')
})

test('the summary counts what waits on a person, and every fold agrees', async t => {
  const { service, worker } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  const waiting = () => service.store.summary(conversationId).waiting ?? 0
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', title: 'Run npm test', requestHash: 'h1', askedAt: 1 } })
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'q1', kind: 'question', workspaceId: 'ws1', title: 'Which database?', askedAt: 2, questions: [{ question: 'Which database?' }] } })
  assert.equal(waiting(), 2)
  service.execute(phone, 'd1', { op: 'decide', conversationId, attentionId: 'p1', allow: true, requestHash: 'h1' })
  assert.equal(waiting(), 1)
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'stopped' })
  assert.equal(waiting(), 0)
  assert.deepEqual(foldChanges(service.open(conversationId, 0).changes).summary, service.store.summary(conversationId))
})

test('stop before the agent started: it never starts', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, worker, calls } = setup(t, {
    handlers: {
      'save-work-order': async () => { await gate; return { status: 'done', result: {} } },
      // Nothing was running to stop.
      stop: async () => ({ status: 'done', result: { ended: true } }),
    },
  })
  const { conversationId } = service.execute(desktop, 'r1', send()).result
  const draining = worker.drain()
  assert.equal(service.execute(phone, 's1', { op: 'stop', conversationId }).outcome, 'accepted')
  release()
  await draining
  await worker.drain()
  assert.equal(calls.filter(([kind]) => kind === 'launch').length, 0)
  const state = service.store.snapshot(conversationId)
  assert.equal(state.summary.status, 'idle')
  assert.equal(state.turns[0].ended.outcome, 'stopped')
})

test('a crash while launching ends the turn as unknown and never launches again', async t => {
  const file = storeFile()
  const first = setup(t, { file, handlers: { launch: () => new Promise(() => {}) } })
  const { conversationId, turnId } = first.service.execute(desktop, 'r1', send()).result
  void first.worker.drain()
  for (let i = 0; i < 50 && first.store.effects('running')[0]?.kind !== 'launch'; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(first.store.effects('running')[0].kind, 'launch')
  // The process dies here: nothing more is written.
  first.worker.close()
  first.store.close()

  const second = setup(t, { file })
  second.worker.recover()
  await second.worker.drain()
  assert.deepEqual(second.calls, [])
  const state = second.store.snapshot(conversationId)
  assert.equal(state.summary.status, 'idle')
  assert.equal(state.turns[0].ended.outcome, 'unknown')
  assert.match(state.turns[0].ended.detail, /may have received the request/)
  assert.equal(second.store.effects().find(effect => effect.kind === 'launch').state, 'retired')
  assert.equal(state.turns[0].id, turnId)
})

test('a crash between effects resumes the turn: saved work orders are kept, unstarted launches run', async t => {
  const file = storeFile()
  const first = setup(t, { file, handlers: { launch: () => new Promise(() => {}) } })
  // Crash after the work order was saved and the launch committed, before the launch ran.
  first.worker.close()
  const { conversationId, turnId } = first.service.execute(desktop, 'r1', send()).result
  const save = first.store.effects('pending')[0]
  first.service.completeEffect(save, { status: 'done', result: { messageId: 'm1' } })
  assert.equal(first.store.effects('pending')[0].kind, 'launch')
  first.store.close()

  const second = setup(t, { file })
  second.worker.recover()
  await second.worker.drain()
  assert.deepEqual(second.calls, [['launch', turnId]])
  assert.equal(second.store.summary(conversationId).status, 'running')
})

test('a crash while saving the work order runs the save again under the same key', async t => {
  const file = storeFile()
  const first = setup(t, { file, handlers: { 'save-work-order': () => new Promise(() => {}) } })
  const { conversationId, turnId } = first.service.execute(desktop, 'r1', send()).result
  void first.worker.drain()
  for (let i = 0; i < 50 && first.store.effects('running').length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5))
  first.worker.close()
  first.store.close()

  const second = setup(t, { file })
  second.worker.recover()
  await second.worker.drain()
  assert.deepEqual(second.calls, [['save', turnId], ['launch', turnId]])
  const save = second.store.effects().find(effect => effect.kind === 'save-work-order')
  assert.equal(save.attempts, 2)
  assert.equal(save.idempotencyKey, `${turnId}:save-work-order`)
  assert.equal(second.store.summary(conversationId).status, 'running')
})

test('after a restart a running turn whose agent is gone ends as interrupted; one still running is left alone', async t => {
  const file = storeFile()
  const first = setup(t, { file })
  const gone = first.service.execute(desktop, 'r1', send()).result
  const alive = first.service.execute(desktop, 'r2', send({ workspaceId: 'ws2' })).result
  await first.worker.drain()
  first.service.report({ kind: 'engine.attention', conversationId: gone.conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', title: 'Edit a file', askedAt: 1 } })
  first.worker.close()
  first.store.close()

  const second = setup(t, { file })
  second.worker.recover({ engineAlive: (conversationId) => conversationId === alive.conversationId })
  const ended = second.store.snapshot(gone.conversationId)
  assert.equal(ended.summary.status, 'idle')
  assert.equal(ended.turns[0].ended.outcome, 'interrupted')
  assert.deepEqual(ended.attention, [])
  assert.equal(second.store.summary(alive.conversationId).status, 'running')
})

test('the store snapshot always equals folding the committed changes', async t => {
  const { service, worker } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send({ model: 'opus', access: 'edits' })).result
  await worker.drain()
  service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'a', kind: 'thinking', text: 'Looking' } })
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', title: 'x', askedAt: 2 } })
  service.execute(phone, 'd1', { op: 'decide', conversationId, attentionId: 'p1', allow: false })
  service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'a', kind: 'thinking', text: 'Looking harder' } })
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: 'ok', usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0, totalTokens: 3 } })
  service.execute(desktop, 'r2', send({ conversationId, text: 'Again' }))
  await worker.drain()
  const all = service.open(conversationId, 0)
  assert.equal(all.kind, 'tail')
  assert.deepEqual(foldChanges(all.changes), service.store.snapshot(conversationId))
  assert.equal(service.open(conversationId).kind, 'snapshot')
})

test('refusals: unknown conversations, other projects, other agents, empty messages, nothing to stop', t => {
  const { service } = setup(t)
  assert.equal(service.execute(desktop, 'x1', send({ conversationId: 'nope' })).error.code, 'not-found')
  assert.equal(service.execute(desktop, 'x2', send({ text: '  ' })).error.code, 'invalid')
  const { conversationId, turnId } = service.execute(desktop, 'x3', send()).result
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  assert.equal(service.execute(desktop, 'x4', send({ conversationId, workspaceId: 'ws2' })).error.code, 'invalid')
  assert.equal(service.execute(desktop, 'x5', send({ conversationId, client: 'codex' })).error.code, 'invalid')
  assert.equal(service.execute(desktop, 'x6', { op: 'stop', conversationId }).outcome, 'conflict')
})

test('effects committed after an idle drain still run without another explicit drain', async t => {
  const { service, worker, calls } = setup(t)
  // Nothing to run: this drain settles at once and must not stick.
  await worker.drain()
  const { turnId } = service.execute(desktop, 'r1', send()).result
  for (let i = 0; i < 100 && calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(calls, [['save', turnId], ['launch', turnId]])
})

test('a message steered into a turn that never reached the agent says so in the turn', async () => {
  const { decideEffect } = await import('./decide.ts')
  const state = { summary: { id: 'c1', workspaceId: 'ws1', client: 'claude-code', status: 'running', activeTurnId: 't1', createdAt: 0, updatedAt: 0 }, attention: [] }
  const effect = { id: 'e1', kind: 'steer', input: { workspaceId: 'ws1', conversationId: 'c1', turnId: 't1', text: 'Also the docs' } }
  assert.deepEqual(decideEffect(state, effect, { status: 'done' }, 1).changes, [])
  const [change] = decideEffect(state, effect, { status: 'failed', error: 'This run is not accepting input.' }, 1).changes
  assert.equal(change.item.kind, 'error')
  assert.match(change.item.text, /did not reach the agent \(This run is not accepting input\): Also the docs/)
})
