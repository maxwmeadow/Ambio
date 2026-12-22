import assert from 'node:assert/strict'
import test from 'node:test'
import { AcpClient } from './acpClient.ts'
import { TaskTracker } from './backgroundTasks.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))

/** A Copilot in the middle of a reply, in the messages 1.0.129 sends. */
async function replying({ supported = true, outcome = 'injected' } = {}) {
  const sent = [], events = [], ready = []
  const receive = message => client.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))
  const client = new AcpClient({
    cwd: process.cwd(), prompt: 'Tell a story', readOnly: false, mcpServers: [], copilot: true, steering: true, tasks: new TaskTracker(),
    onSession() {}, onEvent: event => { if (!event.live) events.push(event.kind === 'tool' ? [event.kind, event.status] : [event.kind, event.text]) }, onSteering: value => ready.push(value),
    send: line => {
      const message = JSON.parse(line)
      sent.push(message)
      const result = { initialize: { protocolVersion: 1, agentCapabilities: {}, ...(supported ? { _meta: { steering: { supported: true } } } : {}) }, 'session/new': { sessionId: 'session' }, '_session/steering': outcome && { outcome } }[message.method]
      if (result) queueMicrotask(() => receive({ id: message.id, result }))
    },
  })
  const run = client.run()
  while (!sent.some(message => message.method === 'session/prompt')) await tick()
  const event = (type, data = {}, agentId) => receive({ method: 'github.com/copilot/sessionEvent', params: { sessionId: 'session', type, data, ...(agentId ? { agentId } : {}) } })
  const update = update => receive({ method: 'session/update', params: { sessionId: 'session', update } })
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const answer = stopReason => receive({ id: sent.find(message => message.method === 'session/prompt').id, result: { stopReason } })
  event('assistant.turn_start')
  return { client, run, sent, events, ready, event, update, say, answer }
}

test('a correction joins Copilot\'s reply where Copilot reads it, without another prompt', async () => {
  const c = await replying()
  assert.deepEqual(c.ready, [true])
  c.say('Once upon a time.')
  let read = false
  const correction = c.client.steer('Stop there').then(() => { read = true })
  await tick()
  assert.deepEqual(c.sent.at(-1), { jsonrpc: '2.0', id: c.sent.at(-1).id, method: '_session/steering', params: { sessionId: 'session', prompt: [{ type: 'text', text: 'Stop there' }], _meta: { steering: { idleBehavior: 'promptRequired' } } } })
  assert.equal(c.sent.filter(message => message.method === 'session/prompt').length, 1)
  // Taken, not yet read: Copilot finishes what it is saying first.
  c.say(' The end.')
  // The message that began the turn, and one between its subagents, are not the correction.
  c.event('user.message', { content: 'Stop there', delivery: 'idle' })
  c.event('user.message', { content: 'Stop there', delivery: 'steering' }, 'a1')
  await tick()
  assert.equal(read, false)
  c.event('user.message', { content: 'Stop there', delivery: 'queued' })
  c.say('Stopped.')
  await correction
  c.event('assistant.idle'); c.answer('end_turn')
  assert.equal((await c.run).stopReason, 'end_turn')
  assert.deepEqual(c.events, [['text', 'Once upon a time. The end.'], ['sent', 'Stop there'], ['text', 'Stopped.']])
  assert.deepEqual(c.ready, [true, false])
})

test('corrections Copilot reads together, or never reports reading, are each recorded once', async () => {
  const c = await replying()
  const both = Promise.all([c.client.steer('Use blue'), c.client.steer('And green')])
  await tick()
  c.event('user.message', { content: 'Use blue\n\nAnd green', delivery: 'steering' })
  await both
  const last = c.client.steer('And red')
  await tick()
  c.answer('end_turn')
  await last; await c.run
  assert.deepEqual(c.events, [['sent', 'Use blue'], ['sent', 'And green'], ['sent', 'And red']])
})

test('a correction Copilot does not take in stays a draft', async () => {
  const refused = await replying({ outcome: 'promptRequired' })
  await assert.rejects(refused.client.steer('Too late'), /not accepting input\. Your draft is kept/)
  refused.event('assistant.idle')
  const asked = refused.sent.length
  await assert.rejects(refused.client.steer('Later still'), /not accepting input/)
  assert.equal(refused.sent.length, asked)
  refused.answer('end_turn'); await refused.run
  assert.deepEqual(refused.events, [])

  // Stopped, or gone, before it was read.
  for (const end of [c => c.answer('cancelled'), c => c.client.close()]) {
    const c = await replying()
    const correction = assert.rejects(c.client.steer('Never read'), /draft is kept|exited/)
    c.run.catch(() => {})
    await tick(); end(c)
    await correction
    assert.deepEqual(c.events, [])
  }
})

test('a Copilot too old for corrections is not offered any', async () => {
  const c = await replying({ supported: false })
  assert.deepEqual(c.ready, [])
  await assert.rejects(c.client.steer('Hello'), /not accepting input/)
  assert.equal(c.sent.some(message => message.method === '_session/steering'), false)
  c.answer('end_turn'); await c.run
})

test('a command a correction moves to the background goes on as a task', async () => {
  const c = await replying()
  c.update({ sessionUpdate: 'tool_call', toolCallId: 'cmd', kind: 'execute', title: 'npm test', status: 'pending', rawInput: { command: 'npm test' } })
  const correction = c.client.steer('Skip the tests')
  await tick()
  c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed', rawOutput: { content: '<command with shellId: 1 moved to background for a new user message. It is still running.>', structuredContent: { shellId: '1' } } })
  c.event('user.message', { content: 'Skip the tests', delivery: 'steering' })
  await correction
  assert.deepEqual(c.client.turn.tasks.running().map(({ id, title }) => [id, title]), [['cmd', 'npm test']])
  c.answer('end_turn'); await c.run
})
