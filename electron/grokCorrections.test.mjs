import assert from 'node:assert/strict'
import test from 'node:test'
import { AcpClient } from './acpClient.ts'
import { TaskTracker } from './backgroundTasks.ts'

// Grok's messages as its published source writes them (1.x) and as recorded from 2.0.13; no signed-in Grok has run here.
const tick = () => new Promise(resolve => setImmediate(resolve))
const MODELS = { currentModelId: 'grok-4.6', availableModels: [{ modelId: 'grok-4.6', _meta: { supportsReasoningEffort: true, reasoningEffort: 'high' } }, { modelId: 'grok-4.5' }] }

async function replying({ turn = {}, interject = { result: { status: 'queued' } } } = {}) {
  const sent = [], events = [], ready = []
  const receive = message => client.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))
  const base = {
    cwd: process.cwd(), prompt: 'Tell a story', readOnly: false, mcpServers: [], authentication: 'grok', steering: true, tasks: new TaskTracker(),
    onSession() {}, onEvent: event => { if (!event.live) events.push([event.kind, event.text]) }, onSteering: value => ready.push(value),
    send: line => {
      const message = JSON.parse(line)
      sent.push(message)
      if (message.method === '_x.ai/interject' && interject.error) { queueMicrotask(() => receive({ id: message.id, error: interject.error })); return }
      const result = { initialize: { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'cached_token' }], _meta: { modelState: MODELS } }, 'session/new': { sessionId: 'session' }, 'session/set_model': {}, '_x.ai/interject': interject }[message.method]
      if (result) queueMicrotask(() => receive({ id: message.id, result }))
    },
  }
  const client = new AcpClient({ ...base, ...turn })
  const run = client.run()
  const prompt = () => sent.filter(message => message.method === 'session/prompt').at(-1)
  while (!prompt()) await tick()
  const notice = (method, params) => receive({ method: `_x.ai/${method}`, params: { sessionId: 'session', ...params } })
  const say = text => receive({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  const ended = prompt_id => notice('session/update', { update: { sessionUpdate: 'turn_completed', prompt_id, stop_reason: 'end_turn' } })
  const answer = stopReason => receive({ id: prompt().id, result: { stopReason } })
  const interjected = () => sent.find(message => message.method === '_x.ai/interject').params
  let over = false
  void run.finally(() => { over = true }).catch(() => {})
  return { base, client, run, sent, events, ready, notice, say, ended, answer, interjected, promptId: () => prompt().params._meta.promptId, over: () => over }
}

test('a correction joins Grok\'s reply where Grok takes it in', async t => {
  const g = await replying()
  g.say('Once upon a time.')
  const correction = g.client.steer('Stop there')
  assert.deepEqual({ ...g.interjected(), interjectionId: '' }, { sessionId: 'session', text: 'Stop there', interjectionId: '' })
  g.notice('session/interjection', { text: 'Stop there', interjectionId: g.interjected().interjectionId })
  await correction
  g.say('Stopped.')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  g.ended(g.promptId()); g.answer('end_turn')
  await tick(); t.mock.timers.tick(1500)
  assert.equal((await g.run).stopReason, 'end_turn')
  assert.deepEqual(g.events, [['text', 'Once upon a time.'], ['sent', 'Stop there'], ['text', 'Stopped.']])
  assert.deepEqual(g.ready, [true, false])
  assert.equal(g.sent.filter(message => message.method === 'session/prompt').length, 1)
})

test('a correction too late for the reply is answered before the turn ends', async t => {
  const g = await replying()
  g.say('The end.')
  const correction = g.client.steer('Another')
  g.notice('session/interjection', { text: 'Another', interjectionId: g.interjected().interjectionId })
  await correction
  t.mock.timers.enable({ apis: ['setTimeout'] })
  g.ended(g.promptId()); g.answer('end_turn')
  await tick()
  g.notice('queue/changed', { runningPromptId: 'interject-fallback-1' })
  t.mock.timers.tick(60_000); await tick()
  assert.equal(g.over(), false, 'Grok is still answering it')
  g.say('A second story.')
  g.ended('interject-fallback-1')
  t.mock.timers.tick(1500)
  await g.run
  assert.deepEqual(g.events.map(([, text]) => text), ['The end.', 'Another', 'A second story.'])
})

test('a correction Grok only takes in after the reply still belongs to it, and one it never reports ends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const reported of [true, false]) {
    const g = await replying()
    const correction = g.client.steer('Another')
    await tick()
    g.ended(g.promptId()); g.answer('end_turn')
    await tick(); t.mock.timers.tick(5000); await tick()
    assert.equal(g.over(), false)
    if (reported) {
      g.notice('session/interjection', { text: 'Another', interjectionId: g.interjected().interjectionId })
      g.say('Done.'); g.ended(g.interjected().interjectionId)
    }
    await tick(); t.mock.timers.tick(15_000)
    await g.run; await correction
    assert.deepEqual(g.events[0], ['sent', 'Another'])
  }
})

test('a refused correction, one after Stop and one after the process ends keep the draft', async t => {
  const refused = await replying({ interject: { error: { code: -32601, message: 'Method not found' } } })
  await assert.rejects(refused.client.steer('Now'), /Method not found/)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  refused.answer('end_turn'); await tick(); t.mock.timers.tick(1500)
  await refused.run
  assert.deepEqual(refused.events, [])

  const stopped = await replying()
  const pending = assert.rejects(stopped.client.steer('Now'), /draft is kept/)
  await tick()
  stopped.client.cancel(); stopped.answer('cancelled')
  assert.equal((await stopped.run).stopReason, 'cancelled')
  await pending

  const waiting = await replying()
  const correction = waiting.client.steer('Now')
  waiting.notice('session/interjection', { interjectionId: waiting.interjected().interjectionId })
  await correction
  waiting.answer('end_turn'); await tick()
  waiting.client.cancel()
  assert.equal((await waiting.run).stopReason, 'cancelled')
})

test('Grok is given the model and thinking level together, and only when they change', async () => {
  const chosen = turn => turn.sent.filter(message => message.method === 'session/set_model').map(message => message.params)
  assert.deepEqual(chosen(await replying({ turn: { model: 'grok-4.6' } })), [], 'the model it opened with')
  const g = await replying({ turn: { model: 'grok-4.6', thinking: 'low' } })
  assert.deepEqual(chosen(g), [{ sessionId: 'session', modelId: 'grok-4.6', _meta: { reasoningEffort: 'low' } }])
  g.answer('end_turn'); await g.run
  const next = async turn => {
    const run = g.client.next({ ...g.base, ...turn })
    for (let n = 0; n < 5; n++) await tick()
    g.answer('end_turn'); await run
  }
  await next({ model: 'grok-4.6', thinking: 'low' })
  assert.equal(chosen(g).length, 1)
  // Grok keeps a level until told another, so its usual one is named again.
  await next({ model: 'grok-4.6' })
  await next({ model: 'grok-4.5' })
  assert.deepEqual(chosen(g).slice(1), [{ sessionId: 'session', modelId: 'grok-4.6', _meta: { reasoningEffort: 'high' } }, { sessionId: 'session', modelId: 'grok-4.5' }])
})

test('a reopened Grok conversation is given the model and level chosen now', async () => {
  const models = { currentModelId: 'grok-4.6', availableModels: MODELS.availableModels }
  for (const [turn, expected] of [
    [{ model: 'grok-4.6' }, { modelId: 'grok-4.6', _meta: { reasoningEffort: 'high' } }],
    [{ model: 'grok-4.6', thinking: 'low' }, { modelId: 'grok-4.6', _meta: { reasoningEffort: 'low' } }],
    [{}, undefined],
  ]) {
    const sent = []
    const client = new AcpClient({ cwd: process.cwd(), prompt: 'p', readOnly: false, mcpServers: [], authentication: 'grok', resume: 'kept', ...turn, onSession() {}, onEvent() {}, send: line => {
      const message = JSON.parse(line); sent.push(message)
      const result = message.method === 'initialize' ? { agentCapabilities: { loadSession: true }, _meta: { modelState: models } } : message.method === 'session/prompt' ? { stopReason: 'end_turn' } : {}
      queueMicrotask(() => client.receive(JSON.stringify({ id: message.id, result })))
    } })
    assert.equal((await client.run()).resumed, true)
    assert.deepEqual(sent.find(message => message.method === 'session/set_model')?.params, expected && { sessionId: 'kept', ...expected })
    client.close()
  }
})

test('what a reopened Grok session replays starts nothing', () => {
  const tasks = new TaskTracker()
  const client = new AcpClient({ cwd: '.', prompt: '', readOnly: false, mcpServers: [], authentication: 'grok', tasks, onSession() {}, onEvent() {}, send() {} })
  const notice = _meta => client.receive(JSON.stringify({ jsonrpc: '2.0', method: '_x.ai/task_backgrounded', params: { task_id: 't', command: 'sleep 9', ..._meta } }))
  notice({ _meta: { isReplay: true } })
  assert.equal(tasks.running().length, 0)
  notice({})
  assert.equal(tasks.running().length, 1)
  client.close()
})
