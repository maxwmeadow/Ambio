import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { EffectWorker } from '../effects/effectWorker.ts'
import { DeliveryEngine, INGESTED_SINCE } from './deliveryEngine.ts'
import { ChatEngine, chatConversationId } from './chatEngine.ts'
import { foldChanges } from '../../src/shared/remote/projection.ts'

const phone = { kind: 'device', deviceId: 'dev1', name: "Max's iPhone" }
const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY

/** archd's messages, the runner's runs and their events, in memory. */
function world() {
  const messages = new Map()
  const runs = []
  const events = new Map()
  const archd = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    if (url === '/api/canvas/send') { messages.set(body.id, { ...body, createdAt: NOW }); return { status: 200, body } }
    if (url.startsWith('/api/canvas/message?')) {
      const id = new URLSearchParams(url.split('?')[1]).get('messageId')
      const message = messages.get(id)
      return message ? { status: 200, body: message } : { status: 404, body: { error: 'not found' } }
    }
    if (url.startsWith('/api/agent/permission?')) return { status: 200, body: { requests: [], resolved: [] } }
    return { status: 404, body: {} }
  }
  /** A run the desktop started on its own: a canvas message, then the runner's receipt. */
  const desktopRun = ({ messageId, threadId = messageId, note = 'Fix the build', hostId = 'codex', state = 'running', startedAt = NOW, access }) => {
    messages.set(messageId, { id: messageId, threadId, note, plan: false, createdAt: startedAt })
    const run = { key: `${'b'.repeat(48)}${String(runs.length).padStart(16, '0')}`, workspaceId: 'ws1', messageId, threadId, hostId, revision: 'initial', rootPath: '/p', state, detail: '', logPath: '', startedAt, ...(access ? { access } : {}) }
    runs.push(run)
    events.set(run.key, [])
    return run
  }
  const deliver = async request => {
    const message = messages.get(request.messageId)
    const run = { key: `${'a'.repeat(48)}${String(runs.length).padStart(16, '0')}`, workspaceId: request.workspaceId, messageId: request.messageId, threadId: message.threadId, hostId: request.hostId, revision: 'initial', rootPath: '/p', state: 'running', detail: '', logPath: '', startedAt: NOW }
    runs.push(run)
    events.set(run.key, [])
    return { run }
  }
  const source = {
    list: workspaceId => runs.filter(run => run.workspaceId === workspaceId),
    events: (_workspaceId, key) => events.get(key) ?? [],
    stop: async () => {},
  }
  return { messages, runs, events, archd, deliver, source, desktopRun }
}

function open(t, w, file = ':memory:', options = {}) {
  const store = new HostStore(file)
  let ids = 0
  const service = new ConversationService(store, { newId: prefix => `${prefix}_${++ids}`, now: () => NOW })
  const engine = new DeliveryEngine(service, {
    archd: w.archd, deliver: w.deliver, runs: w.source, deskIntervalMs: 60_000, now: () => NOW,
    workspaces: () => ['ws1'], title: (_workspaceId, conversationId) => options.titles?.get(conversationId),
  })
  const worker = new EffectWorker(service, engine.handlers())
  const close = () => { engine.close(); worker.close(); store.close() }
  t.after(() => { try { close() } catch { /* closed by the test */ } })
  return { store, service, engine, worker, close }
}

/** Lets the engine's read of archd finish. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test('a conversation started on the desktop is ingested with its title, standing and turns', async t => {
  const w = world()
  const { store, engine } = open(t, w, ':memory:', { titles: new Map([['m1', 'Fix the build']]) })
  const run = w.desktopRun({ messageId: 'm1', access: 'confirm' })
  w.events.get(run.key).push({ at: 1, kind: 'tool', id: 't1', text: 'Run', input: 'npm test', status: 'running' })
  engine.runUpdated('ws1', run.key)
  await settled()

  const state = store.snapshot('m1')
  assert.equal(state.summary.title, 'Fix the build')
  assert.equal(state.summary.client, 'codex')
  assert.equal(state.summary.status, 'running')
  assert.equal(state.summary.activeTurnId, 'm1')
  assert.deepEqual(state.turns[0].by, { kind: 'desktop' })
  assert.equal(state.turns[0].request.text, 'Fix the build')
  assert.equal(state.turns[0].access, 'confirm')
  assert.equal(state.turns[0].effective, 'commands', 'Codex Ask me keeps its sandbox, where commands run')
  assert.equal(state.turns[0].rootPath, '/p')
  assert.equal(state.turns[0].items[0].tool.input, 'npm test')
  assert.deepEqual(store.listConversations('ws1').map(item => item.id), ['m1'], 'the phone lists it')

  // How full its context is follows the run, and is committed only when it changes.
  run.context = { used: 171000, window: 200000, compacting: true }
  engine.runUpdated('ws1', run.key)
  assert.deepEqual(store.snapshot('m1').summary.context, run.context)
  const read = store.rev('m1')
  engine.runUpdated('ws1', run.key)
  assert.equal(store.rev('m1'), read)

  w.events.get(run.key).push({ at: 2, kind: 'text', text: 'All green.' })
  run.state = 'completed'
  engine.runUpdated('ws1', run.key)
  const ended = store.snapshot('m1')
  assert.equal(ended.summary.status, 'idle')
  assert.equal(ended.summary.lastOutcome, 'completed')
  assert.deepEqual(ended.summary.context, { used: 171000, window: 200000 }, 'nothing compacts once the turn is over')
  assert.equal(ended.turns[0].ended.answer, 'All green.')
  // A reader folding the change log reaches the same state as the store.
  const folded = foldChanges(store.open('m1', 0).changes)
  assert.deepEqual(folded.turns, ended.turns)
})

test('a desktop reply into a conversation the phone started becomes its next turn', async t => {
  const w = world()
  const { store, service, worker, engine } = open(t, w)
  const { conversationId } = service.execute(phone, 'r1', { op: 'send', workspaceId: 'ws1', text: 'Start', client: 'claude-code', effective: 'edits' }).result
  await worker.drain()
  w.runs[0].state = 'completed'
  engine.runUpdated('ws1', w.runs[0].key)
  assert.equal(store.summary(conversationId).status, 'idle')

  const reply = w.desktopRun({ messageId: 'm2', threadId: conversationId, note: 'Now add tests', hostId: 'claude-code' })
  engine.runUpdated('ws1', reply.key)
  await settled()
  const state = store.snapshot(conversationId)
  assert.deepEqual(state.turns.map(turn => turn.request.text), ['Start', 'Now add tests'])
  assert.deepEqual(state.turns[1].by, { kind: 'desktop' })
  assert.equal(state.summary.activeTurnId, 'm2')
  assert.equal(state.summary.status, 'running')
})

test('ingest is idempotent: repeated reads and a second backfill commit nothing new', async t => {
  const w = world()
  const { store, engine } = open(t, w)
  const run = w.desktopRun({ messageId: 'm1' })
  w.events.get(run.key).push({ at: 1, kind: 'text', text: 'Done.' })
  run.state = 'completed'
  engine.runUpdated('ws1', run.key)
  engine.runUpdated('ws1', run.key)
  await settled()
  const rev = store.rev('m1')
  engine.runUpdated('ws1', run.key)
  engine.start()
  await engine.ready()
  assert.equal(store.rev('m1'), rev)
  assert.equal(store.snapshot('m1').turns.length, 1)
  assert.equal(store.snapshot('m1').turns[0].items.length, 1)
})

test('a run whose request archd no longer has, and setup mapping, are not conversations', async t => {
  const w = world()
  const { store, engine } = open(t, w)
  const gone = w.desktopRun({ messageId: 'gone' })
  w.messages.delete('gone')
  const mapping = w.desktopRun({ messageId: 'map' })
  mapping.mappingAttemptId = 'attempt'
  engine.runUpdated('ws1', gone.key)
  engine.runUpdated('ws1', mapping.key)
  await settled()
  assert.deepEqual(store.listConversations('ws1'), [])
})

test('after a restart, runs started or ended while the host was away are ingested with their real outcome', async t => {
  const w = world()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-ingest-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'host.sqlite')
  const first = open(t, w, file)
  const running = w.desktopRun({ messageId: 'm1' })
  first.engine.runUpdated('ws1', running.key)
  await settled()
  assert.equal(first.store.summary('m1').status, 'running')
  first.close()

  // While the host was away: the run finished, and another conversation started and ended.
  w.events.get(running.key).push({ at: 2, kind: 'text', text: 'Finished.' })
  running.state = 'completed'
  const later = w.desktopRun({ messageId: 'm2', state: 'failed', startedAt: NOW - DAY })
  const old = w.desktopRun({ messageId: 'm3', state: 'completed', startedAt: NOW - 30 * DAY })

  const second = open(t, w, file)
  // As HostRuntime.open does: settle, then recovery, then start.
  second.engine.settle()
  second.worker.recover({ engineAlive: (conversationId, turnId) => second.engine.engineAlive(conversationId, turnId) })
  second.engine.start()
  await second.engine.ready()
  assert.equal(second.store.summary('m1').lastOutcome, 'completed', 'not interrupted: the run is known to have finished')
  assert.equal(second.store.snapshot('m1').turns[0].ended.answer, 'Finished.')
  assert.equal(second.store.summary('m2').lastOutcome, 'failed')
  assert.equal(second.store.summary(old.messageId), undefined, 'older than the first backfill window')
  assert.equal(Number(second.store.meta(INGESTED_SINCE)), NOW)
  assert.equal(later.messageId, 'm2')
  // Windows will not remove the folder while the database is open.
  second.close()
})

test('the decider leaves Ambio chat to the chat engine, which sends through AgentChat', t => {
  const w = world()
  const { service } = open(t, w)
  const receipt = service.execute(phone, 'r1', { op: 'send', workspaceId: 'ws1', text: 'Hi', client: '@chat', effective: 'read-only' })
  assert.equal(receipt.outcome, 'rejected')
  assert.equal(receipt.error.code, 'unavailable')
})

/** AgentChat, in memory. */
function chat() {
  const conversations = new Map()
  const calls = []
  const snapshots = new Map()
  const decisions = new Map()
  const source = {
    list: workspaceId => [...conversations.values()].filter(item => item.workspaceId === workspaceId),
    cached: id => ({ ...snapshots.get(id), approvals: [], questions: [] }),
    snapshot: async id => snapshots.get(id),
    stop: async id => { calls.push(['stop', id]); snapshots.get(id).conversation.state = 'interrupted' },
    approve: async (id, requestId, allow) => { calls.push(['approve', id, requestId, allow]) },
    answer: async (id, requestId, answers) => { calls.push(['answer', id, requestId, answers]) },
    decision: requestId => decisions.get(requestId),
    create: async (workspaceId, providerId, model) => {
      calls.push(['create', workspaceId, providerId, model])
      const id = `new${calls.length}`
      put({ conversation: conversation({ id, workspaceId, providerId, model: model ?? 'gpt-5', state: 'idle', title: 'New conversation' }), messages: [], approvals: [], questions: [] })
      return { id, providerId }
    },
    send: async input => {
      calls.push(['send', input])
      const snapshot = snapshots.get(input.conversationId)
      snapshot.conversation.state = 'working'
      snapshot.messages.push({ id: `u${snapshot.messages.length}`, role: 'user', parts: [{ id: 'p', kind: 'text', text: input.text }], createdAt: NOW })
    },
  }
  const put = snapshot => { conversations.set(snapshot.conversation.id, snapshot.conversation); snapshots.set(snapshot.conversation.id, snapshot); return snapshot }
  return { source, put, calls, decisions }
}

const conversation = (overrides = {}) => ({ id: 'c1', workspaceId: 'ws1', rootPath: '/p', providerId: 'openai', model: 'gpt-5', title: 'Explain the map', plan: false, createdAt: 1, updatedAt: NOW, state: 'working', ...overrides })

test('Ambio chat conversations are ingested: turns per request, settled parts, waiting requests, the end', async t => {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const c = chat()
  const engine = new ChatEngine(service, { chat: c.source, workspaces: () => ['ws1'], now: () => NOW })
  t.after(() => store.close())
  const id = chatConversationId('c1')
  const snapshot = c.put({
    conversation: conversation(),
    messages: [
      { id: 'u1', role: 'user', parts: [{ id: 'p0', kind: 'text', text: 'What is this?' }], createdAt: 5 },
      { id: 'a1', role: 'assistant', parts: [{ id: 'p1', kind: 'text', text: 'A map.' }], completedAt: 6 },
      { id: 'u2', role: 'user', parts: [{ id: 'p2', kind: 'text', text: 'Change it' }], createdAt: 7 },
      { id: 'a2', role: 'assistant', parts: [{ id: 'p3', kind: 'tool', tool: 'edit', state: 'running', text: '' }, { id: 'p4', kind: 'text', text: 'Edit' }] },
    ],
    approvals: [{ id: 'perm1', permission: 'edit', patterns: ['src/a.ts'] }],
    questions: [],
  })
  engine.snapshotted(snapshot)
  let state = store.snapshot(id)
  assert.equal(state.summary.client, '@chat')
  assert.equal(state.summary.title, 'Explain the map')
  assert.equal(state.summary.status, 'running')
  assert.equal(state.summary.waiting, 1)
  assert.deepEqual(state.turns.map(turn => turn.id), ['u1', 'u2'])
  assert.equal(state.turns[0].ended.outcome, 'completed')
  assert.equal(state.turns[0].ended.answer, 'A map.')
  assert.equal(state.turns[1].effective, 'read-only')
  assert.deepEqual(state.turns[1].items.map(item => item.kind), ['tool'], 'text still being written is not an item yet')
  assert.equal(state.attention[0].kind, 'permission')

  // The same snapshot again commits nothing.
  const rev = store.rev(id)
  engine.snapshotted(snapshot)
  assert.equal(store.rev(id), rev)

  // Approved on the computer, then done: closed as allowed, the way AgentChat answered it.
  c.decisions.set('perm1', 'allowed')
  const before = store.rev(id)
  snapshot.approvals = []
  snapshot.messages[3] = { ...snapshot.messages[3], completedAt: 9, parts: [{ id: 'p3', kind: 'tool', tool: 'edit', state: 'completed', text: 'ok' }, { id: 'p4', kind: 'text', text: 'Edited.' }] }
  snapshot.conversation.state = 'idle'
  engine.snapshotted(snapshot)
  state = store.snapshot(id)
  assert.equal(state.summary.status, 'idle')
  assert.equal(state.summary.waiting, 0)
  assert.equal(state.turns[1].ended.answer, 'Edited.')
  assert.equal(state.turns[1].items.length, 2)
  const closed = store.open(id, before).changes.find(item => item.change.kind === 'attention.closed')
  assert.equal(closed.change.outcome, 'allowed')
})

test('a decision on a chat conversation goes to AgentChat, not the permission desk', async t => {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const c = chat()
  const engine = new ChatEngine(service, { chat: c.source, now: () => NOW })
  const worker = new EffectWorker(service, engine.handlers())
  t.after(() => { worker.close(); store.close() })
  const id = chatConversationId('c1')
  engine.snapshotted(c.put({
    conversation: conversation(),
    messages: [{ id: 'u1', role: 'user', parts: [{ id: 'p0', kind: 'text', text: 'Go' }] }],
    approvals: [],
    questions: [{ id: 'q1', questions: [{ header: 'Pick', question: 'Which file?', options: [{ label: 'a.ts', description: '' }] }] }],
  }))
  const attention = store.openAttention(id)[0]
  assert.equal(attention.kind, 'question')
  assert.equal(service.execute(phone, 'r1', { op: 'answer', conversationId: id, attentionId: 'q1', answers: { 'Which file?': 'a.ts' } }).outcome, 'accepted')
  await worker.drain()
  assert.deepEqual(c.calls, [['answer', 'c1', 'q1', [['a.ts']]]])
})

test('a chat conversation that ended while the host was away settles from AgentChat', t => {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const c = chat()
  const engine = new ChatEngine(service, { chat: c.source, now: () => NOW })
  t.after(() => store.close())
  const snapshot = c.put({ conversation: conversation(), messages: [{ id: 'u1', role: 'user', parts: [{ id: 'p0', kind: 'text', text: 'Go' }] }], approvals: [], questions: [] })
  engine.snapshotted(snapshot)
  snapshot.conversation.state = 'failed'
  snapshot.conversation.error = 'The model request failed.'
  engine.settle()
  const summary = store.summary(chatConversationId('c1'))
  assert.equal(summary.status, 'idle')
  assert.equal(summary.lastOutcome, 'failed')
})

test('a phone starts and continues an Ambio chat conversation, its turns its own', async t => {
  const { RemoteCommands } = await import('../remote/commands.ts')
  const { AuditLog } = await import('../remote/audit.ts')
  const { DEFAULT_GRANTS } = await import('../policy/authorization.ts')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const c = chat()
  const sending = []
  const engine = new ChatEngine(service, { chat: c.source, now: () => NOW, sending: id => sending.push(id ?? 'new') })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-'))
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const device = { kind: 'device', deviceId: 'dev1', name: 'Phone' }
  const grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }
  const models = async () => [{ id: 'openai::gpt-5', label: 'gpt-5' }, { id: 'local::llama', label: 'llama' }]
  const remote = new RemoteCommands(service, new AuditLog(dir), principal => (principal.kind === 'device' ? grants : undefined), { chat: engine, models })

  // No model chosen: the first connection's default.
  const started = await remote.run(device, 'r1', 'send', { workspaceId: 'ws1', text: 'Explain the map', client: '@chat' })
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.deepEqual(c.calls[0], ['create', 'ws1', 'openai', undefined])
  const id = started.result.conversationId
  let state = store.snapshot(id)
  assert.equal(state.summary.client, '@chat')
  assert.equal(state.summary.status, 'running')
  assert.equal(state.turns[0].by.deviceId, 'dev1')
  assert.equal(state.turns[0].request.text, 'Explain the map')
  assert.equal(state.turns[0].model, 'openai::gpt-5')

  // The same request again sends nothing more.
  await remote.run(device, 'r1', 'send', { workspaceId: 'ws1', text: 'Explain the map', client: '@chat' })
  assert.equal(c.calls.filter(call => call[0] === 'send').length, 1)
  assert.match(c.calls[1][1].requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)

  // A turn under way refuses another; once idle, a follow-up on the same connection goes.
  assert.equal((await remote.run(device, 'r2', 'send', { workspaceId: 'ws1', conversationId: id, text: 'More', client: '@chat' })).error.code, 'conflict')
  const snapshot = await c.source.snapshot(id.slice('chat:'.length))
  snapshot.conversation.state = 'idle'
  engine.snapshotted(snapshot)
  assert.equal((await remote.run(device, 'r3', 'send', { workspaceId: 'ws1', conversationId: id, text: 'Use llama', client: '@chat', model: 'local::llama' })).error.code, 'conflict')
  const next = await remote.run(device, 'r4', 'send', { workspaceId: 'ws1', conversationId: id, text: 'More', client: '@chat', model: 'openai::gpt-5', plan: true })
  assert.equal(next.ok, true, JSON.stringify(next))
  assert.deepEqual(c.calls.at(-1)[1], { conversationId: id.slice('chat:'.length), text: 'More', requestId: c.calls.at(-1)[1].requestId, plan: true, model: 'gpt-5' })
  state = store.snapshot(id)
  assert.equal(state.turns.length, 2)
  assert.equal(state.turns[1].by.deviceId, 'dev1')
  // The desktop's checks ran before each send: a new conversation, then this one.
  assert.deepEqual([sending[0], sending.at(-1)], ['new', id.slice('chat:'.length)])
})

test('a team led by Ambio chat starts on its connection and leads the team from its first message', async t => {
  const { RemoteCommands } = await import('../remote/commands.ts')
  const { AuditLog } = await import('../remote/audit.ts')
  const { DEFAULT_GRANTS } = await import('../policy/authorization.ts')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const store = new HostStore(':memory:')
  const service = new ConversationService(store, { now: () => NOW })
  const c = chat()
  const led = [], left = []
  const engine = new ChatEngine(service, { chat: c.source, now: () => NOW, lead: (...args) => led.push([...args, c.calls.length]), leave: (...args) => left.push(args) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-'))
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const device = { kind: 'device', deviceId: 'dev1', name: 'Phone' }
  const grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }
  let leading
  const team = { id: 't1', name: 'Thinkers', lead: { client: 'ambio-chat', connection: 'local' }, leadName: 'Ambio chat (Local)', roles: ['Researcher'], clients: ['ambio-chat'] }
  const remote = new RemoteCommands(service, new AuditLog(dir), principal => (principal.kind === 'device' ? grants : undefined), {
    chat: engine, models: async () => [{ id: 'openai::gpt-5', label: 'gpt-5' }],
    teams: { list: () => [team], leading: () => leading, session: () => undefined, stop: async () => {} },
  })
  const sent = await remote.run(device, 'r1', 'send', { workspaceId: 'ws1', text: 'Look into it', client: 'team:t1' })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  // Its own connection, not the first one offered; bound after it was created and before the message went.
  assert.deepEqual(c.calls[0], ['create', 'ws1', 'local', undefined])
  assert.deepEqual(led, [['ws1', 'new1', 't1', {}, 1]])
  assert.equal(c.calls[1][0], 'send')

  // Ambio chat alone takes it back, before the message goes.
  leading = { id: 't1', lead: team.lead, clients: ['ambio-chat'], working: false, access: {} }
  service.reportAll([{ kind: 'engine.ended', conversationId: sent.result.conversationId, turnId: store.summary(sent.result.conversationId).activeTurnId, outcome: 'completed' }])
  const alone = await remote.run(device, 'r2', 'send', { workspaceId: 'ws1', conversationId: sent.result.conversationId, text: 'On your own', client: '@chat', leaveTeam: true })
  assert.equal(alone.ok, true, JSON.stringify(alone))
  assert.deepEqual(left, [['ws1', 'new1']])
})
