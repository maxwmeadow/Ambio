import assert from 'node:assert/strict'
import test from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { EffectWorker } from '../effects/effectWorker.ts'
import { DeliveryEngine, deskRequestHash, turnItem } from './deliveryEngine.ts'

const desktop = { kind: 'desktop' }
const phone = { kind: 'device', deviceId: 'dev1', name: "Max's iPhone" }
const send = (overrides = {}) => ({ op: 'send', workspaceId: 'ws1', text: 'Fix the login bug', client: 'claude-code', effective: 'edits', ...overrides })

/** archd, the delivery runner and main's deliver, in memory. */
function fakes() {
  const messages = new Map()
  const runs = []
  const events = new Map()
  const desk = { requests: [], resolved: [] }
  const calls = []
  const archd = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push([init.method ?? 'GET', path.split('?')[0], body])
    if (path === '/api/canvas/send') {
      const prior = messages.get(body.id)
      if (prior && JSON.stringify(prior) !== JSON.stringify(body)) return { status: 409, body: { error: 'conflict' } }
      messages.set(body.id, body)
      return { status: 200, body }
    }
    if (path.startsWith('/api/agent/permission?')) return { status: 200, body: desk }
    if (path === '/api/agent/permission/decide') {
      const request = desk.requests.find(item => item.id === body.id)
      if (!request) return { status: 409, body: { error: 'no longer waiting' } }
      desk.requests = desk.requests.filter(item => item !== request)
      desk.resolved.push({ id: body.id, workspaceId: body.workspaceId, messageId: request.messageId, decision: body.decision, decidedBy: body.decidedBy, at: 1 })
      return { status: 200, body: { id: body.id, decision: body.decision } }
    }
    return { status: 404, body: { error: 'not found' } }
  }
  const deliver = async request => {
    calls.push(['deliver', request.messageId, request])
    const message = messages.get(request.messageId)
    if (!message) throw new Error('Could not find this message in this project.')
    const prior = runs.find(run => run.messageId === request.messageId)
    if (prior) return { run: prior }
    const run = { key: `${'a'.repeat(48)}${String(runs.length).padStart(16, '0')}`, workspaceId: request.workspaceId, messageId: request.messageId, threadId: message.threadId, hostId: request.hostId, revision: 'initial', rootPath: '/p', state: 'running', detail: 'Started', logPath: '', startedAt: runs.length }
    runs.push(run)
    events.set(run.key, [])
    return { run }
  }
  const source = {
    list: workspaceId => runs.filter(run => run.workspaceId === workspaceId),
    events: (_workspaceId, key) => events.get(key) ?? [],
    stop: async (_workspaceId, key) => { calls.push(['stop', key]); runs.find(run => run.key === key).state = 'stopping' },
  }
  return { archd, deliver, source, runs, events, desk, calls, messages }
}

function setup(t, options = {}) {
  const store = new HostStore(':memory:')
  let ids = 0
  const service = new ConversationService(store, { newId: prefix => `${prefix}_${++ids}` })
  const world = fakes()
  const engine = new DeliveryEngine(service, { archd: world.archd, deliver: options.deliver ?? world.deliver, runs: world.source, deskIntervalMs: 60_000, ...(options.title ? { title: options.title } : {}), ...(options.asking ? { asking: options.asking } : {}) })
  const worker = new EffectWorker(service, engine.handlers())
  t.after(() => { engine.close(); worker.close(); store.close() })
  return { store, service, engine, worker, ...world }
}

test('a host turn is saved as a canvas message on its conversation and started through deliver', async t => {
  const { service, worker, messages, calls, store } = setup(t)
  const { conversationId, turnId } = service.execute(phone, 'r1', send({ model: 'opus', access: 'edits' })).result
  await worker.drain()
  const message = messages.get(turnId)
  assert.equal(message.threadId, conversationId)
  assert.equal(message.note, 'Fix the login bug')
  assert.equal(message.plan, false)
  assert.equal(message.deliveryMode, 'addressed')
  const delivered = calls.find(call => call[0] === 'deliver')[2]
  assert.deepEqual(delivered, { workspaceId: 'ws1', messageId: turnId, hostId: 'claude-code', model: 'opus', access: 'edits' })
  assert.equal(store.summary(conversationId).status, 'running')
})

test('a turn sent with /plan reaches archd as a plan turn', async t => {
  const { service, worker, messages } = setup(t)
  const { turnId } = service.execute(phone, 'r1', send({ plan: true })).result
  await worker.drain()
  assert.equal(messages.get(turnId).plan, true)
})

test('a phone’s attachments reach archd as the message’s references, as the desktop sends them', async t => {
  const { service, worker, messages } = setup(t)
  const attachments = [{ path: '/data/attachments/ws1/phone-1/photo.jpg', kind: 'image', label: 'photo.jpg' }]
  const { turnId } = service.execute(phone, 'r1', send({ attachments })).result
  await worker.drain()
  assert.deepEqual(JSON.parse(messages.get(turnId).selection), [`ambio://path/${encodeURIComponent(attachments[0].path)}?label=photo.jpg&kind=image`])
})

test('what the agent does becomes turn items, and its end ends the turn with the answer', async t => {
  const { service, worker, engine, runs, events, store } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  const run = runs[0]
  events.get(run.key).push(
    { at: 1, kind: 'thinking', text: 'Reading the login flow' },
    { at: 2, kind: 'tool', id: 't1', text: 'Read', input: 'src/login.ts', status: 'running' },
    { at: 3, kind: 'text', text: 'Half a sente', live: true },
  )
  engine.runUpdated('ws1', run.key)
  let turn = store.snapshot(conversationId).turns.find(item => item.id === turnId)
  assert.deepEqual(turn.items.map(item => item.kind), ['thinking', 'tool'], 'text still being written is not an item yet')

  // A tool's later snapshot replaces its item; unchanged items are not reported again.
  const rev = store.rev(conversationId)
  events.get(run.key)[1] = { at: 2, kind: 'tool', id: 't1', text: 'Read', input: 'src/login.ts', output: '42 lines', status: 'completed' }
  events.get(run.key)[2] = { at: 4, kind: 'text', text: 'Fixed the redirect.' }
  engine.runUpdated('ws1', run.key)
  assert.equal(store.rev(conversationId), rev + 2)
  turn = store.snapshot(conversationId).turns.find(item => item.id === turnId)
  assert.equal(turn.items[1].tool.status, 'completed')
  assert.equal(turn.items.length, 3)

  run.state = 'completed'
  engine.runUpdated('ws1', run.key)
  engine.runUpdated('ws1', run.key)
  turn = store.snapshot(conversationId).turns.find(item => item.id === turnId)
  assert.equal(turn.ended.outcome, 'completed')
  assert.equal(turn.ended.answer, 'Fixed the redirect.')
  assert.equal(store.summary(conversationId).status, 'idle')
})

test('runs that are not host turns are left alone', async t => {
  const { engine, runs, events, store } = setup(t)
  runs.push({ key: 'b'.repeat(64), workspaceId: 'ws1', messageId: 'desktop-message', threadId: 'desktop-thread', state: 'running', startedAt: 0 })
  events.set('b'.repeat(64), [{ at: 1, kind: 'text', text: 'hi' }])
  engine.runUpdated('ws1', 'b'.repeat(64))
  assert.equal(store.listConversations('ws1').length, 0)
})

test('a launch deliver refuses fails the turn; nothing is retried', async t => {
  const { service, worker, store } = setup(t, { deliver: async () => { throw new Error('This project is unavailable.') } })
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  const turn = store.snapshot(conversationId).turns.find(item => item.id === turnId)
  assert.equal(turn.ended.outcome, 'launch-failed')
  // Why it did not start is its failure, the same field a run's own failure fills.
  assert.deepEqual(turn.ended.failure, { class: 'other', message: 'This project is unavailable.', retryable: false })
  assert.equal(turn.ended.detail, undefined)
})

test('a launched turn records the folder its agent works in, so every client shows paths the same way', async t => {
  const { service, worker, store } = setup(t)
  const { conversationId, turnId } = service.execute(phone, 'r1', send()).result
  await worker.drain()
  assert.equal(store.snapshot(conversationId).turns.find(item => item.id === turnId).rootPath, '/p')
})

test('a conversation takes the name the desktop keeps for it, once, and follows a rename', async t => {
  const titles = new Map()
  const { service, worker, engine, runs, store } = setup(t, { title: (_workspaceId, id) => titles.get(id) })
  const { conversationId } = service.execute(phone, 'r1', send()).result
  await worker.drain()
  engine.runUpdated('ws1', runs[0].key)
  assert.equal(store.summary(conversationId).title, undefined)
  titles.set(conversationId, 'Fix the login bug')
  engine.runUpdated('ws1', runs[0].key)
  const rev = store.snapshot(conversationId).rev
  engine.runUpdated('ws1', runs[0].key)
  assert.equal(store.snapshot(conversationId).rev, rev)
  assert.equal(store.summary(conversationId).title, 'Fix the login bug')
  titles.set(conversationId, 'Login redirect loop')
  engine.runUpdated('ws1', runs[0].key)
  assert.equal(store.summary(conversationId).title, 'Login redirect loop')
})

test('a failed tool call reaches the phone as the failed step it was', () => {
  const item = turnItem('k'.repeat(64), 0, { at: 1, id: 'c:1', kind: 'error', text: 'Bash · npm test', exitCode: 1 })
  assert.equal(item.kind, 'tool')
  assert.equal(item.tool.status, 'failed')
  assert.equal(item.tool.exitCode, 1)
})

test('stop stops the run, and the run ending ends the turn as stopped', async t => {
  const { service, worker, engine, runs, calls, store } = setup(t)
  const { conversationId, turnId } = service.execute(phone, 'r1', send()).result
  await worker.drain()
  service.execute(phone, 'r2', { op: 'stop', conversationId })
  await worker.drain()
  assert.ok(calls.some(call => call[0] === 'stop' && call[1] === runs[0].key))
  assert.equal(store.summary(conversationId).status, 'stopping')
  runs[0].state = 'stopped'
  engine.runUpdated('ws1', runs[0].key)
  assert.equal(store.snapshot(conversationId).turns.find(item => item.id === turnId).ended.outcome, 'stopped')
})

test('a desk request for a host turn opens attention; a decision reaches archd with who made it', async t => {
  const { service, worker, engine, desk, calls, store } = setup(t)
  const { conversationId, turnId } = service.execute(phone, 'r1', send()).result
  await worker.drain()
  const request = { id: 'perm1', workspaceId: 'ws1', messageId: turnId, hostId: 'claude-code', title: 'Run npm test', detail: 'npm test', askedAt: 5, expiresAt: 600_005 }
  desk.requests.push(request, { ...request, id: 'other', messageId: 'someone-else' })
  await engine.readDesk()
  await engine.readDesk()
  const open = store.openAttention(conversationId)
  assert.equal(open.length, 1, 'opened once, and only for the host turn')
  assert.equal(open[0].kind, 'permission')
  assert.equal(open[0].requestHash, deskRequestHash(request))
  assert.equal(open[0].deadline, 600_005)

  const decided = service.execute(phone, 'r2', { op: 'decide', conversationId, attentionId: 'perm1', allow: true, requestHash: open[0].requestHash })
  assert.equal(decided.outcome, 'accepted')
  await worker.drain()
  const call = calls.find(item => item[1] === '/api/agent/permission/decide')
  assert.deepEqual(call[2], { workspaceId: 'ws1', id: 'perm1', decision: 'allow', decidedBy: "Max's iPhone" })
  assert.equal(store.openAttention(conversationId).length, 0)
})

test('a question answered at the desktop closes on the phone as answered', async t => {
  const { service, worker, engine, desk, store } = setup(t)
  const { conversationId, turnId } = service.execute(phone, 'r1', send()).result
  await worker.drain()
  desk.requests.push({ id: 'q1', workspaceId: 'ws1', messageId: turnId, hostId: 'claude-code', title: 'Which database?', kind: 'question', questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }] }], askedAt: 1, expiresAt: 2 })
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId)[0].kind, 'question')
  desk.requests = []
  desk.resolved.push({ id: 'q1', workspaceId: 'ws1', messageId: turnId, decision: 'answer', at: 3 })
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId).length, 0)
  const closed = store.open(conversationId, 0).changes.map(item => item.change).find(change => change.kind === 'attention.closed')
  assert.equal(closed.outcome, 'answered')
  assert.equal(closed.delivered, true)
})

test('recovery asks the runner whether a turn is still running', async t => {
  const { service, worker, engine, runs, store } = setup(t)
  const { conversationId, turnId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  assert.equal(engine.engineAlive(conversationId, turnId), true)
  runs[0].state = 'interrupted'
  assert.equal(engine.engineAlive(conversationId, turnId), false)
  // Settling, before the worker's recovery, ends a run that ended while nothing was listening with its real outcome.
  engine.settle()
  assert.equal(store.summary(conversationId).status, 'idle')
  assert.equal(store.summary(conversationId).lastOutcome, 'interrupted')
})

test('an error that offers a sign-in says so on its item, for clients that cannot sign in', () => {
  const item = turnItem('run-key-0123456789', 3, { at: 1, kind: 'error', text: 'Not logged in', signIn: { id: 'claude-code' } })
  assert.equal(item.signIn, true)
  assert.equal(turnItem('run-key-0123456789', 4, { at: 1, kind: 'error', text: 'Boom' }).signIn, undefined)
})

test('a card of the conversation\u2019s own opens while it is idle, outlives its turns and is answered at the desk', async t => {
  const { service, worker, engine, desk, calls, store, runs } = setup(t, { asking: () => [{ workspaceId: 'ws1' }] })
  const { conversationId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  const card = { id: 'card1', workspaceId: 'ws1', conversationId, hostId: 'claude-code', title: 'Start a session', detail: 'Codex', kind: 'session', askedAt: 5 }
  desk.requests.push(card, { ...card, id: 'elsewhere', conversationId: 'unknown' })
  await engine.readDesk()
  assert.deepEqual(store.openAttention(conversationId).map(item => [item.id, item.standing]), [['card1', true]])
  runs[0].state = 'exited'
  engine.settle()
  assert.equal(store.summary(conversationId).status, 'idle')
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId).length, 1, 'the end of the turn leaves it up')
  assert.equal(store.summary(conversationId).waiting, 1)
  const decided = service.execute(phone, 'r2', { op: 'decide', conversationId, attentionId: 'card1', allow: true, requestHash: store.openAttention(conversationId)[0].requestHash })
  assert.equal(decided.outcome, 'accepted')
  await worker.drain()
  assert.equal(calls.find(item => item[1] === '/api/agent/permission/decide')[2].decision, 'allow')
  assert.equal(store.openAttention(conversationId).length, 0)
  // Taken down at the desk while nothing runs, it closes too.
  desk.requests = [{ ...card, id: 'card2' }]
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId).length, 1)
  desk.requests = []
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId).length, 0)
})

test('a question the agent carries on without is counted apart, and is answered after its turn, blank included', async t => {
  const { service, worker, engine, desk, calls, store, runs } = setup(t, { asking: () => [{ workspaceId: 'ws1' }] })
  const { conversationId } = service.execute(desktop, 'r1', send()).result
  await worker.drain()
  const ask = id => ({ id, workspaceId: 'ws1', conversationId, hostId: 'claude-code', title: 'How long?', kind: 'question', questions: [{ question: 'How long?' }], pinned: { about: 'Checkout', meanwhile: 'Building 30 days' }, askedAt: 5 })
  desk.requests.push(ask('q1'), ask('q2'))
  await engine.readDesk()
  assert.deepEqual([store.summary(conversationId).waiting, store.summary(conversationId).pinned], [2, 2])
  assert.deepEqual(store.openAttention(conversationId)[0].pinned, { about: 'Checkout', meanwhile: 'Building 30 days' })
  runs[0].state = 'exited'
  engine.settle()
  await engine.readDesk()
  assert.equal(store.openAttention(conversationId).length, 2)
  const answer = (id, attentionId, text) => service.execute(phone, id, { op: 'answer', conversationId, attentionId, answers: { 'How long?': text } })
  assert.equal(answer('r2', 'q1', '7 days').outcome, 'accepted')
  assert.equal(answer('r3', 'q2', '').outcome, 'accepted')
  await worker.drain()
  const sent = calls.filter(item => item[1] === '/api/agent/permission/decide').map(item => [item[2].id, item[2].decision, item[2].answers?.['How long?']])
  assert.deepEqual(sent.map(item => item.slice(0, 2)), [['q1', 'answer'], ['q2', 'deny']])
  assert.equal(sent[0][2], '7 days')
  assert.equal(store.summary(conversationId).waiting, 0)
  assert.equal(store.summary(conversationId).pinned, 0)
})
