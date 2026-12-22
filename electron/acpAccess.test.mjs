import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AcpClient, ambioToolCall } from './acpClient.ts'
import { agentDriver } from './agentDrivers.ts'

const OPTIONS = [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
const ALLOW_ALL = values => ({ configOptions: [{ id: 'allow_all', options: values.map(value => ({ value, name: value })), currentValue: 'on' }] })
const MODES = (...ids) => ({ modes: { currentModeId: 'auto', availableModes: ids.map(id => ({ id, name: id })) } })

function agent(t, turn = {}, session = {}, handler) {
  const sent = [], asked = []
  const client = new AcpClient({
    cwd: os.tmpdir(), prompt: 'go', readOnly: false, mcpServers: [], onSession() {}, onEvent() {},
    ask: async question => { asked.push(question); return true }, ...turn,
    send: line => {
      const message = JSON.parse(line); sent.push(message)
      if (!message.method) return
      queueMicrotask(() => {
        if (handler?.(message, client)) return
        client.receive(JSON.stringify({ id: message.id, result: message.method === 'initialize' ? { agentCapabilities: { loadSession: true } }
          : message.method === 'session/new' ? { sessionId: 's', ...structuredClone(session) } : message.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }))
      })
    },
  })
  t.after(() => client.close())
  const request = async (method, params, id = 90) => {
    client.receive(JSON.stringify({ id, method, params: { sessionId: 's', ...params } }))
    await new Promise(resolve => setImmediate(resolve))
    return sent.find(item => item.id === id && !item.method)?.result
  }
  const permission = async (toolCall, id) => (await request('session/request_permission', { toolCall, options: OPTIONS }, id)).outcome.optionId
  const params = method => sent.find(item => item.method === method)?.params
  return { client, sent, asked, request, permission, params }
}
const levels = (host, level) => agentDriver(host).acpAccess[level]

test('Antigravity runs in its own mode for each level, and in plan mode for a /plan turn at any of them', async t => {
  for (const [level, mode] of [['confirm', 'default'], ['edits', 'accept-edits']]) {
    const run = agent(t, { access: levels('antigravity-cli', level) }, MODES('default', 'accept-edits', 'auto', 'plan'))
    await run.client.run()
    assert.equal(run.params('session/set_mode').modeId, mode)
  }
  const plan = agent(t, { access: levels('antigravity-cli', 'edits'), readOnly: true, planModeRequired: true }, MODES('default', 'accept-edits', 'plan'))
  await plan.client.run()
  assert.equal(plan.params('session/set_mode').modeId, 'plan')
})

test('a level or plan mode the agent does not have stops the turn before any prompt', async t => {
  for (const [turn, session, error] of [
    [{ access: levels('antigravity-cli', 'auto') }, MODES('default', 'plan'), /access level is not available/],
    [{ readOnly: true, planModeRequired: true }, MODES('default'), /no plan mode/],
    [{ access: levels('copilot-cli', 'auto') }, {}, /access level is not available/],
    [{ access: levels('copilot-cli', 'auto') }, ALLOW_ALL(['on', 'off']), /access level is not available/],
  ]) {
    const run = agent(t, turn, session)
    await assert.rejects(run.client.run(), error)
    assert.equal(run.params('session/prompt'), undefined)
  }
  // A mode that was refused would leave a continued session at its last, wider one.
  const refused = agent(t, { access: levels('antigravity-cli', 'confirm') }, MODES('default', 'auto'), (message, client) => {
    if (message.method !== 'session/set_mode') return false
    client.receive(JSON.stringify({ id: message.id, error: { code: 1, message: 'mode refused' } })); return true
  })
  await assert.rejects(refused.client.run(), /mode refused/)
  assert.equal(refused.params('session/prompt'), undefined)
})

test('Copilot\'s own approvals switch is set for each level, and an older Copilot without it still asks', async t => {
  for (const [level, value] of [['confirm', 'off'], ['edits', 'off'], ['auto', 'auto']]) {
    const run = agent(t, { access: levels('copilot-cli', level) }, ALLOW_ALL(['on', 'off', 'auto']))
    await run.client.run()
    assert.deepEqual([run.params('session/set_config_option').configId, run.params('session/set_config_option').value], ['allow_all', value])
  }
  const older = agent(t, { access: levels('copilot-cli', 'confirm') })
  await older.client.run()
  assert.equal(await older.permission({ kind: 'edit', title: 'Edit a.ts' }), 'yes')
  assert.equal(older.asked.length, 1)
})

test('Grok is told its permissions as the session opens, and its edits inside the project need no answer at Allow edits', async t => {
  const run = agent(t, { access: levels('grok', 'edits') })
  await run.client.run()
  assert.deepEqual(run.params('session/new')._meta, levels('grok', 'edits').meta)
  assert.equal(await run.permission({ kind: 'edit', title: 'Edit', locations: [{ path: path.join(os.tmpdir(), 'a.ts') }] }, 91), 'yes')
  assert.equal(run.asked.length, 0)
  for (const [at, call] of [
    { kind: 'edit', locations: [{ path: path.join(os.homedir(), '..', 'elsewhere.ts') }] },
    { kind: 'edit', locations: [{ path: path.join(os.tmpdir(), '.git', 'config') }] },
    { kind: 'edit' }, { kind: 'execute', rawInput: { command: 'npm install' } },
  ].entries()) {
    await run.permission(call, 92 + at)
    assert.equal(run.asked.length, at + 1, JSON.stringify(call))
  }
})

test('below full access requests go to the person, but Ambio\'s own tools never do; full access asks nobody', async t => {
  const ours = [{ name: 'call_mcp_tool', rawInput: { ServerName: 'ambio', ToolName: 'get_architecture' } }, { name: 'call_mcp_tool', rawInput: { ServerName: 'ambio_1a2b3c4d', ToolName: 'edit_systems' } }, { rawInput: { tool_name: 'ambio__get_architecture' } }]
  for (const call of ours) assert.equal(ambioToolCall(call), true)
  for (const call of [{ name: 'call_mcp_tool', rawInput: { ServerName: 'ambio-tools' } }, { name: 'call_mcp_tool', rawInput: { ServerName: 'ambio_evil' } }, { title: 'ambio', rawInput: { command: 'ambio' } }, undefined]) assert.equal(ambioToolCall(call), false)
  const asking = agent(t, { access: {}, ask: async question => { asking.asked.push(question); return false } })
  await asking.client.run()
  assert.equal(await asking.permission(ours[1], 90), 'yes')
  assert.equal(asking.asked.length, 0)
  assert.equal(await asking.permission({ kind: 'execute', title: 'é'.repeat(900), rawInput: { command: 'x'.repeat(20000) } }, 91), 'no')
  // What the desk refuses as too long would read as a refusal.
  assert.ok(Buffer.byteLength(asking.asked[0].title) <= 400 && Buffer.byteLength(asking.asked[0].detail) <= 8000)
  const full = agent(t)
  await full.client.run()
  assert.equal(await full.permission({ kind: 'execute', title: 'Run' }), 'yes')
  assert.equal(full.asked.length, 0)
})

test('an agent\'s question reaches the person at any level, and its answer goes back in the agent\'s own form', async t => {
  const form = { message: 'Which colour?', requestedSchema: { properties: { colour: { type: 'string', enum: ['Red', 'Blue'] } } } }
  const questions = [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }]
  const run = agent(t, { ask: async question => { run.asked.push(question); return { answers: { 'Which colour?': 'Blue' } } } })
  await run.client.run()
  assert.deepEqual(run.params('initialize').clientCapabilities.elicitation, { form: {} })
  assert.deepEqual(await run.request('elicitation/create', form, 90), { action: 'accept', content: { colour: 'Blue' } })
  assert.deepEqual(run.asked[0], { title: 'Which colour?', detail: '', kind: 'question', questions })
  assert.deepEqual(await run.request('_x.ai/ask_user_question', { questions }, 91), { outcome: 'accepted', answers: { 'Which colour?': ['Blue'] } })
  const unanswered = agent(t, { ask: async () => false })
  await unanswered.client.run()
  assert.deepEqual(await unanswered.request('elicitation/create', form, 90), { action: 'decline' })
  assert.deepEqual(await unanswered.request('x.ai/ask_user_question', { questions }, 91), { outcome: 'cancelled' })
})

test('an agent is told it may ask only when someone is there to answer', async t => {
  for (const turn of [{ mapping: true }, { ask: undefined }]) {
    const run = agent(t, turn)
    await run.client.run()
    assert.equal(run.params('initialize').clientCapabilities.elicitation, undefined)
  }
})
