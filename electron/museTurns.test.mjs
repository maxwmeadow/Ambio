import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MuseClient, MuseError } from './museClient.ts'
import { listAgentCommands } from './agentCommands.ts'
import { agentDriver } from './agentDrivers.ts'
import { listModels } from './agentModels.ts'
import { clientUsage } from './agentUsage.ts'

// Messages as Meta's published schema and recorded sessions write them (muse-code-sdk 1.4.2); no signed-in Muse has run here.
const tick = () => new Promise(resolve => setImmediate(resolve))
const until = async found => { for (let i = 0; i < 200; i++) { const value = found(); if (value) return value; await tick() } assert.fail('Muse was not told in time') }
const MODELS = [{ modelId: 'large', isDefault: true, isActive: false }, { modelId: 'small', isDefault: false, isActive: true }]
const CHOICES = [
  { choiceId: 'allow_session', decision: 'approvedForSession', label: 'Allow for session', scope: 'session' }, { choiceId: 'allow_once', decision: 'approved', label: 'Allow once', scope: 'once' },
  { choiceId: 'reject', decision: 'denied', label: 'Reject', scope: 'once' }, { choiceId: 'stop', decision: 'abort', label: 'Stop', scope: 'once' },
]

/** A client talking to a stand-in that grants only what is asked for. `answers` replaces a method's reply. */
async function replying(t, { turn = {}, answers = {}, started = true } = {}) {
  const sent = [], events = [], ready = [], asked = [], usage = []
  const receive = message => client.receive(JSON.stringify({ jsonrpc: '2.0', ...message }))
  const base = {
    cwd: process.cwd(), prompt: 'Tell a story', readOnly: false, mcpServers: [], steering: true,
    onSession() {}, onEvent: event => events.push(event), onSteering: value => ready.push(value), onUsage: value => usage.push(value),
    ask: (question, signal) => new Promise(resolve => { asked.push({ question, signal, answer: resolve }) }),
    send: line => {
      const message = JSON.parse(line)
      sent.push(message)
      if (message.id === undefined || !message.method) return
      const { method, params } = message
      const usual = { initialize: { schema: { version: 1 }, serverInfo: { version: '1.5.0' } }, 'turn/start': { turnId: params?.commandId, disposition: 'started' }, 'model/list': { models: MODELS }, 'skill/list': { skills: [] } }[method]
        ?? (/^session\/(start|resume)$/.test(method) ? { session: { sessionId: 's', workspaceRoot: process.cwd() }, pendingRequests: [] } : { status: 'accepted' })
      const answer = answers[method]?.(params) ?? { result: usual }
      queueMicrotask(() => receive({ id: message.id, ...answer }))
    },
  }
  const client = new MuseClient({ ...base, ...turn })
  t.after(() => client.close())
  const run = client.run()
  run.catch(() => {})
  const calls = method => sent.filter(message => message.method === method)
  if (started) await until(() => ready.length)
  const notify = (method, params) => receive({ method, params: { sessionId: 's', ...params } })
  const turnId = () => calls('turn/start').at(-1)?.params.commandId
  const item = (state, value) => notify(`item/${state}`, { item: { turnId: turnId(), status: state === 'completed' ? 'completed' : 'inProgress', ...value } })
  const end = (more = {}, id = turnId()) => notify('turn/completed', { turnId: id, terminal: 'completed', ...more })
  const words = () => events.filter(event => !event.live).map(event => [event.kind, event.text])
  return { base, client, run, sent, calls, events, words, ready, asked, usage, receive, notify, item, end, turnId }
}
/** Muse says it as an event, then as a request that wants only a receipt. */
const approval = (m, params) => {
  const full = { approvalId: 'a', turnId: m.turnId(), itemId: 'i', toolName: 'bash', rawArgs: '{}', availableChoices: CHOICES, currentRequirementId: { approvalId: 'a', sourceIndex: 0 }, ...params }
  m.notify('approval/requested', full)
  m.receive({ id: 9, method: 'approval/request', params: { sessionId: 's', ...full } })
}

test('Ambio asks Muse for the ability to add its tools to a session, and says whether it can show questions', async t => {
  assert.deepEqual((await replying(t)).calls('initialize')[0].params.capabilities, { requestedCapabilities: ['sessionMcp'], userInputDialogs: true })
  for (const turn of [{ ask: undefined }, { mapping: true }]) assert.equal((await replying(t, { turn })).calls('initialize')[0].params.capabilities.userInputDialogs, false)
})

test('an approval is asked once, and answered with one of the choices Muse offered', async t => {
  for (const [allowed, choiceId] of [[true, 'allow_once'], [false, 'reject']]) {
    const m = await replying(t)
    approval(m, { subject: { kind: 'shell', command: 'rm -r dist', stages: [] } })
    assert.deepEqual(m.sent.find(message => message.id === 9), { jsonrpc: '2.0', id: 9, result: {} })
    assert.deepEqual(m.asked.map(entry => entry.question), [{ title: 'rm -r dist', detail: '', kind: 'execute' }])
    m.asked[0].answer(allowed)
    const { params } = await until(() => m.calls('approval/decide')[0])
    assert.deepEqual({ ...params, commandId: '' }, { commandId: '', sessionId: 's', approvalId: 'a', requirementId: { approvalId: 'a', sourceIndex: 0 }, choiceId })
    m.notify('approval/resolved', { approvalId: 'a', decision: 'approved' })
    m.end()
    assert.equal((await m.run).stopReason, 'end_turn')
  }
})

test('each part of a command is asked about in turn, and a card closes when Muse settles it', async t => {
  const m = await replying(t)
  const part = index => ({ approvalId: 'a', sourceIndex: index })
  const subject = { kind: 'shell', command: 'npm test && git push', stages: [{ requirementId: part(0), argv: ['npm', 'test'] }, { requirementId: part(1), argv: ['git', 'push'] }] }
  approval(m, { subject })
  assert.deepEqual([m.asked[0].question.title, m.asked[0].question.detail], ['npm test', 'npm test && git push'])
  m.asked[0].answer(true)
  await until(() => m.calls('approval/decide').length === 1)
  m.notify('approval/updated', { approvalId: 'a', availableChoices: CHOICES, currentRequirementId: part(1), subject })
  assert.equal(m.asked[1].question.title, 'git push')
  m.notify('approval/resolved', { approvalId: 'a', decision: 'denied', resolvedBy: 'policy' })
  assert.equal(m.asked[1].signal.aborted, true)
  m.asked[1].answer(true)
  await tick(); await tick()
  assert.equal(m.calls('approval/decide').length, 1, 'a settled step is not decided again')
})

test("Ambio's own tools never ask, and a plan turn refuses an edit itself", async t => {
  const own = await replying(t)
  approval(own, { toolName: 'mcp__ambio__edit_sheet', subject: { kind: 'tool' } })
  assert.equal((await until(() => own.calls('approval/decide')[0])).params.choiceId, 'allow_once')
  const other = await replying(t)
  approval(other, { toolName: 'mcp__ambio-tools__deploy', subject: { kind: 'tool' } })
  assert.equal(other.asked.length, 1, 'a server the person added still asks')
  const plan = await replying(t, { turn: { readOnly: true } })
  approval(plan, { toolName: 'write_file', subject: { kind: 'fileAccess', access: 'write', path: 'a.ts' } })
  assert.equal((await until(() => plan.calls('approval/decide')[0])).params.choiceId, 'reject')
  assert.equal(own.asked.length + plan.asked.length, 0)
})

const opened = (mode, more = {}) => () => ({ result: { session: { sessionId: 's', workspaceRoot: process.cwd(), approvalMode: { mode }, ...more }, pendingRequests: [] } })

test("each access level is Muse's own profile and approval mode, on a new conversation and a reopened one", async t => {
  const levels = { confirm: [':ask-me', 'onRequest'], edits: [':ask-me', 'promptUnmatched'], auto: [':auto-review', 'onRequest'], full: [':unrestricted', 'allowAll'] }
  for (const [level, [profile, mode]] of Object.entries(levels)) {
    const museAccess = agentDriver('muse').museAccess[level]
    const usual = profile === ':unrestricted' ? 'allowAll' : 'onRequest'
    const fresh = await replying(t, { turn: { museAccess }, answers: { 'session/start': opened(usual) } })
    const { permissionProfile, approvalMode } = fresh.calls('session/start')[0].params
    assert.deepEqual([permissionProfile, approvalMode], [profile, undefined], level)
    assert.deepEqual(fresh.calls('session/setApprovalMode').map(call => call.params.mode), mode === usual ? [] : [mode], level)
    // It was left at another level.
    const again = await replying(t, { turn: { museAccess, resume: 's' }, answers: { 'session/resume': opened('allowAll') } })
    assert.equal(again.calls('session/resume')[0].params.permissionProfile, profile)
    assert.deepEqual(again.calls('session/setApprovalMode').map(call => call.params.mode), [mode], level)
  }
  // With no level chosen, Muse keeps the profile it has.
  const unset = (await replying(t)).calls('session/start')[0].params
  assert.deepEqual([unset.permissionProfile, unset.approvalMode], [undefined, 'allowAll'])
})

test('a level Muse did not apply stops the turn before any message', async t => {
  const museAccess = agentDriver('muse').museAccess.edits
  for (const [answers, reason] of [
    [{ initialize: () => ({ result: { schema: { version: 1 }, serverInfo: { version: '1.4.11' } } }) }, /Update Muse/],
    [{ 'session/start': opened('onRequest', { permissionState: { profileId: ':unrestricted' } }) }, /did not apply/],
    [{ 'session/start': opened('onRequest'), 'session/setApprovalMode': () => ({ result: { status: 'accepted', effectiveMode: { mode: 'allowAll' } } }) }, /did not apply/],
    [{ 'session/start': () => ({ error: { code: -32030, message: 'That profile is not allowed here' } }) }, /not allowed here/],
  ]) {
    const m = await replying(t, { started: false, turn: { museAccess }, answers })
    await assert.rejects(m.run, reason)
    assert.equal(m.calls('turn/start').length, 0)
  }
})

const QUESTIONS = [
  { id: 'db', header: 'Database', question: 'Which database?', selection: { mode: 'single' }, options: [{ label: 'Postgres', description: 'Like the rest' }, { label: 'SQLite' }] },
  { id: 'extras', header: 'Extras', question: 'What else?', selection: { mode: 'multiple' }, options: [{ label: 'Tests' }, { label: 'Docs' }] },
  { id: 'name', header: '', question: 'Its name?', selection: { mode: 'single' }, options: [] },
]
const question = (m, more = {}) => {
  const params = { userInputId: 'q', turnId: m.turnId(), questions: QUESTIONS, ...more }
  m.notify('userInput/requested', params)
  m.receive({ id: 18, method: 'userInput/request', params: { sessionId: 's', ...params } })
}

test("Muse's questions become one card, wait for the person, and go back in its own shape", async t => {
  const m = await replying(t)
  question(m, { autoResolutionMs: 120000 })
  assert.equal(m.asked.length, 1)
  assert.deepEqual(m.asked[0].question.questions, [
    { question: 'Which database?', header: 'Database', options: [{ label: 'Postgres', description: 'Like the rest' }, { label: 'SQLite' }] },
    { question: 'What else?', header: 'Extras', multiSelect: true, options: [{ label: 'Tests' }, { label: 'Docs' }] },
    { question: 'Its name?' },
  ])
  assert.deepEqual(m.calls('userInput/engaged').map(message => [message.id, message.params]), [[undefined, { sessionId: 's', userInputId: 'q' }]], 'which stops its countdown')
  m.asked[0].answer({ answers: { 'Which database?': 'Postgres', 'What else?': 'Tests, Docs, and a demo', 'Its name?': 'orders' } })
  assert.deepEqual((await until(() => m.calls('userInput/answer')[0])).params.answers, [
    { questionId: 'db', selectedLabel: 'Postgres' }, { questionId: 'extras', selectedLabels: ['Tests', 'Docs'], note: 'and a demo' }, { questionId: 'name', freeText: 'orders' },
  ])
})

test('an unanswered or refused answer declines the question, so Muse goes on', async t => {
  const skipped = await replying(t)
  question(skipped)
  skipped.asked[0].answer(false)
  await until(() => skipped.calls('userInput/cancel')[0])
  const invalid = await replying(t, { answers: { 'userInput/answer': () => ({ error: { code: -32057, message: 'Pick at least two' } }) } })
  question(invalid)
  invalid.asked[0].answer({ answers: { 'What else?': 'Tests' } })
  await until(() => invalid.calls('userInput/cancel')[0])
})

test('a reply that ends or is stopped closes its cards', async t => {
  const ended = await replying(t); question(ended); ended.end(); await ended.run
  const stopped = await replying(t); question(stopped); stopped.client.cancel()
  for (const m of [ended, stopped]) assert.equal(m.asked[0].signal.aborted, true)
  assert.ok(stopped.calls('turn/interrupt').length)
})

test('a conversation cut off while Muse waited for an answer goes on with the new message', async t => {
  const m = await replying(t, { turn: { resume: 's' }, answers: { 'session/resume': () => ({ result: { session: { sessionId: 's', workspaceRoot: process.cwd(), activeTurnId: 'old' }, pendingRequests: [{ kind: 'userInput', userInputId: 'q' }] } }) } })
  assert.equal(m.calls('turn/interrupt')[0].params.turnId, 'old')
  question(m, { turnId: 'old' })
  assert.equal(m.asked.length, 0)
  m.end()
  assert.equal((await m.run).stopReason, 'end_turn')
})

test('a correction joins the reply where Muse reads it', async t => {
  const m = await replying(t, { answers: { 'turn/steer': params => ({ result: { status: 'accepted', turnId: params.expectedTurnId } }) } })
  let read = false
  const correction = m.client.steer('Stop there').then(() => { read = true })
  const { params } = m.calls('turn/steer')[0]
  assert.deepEqual([params.expectedTurnId, params.input], [m.turnId(), [{ type: 'text', text: 'Stop there' }]])
  await tick(); await tick()
  assert.equal(read, false, 'accepting it is not reading it')
  m.item('completed', { itemId: 'u', kind: 'userMessage', commandId: params.commandId, steered: true, text: 'Stop there' })
  await correction
  m.item('completed', { itemId: 'm', kind: 'agentMessage', text: 'Stopped.' })
  m.end()
  await m.run
  assert.deepEqual(m.words(), [['sent', 'Stop there'], ['text', 'Stopped.']])
  assert.deepEqual(m.ready, [true, false])
  await assert.rejects(m.client.steer('late'), /draft is kept/)
})

test('a correction too late for its turn keeps the reply open for the one it begins', async t => {
  for (const announced of [true, false]) {
    const m = await replying(t, { answers: { 'turn/steer': () => ({ result: { status: 'accepted', turnId: 'next' } }) } })
    const correction = m.client.steer('Another')
    const id = m.calls('turn/steer')[0].params.commandId
    m.end()
    if (announced) m.notify('turn/started', { turnId: 'next', commandId: id })
    await tick(); await tick()
    m.notify('item/completed', { item: { itemId: 'u', kind: 'userMessage', turnId: 'next', commandId: id } })
    await correction
    m.notify('item/completed', { item: { itemId: 'm', kind: 'agentMessage', turnId: 'next', text: 'More.' } })
    m.end({}, 'next')
    assert.equal((await m.run).stopReason, 'end_turn')
    assert.deepEqual(m.words(), [['sent', 'Another'], ['text', 'More.']])
  }
})

test('a refused correction, or one the reply never read, keeps the draft', async t => {
  const refused = await replying(t, { answers: { 'turn/steer': () => ({ error: { code: -32030, message: 'No such turn' } }) } })
  await assert.rejects(refused.client.steer('x'), /No such turn/)
  refused.end(); await refused.run
  const stopped = await replying(t, { answers: { 'turn/steer': params => ({ result: { turnId: params.expectedTurnId } }) } })
  const correction = assert.rejects(stopped.client.steer('x'), /draft is kept/)
  stopped.end({ terminal: 'cancelled' })
  await correction
  assert.equal((await stopped.run).stopReason, 'cancelled')
})

test('words and thoughts show as Muse writes them, and long replies are kept whole', async t => {
  const m = await replying(t)
  const long = 'word '.repeat(2000).trim()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  m.item('started', { itemId: 'r', kind: 'reasoning' })
  m.notify('item/delta', { itemId: 'r', field: 'summary.0', delta: 'Look at the tests' })
  m.item('started', { itemId: 'm', kind: 'agentMessage', text: '' })
  m.notify('item/delta', { itemId: 'm', delta: 'word ' })
  t.mock.timers.tick(250)
  assert.deepEqual(m.events.map(({ id, kind, text, live }) => [id, kind, text, live]), [['muse:r', 'thinking', 'Look at the tests', true], ['muse:m', 'text', 'word', true]])
  m.item('completed', { itemId: 'r', kind: 'reasoning', summary: ['Look at the tests', 'Then fix them'] })
  m.item('completed', { itemId: 'm', kind: 'agentMessage', text: long })
  assert.deepEqual(m.words(), [['thinking', 'Look at the tests\n\nThen fix them'], ['text', long]])
  m.item('started', { itemId: 'cut', kind: 'agentMessage', text: 'Half a' })
  m.client.flush()
  assert.deepEqual(m.words().at(-1), ['text', 'Half a'])
})

test("a step shows what it was asked, what came back and why it failed", async t => {
  const m = await replying(t)
  m.item('started', { itemId: 't', kind: 'toolCall', tool: 'bash', args: '{"command":"npm test"}' })
  m.item('completed', { itemId: 't', kind: 'toolCall', tool: 'bash', args: '{"command":"npm test"}', status: 'failed', visibleOutput: '1 failing\n', failureReason: 'exit code 1' })
  const step = m.events.filter(event => event.kind === 'tool').at(-1)
  assert.deepEqual([step.input, step.output, step.status], ['{\n  "command": "npm test"\n}', '1 failing', 'failed'])
  assert.equal(m.events.at(-1).text, 'exit code 1')
})

test('images go with the message, and the thinking level with the turn', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-muse-images-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const image = (name, bytes) => { const target = path.join(folder, name); fs.writeFileSync(target, Buffer.alloc(bytes, 1)); return { kind: 'image', path: target, label: name } }
  const m = await replying(t, { turn: { thinking: 'xhigh', attachments: [image('a.png', 6), image('b.png', 4 << 20), image('c.png', 4 << 20), { kind: 'file', path: 'notes.md', label: 'notes.md' }] } })
  const { input, reasoningEffort } = m.calls('turn/start')[0].params
  assert.equal(reasoningEffort, 'xhigh')
  // The third image would make a line longer than Muse reads; the prompt lists its path.
  assert.deepEqual(input.map(part => [part.type, part.mediaType]), [['text', undefined], ['image', 'image/png'], ['image', 'image/png']])
  assert.equal(input[1].base64Data, Buffer.alloc(6, 1).toString('base64'))
  assert.match(input[0].text, /^Tell a story\n\nThe 2 images/)
})

test('a reopened conversation returns to the default model unless one is chosen', async t => {
  const usual = await replying(t, { turn: { resume: 's' } })
  assert.deepEqual(usual.calls('session/setModel').map(call => call.params.model), [{ modelId: 'large' }])
  const chosen = await replying(t, { turn: { resume: 's', model: 'small' } })
  assert.deepEqual(chosen.calls('session/setModel').map(call => call.params.model), [{ modelId: 'small' }])
})

test('a skill runs as Muse runs it, and the message under it follows', async t => {
  const answers = { 'skill/list': () => ({ result: { skills: [{ selector: 'fix-bug', displayName: 'Fix bug', description: 'Fixes a bug', argumentHint: '<issue>' }, { selector: 'compact', description: '' }, { selector: 'bad name' }] } }) }
  const lists = []
  const m = await replying(t, { answers, turn: { command: { name: 'fix-bug', args: '#12', standalone: false }, onCommands: list => lists.push(list) } })
  assert.deepEqual(lists, [[{ name: 'fix-bug', description: 'Fixes a bug', inputHint: '<issue>' }]])
  assert.deepEqual(m.calls('turn/start')[0].params.input, [{ type: 'skill', selector: 'fix-bug', arguments: '#12' }])
  m.end({ usage: { inputTokens: 100, outputTokens: 10, cachedTokens: 80, reasoningTokens: 4 } })
  await until(() => m.calls('turn/start').length === 2)
  assert.equal(m.calls('turn/start')[1].params.input[0].text, 'Tell a story')
  await until(() => m.ready.length === 3)
  m.end({ usage: { inputTokens: 200, outputTokens: 20, cachedTokens: 150, reasoningTokens: 6 } })
  await m.run
  assert.deepEqual(m.usage.at(-1), { inputTokens: 300, cachedInputTokens: 230, outputTokens: 30, reasoningOutputTokens: 10, totalTokens: 330 })
  const missing = await replying(t, { started: false, turn: { command: { name: 'gone', args: '', standalone: true } } })
  await assert.rejects(missing.run, /did not offer \/gone/)
})

test('a signed-out Muse and a used-up plan are said as what they are', async t => {
  const auth = await replying(t)
  auth.end({ terminal: 'failed', error: { kind: 'authRequired', message: 'HTTP 401', retryable: false } })
  await assert.rejects(auth.run, error => error instanceof MuseError && error.failure.class === 'auth' && /muse login/.test(error.message))
  const early = await replying(t, { started: false, answers: { 'session/start': () => ({ error: { code: -32000, message: 'no', data: { kind: 'authRequired' } } }) } })
  await assert.rejects(early.run, /signed out/)
  const limit = await replying(t)
  const resetsAtMs = Date.parse('2026-12-23T01:00:00Z')
  limit.end({ terminal: 'failed', error: { kind: 'modelError', message: 'You are out of prompts', retryable: false, quota: { limitKind: 'tierLimit', resetsAtMs } } })
  await assert.rejects(limit.run, error => { assert.deepEqual(error.failure, { class: 'usage_limit', message: 'You are out of prompts', retryable: true, resetAt: '2026-12-23T01:00:00.000Z' }); return true })
})

/** An installed Muse: it answers its protocol, and `muse usage` in words. */
function installed(t, { seen = true, version = '1.5.0' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-muse-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const script = path.join(root, 'muse.cjs'), log = path.join(root, 'log')
  fs.writeFileSync(script, `
const fs=require('node:fs'), args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)}, args.join(' ')+'\\n')
if (args[0]==='usage') { console.log('\\x1b[1m5-hour\\x1b[0m 40% used'); process.exit(0) }
const lines=require('node:readline').createInterface({input:process.stdin})
lines.on('line',line=>{ const {id,method,params}=JSON.parse(line); if(id===undefined)return
  const result={ initialize:{schema:{version:1},serverInfo:{version:'${version}'}}, 'session/start':{session:{sessionId:'s',workspaceRoot:params&&params.workspaceRoot}},
    'usage/read':${seen ? "{usage:{observedAtMs:1,tier:'Pro',window:{usedPercent:41.2,resetsAtMs:1798000000000,windowDurationMins:300},weekly:{usedPercent:7,resetsAtMs:1798400000000}}}" : '{}'},
    'model/list':{models:[{modelId:'spark',displayLabel:'Spark',defaultReasoningEffort:'high',reasoningEffortVariants:[{tier:'low'},{tier:'high'}]},{modelId:'old',displayLabel:'',variants:['none','high'],reasoningEffortVariants:[]},{modelId:'plain'}]},
    'skill/list':{skills:[{selector:'acme:ship',description:'Ships it'}]} }[method]
  console.log(JSON.stringify({id,result})) })
lines.on('close',()=>process.exit(0))`)
  return { root, launcher: { command: process.execPath, args: [script] }, ran: () => fs.readFileSync(log, 'utf8').trim().split('\n') }
}

test("Muse's models list their thinking levels", async t => {
  const { root, launcher } = installed(t)
  assert.deepEqual(await listModels('muse', launcher, root), [
    { id: 'spark', label: 'Spark', thinkingLevels: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultThinking: 'high' },
    { id: 'old', label: 'old', thinkingLevels: [{ id: 'none', label: 'None' }, { id: 'high', label: 'High' }] }, { id: 'plain', label: 'plain' },
  ])
})

test("Muse's limits come from its protocol, then its own command, and never from an older Muse's model", async t => {
  const seen = installed(t)
  const usage = await clientUsage('muse', 'Muse', seen.launcher)
  assert.deepEqual([usage.state, usage.plan, usage.windows], ['read', 'Pro', [
    { label: '5-hour', usedPercent: 41.2, resetsAt: new Date(1798000000000).toISOString() }, { label: 'Weekly', usedPercent: 7, resetsAt: new Date(1798400000000).toISOString() }]])
  assert.deepEqual(seen.ran(), ['serve'])
  const fresh = await clientUsage('muse', 'Muse', installed(t, { seen: false }).launcher)
  assert.deepEqual([fresh.state, fresh.text], ['text', '5-hour 40% used'])
  const old = installed(t, { seen: false, version: '1.4.12' })
  assert.equal((await clientUsage('muse', 'Muse', old.launcher)).state, 'none')
  assert.deepEqual(old.ran(), ['serve'])
})

test("Muse's skills are listed from a session it does not keep", async t => {
  const { root, launcher, ran } = installed(t)
  assert.deepEqual(await listAgentCommands('muse', launcher, root, root), [{ name: 'acme:ship', description: 'Ships it' }])
  assert.deepEqual(ran(), ['serve --no-session-log'])
})
