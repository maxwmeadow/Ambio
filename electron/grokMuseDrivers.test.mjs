import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { grokSignInRequired } from './grokHeadless.ts'
import { AcpClient } from './acpClient.ts'
import { DeliveryRunner, deliveryPlan, deliveryTargets, findDeliveryCli } from './agentDelivery.ts'
import { agentDriver } from './agentDrivers.ts'
import { listModels } from './agentModels.ts'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-vendor-drivers-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  return root
}
function testSpawn(command, args, options) {
  const env = { ...options.env }; delete env.NODE_TEST_CONTEXT
  return spawn(command, args, { ...options, env })
}
async function settled(runner, key) {
  for (let tries = 0; tries < 600; tries++) {
    const run = runner.list('ws').find(run => run.key === key)
    if (['completed', 'failed', 'stopped'].includes(run?.state)) return run
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('protocol run did not settle')
}

for (const platform of ['linux', 'darwin', 'win32']) {
  test(`${platform}: native Grok home and Muse PATH become runnable without global MCP setup`, t => {
    const root = fixture(t)
    const grokBin = path.join(root, 'custom-grok-home', 'bin')
    const museBin = path.join(root, 'tools')
    for (const [dir, name] of [[grokBin, 'grok'], [museBin, 'muse']]) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, name + (platform === 'win32' ? '.exe' : '')), '', { mode: 0o755 })
    }
    const env = { PATH: museBin, GROK_HOME: path.dirname(grokBin) }
    assert.equal(findDeliveryCli('grok', env, platform, root).command, path.join(grokBin, platform === 'win32' ? 'grok.exe' : 'grok'))
    // Targets also list every supported CLI that is not installed here.
    const targets = deliveryTargets(['grok', 'muse'].map(id => ({ id, label: id })), env, platform, root)
    for (const id of ['grok', 'muse']) {
      const target = targets.find(candidate => candidate.id === id)
      assert.ok(target?.available && target.route === 'run', id)
    }
  })
}

for (const methodId of ['cached_token', 'xai.api_key', 'grok.com']) {
  test(`Grok advertising ${methodId} opens the session itself, and is only ever told to use an API key`, async () => {
    const requests = []
    let client, keyed = methodId !== 'xai.api_key'
    const server = { name: 'ambio', command: 'archd', args: ['mcp-run', '--ambio-host=grok'], env: [{ name: 'AMBIO_WORKSPACE_ID', value: 'ws' }] }
    client = new AcpClient({
      cwd: os.tmpdir(), prompt: 'Claim turn', readOnly: false, authentication: 'grok', mcpServers: [server], onSession() {}, onEvent() {},
      send: line => {
        const request = JSON.parse(line); requests.push(request)
        if (request.method === 'authenticate') keyed = true
        const reply = request.method === 'session/new' && !keyed ? { error: { code: -32000, message: 'Authentication required' } }
          : { result: request.method === 'initialize' ? { authMethods: [{ id: methodId }], agentCapabilities: {} }
            : request.method === 'session/new' ? { sessionId: 'native-session' } : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }
        queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply })))
      },
    })
    // The API method is offered by some builds; no credential value is inspected or logged.
    const previous = process.env.XAI_API_KEY
    if (methodId === 'xai.api_key') process.env.XAI_API_KEY = 'fixture-only'
    try {
      assert.equal((await client.run()).stopReason, 'end_turn')
      assert.deepEqual(requests.map(request => request.method), methodId === 'xai.api_key'
        ? ['initialize', 'session/new', 'authenticate', 'session/new', 'session/prompt'] : ['initialize', 'session/new', 'session/prompt'])
      assert.deepEqual(requests.find(request => request.method === 'authenticate')?.params, methodId === 'xai.api_key' ? { methodId, _meta: { headless: true } } : undefined)
      assert.deepEqual(requests.at(-2).params.mcpServers, [server])
    } finally { client.close(); if (previous === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = previous }
  })
}

test('A signed-out Grok turn says so, never submits a prompt and opens no sign-in page', async () => {
  let client
  const methods = []
  client = new AcpClient({ cwd: os.tmpdir(), prompt: 'p', readOnly: false, authentication: 'grok', mcpServers: [], onSession() {}, onEvent() {}, send: line => {
    const request = JSON.parse(line); methods.push(request.method)
    queueMicrotask(() => client.receive(JSON.stringify({ id: request.id, ...(request.method === 'initialize' ? { result: { authMethods: [{ id: 'grok.com' }] } } : { error: { code: -32000, message: 'Authentication required' } }) })))
  } })
  await assert.rejects(client.run(), error => grokSignInRequired(error))
  assert.deepEqual(methods, ['initialize', 'session/new'])
  client.close()
})

// A strict protocol peer based on Meta's published MSP v1 schema. This is
// contract coverage, not a signed-in native Muse trial (see *.live.mjs).
const MUSE_PEER = `
const assert = require('node:assert/strict')
const fs = require('node:fs')
const lines = require('node:readline').createInterface({ input: process.stdin })
const send = msg => console.log(JSON.stringify({ jsonrpc:'2.0', ...msg }))
let sessionId, turnId, initialized = false, granted = false
lines.on('line', line => {
  const {id, method, params} = JSON.parse(line)
  fs.appendFileSync('requests.jsonl', line+'\\n')
  if (method === 'initialize') granted = params.capabilities?.requestedCapabilities?.includes('sessionMcp')
  if (method === 'initialize') return send({id,result:{schema:{version:1}}})
  if (method === 'initialized') { initialized = true; return }
  assert.ok(initialized)
  if (method === 'model/list') return send({id,result:{models:[{modelId:'muse-model',displayLabel:'Muse Model'}]}})
  assert.match(params.commandId, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  if (method === 'session/resume' && params.sessionId === 'gone') return send({id,error:{code:-32011,message:'Session not found'}})
  if (method === 'session/start' || method === 'session/resume') {
    const server = params.config.mcpServers.ambio
    assert.equal(server.transport,'stdio'); assert.equal(server.env.AMBIO_RUN_MESSAGE_ID,undefined); assert.equal(server.env.AMBIO_WORKSPACE_ID,'ws')
    assert.ok(server.args.includes('--ambio-host=muse')); assert.ok(granted, 'Muse takes these only from a client that asked')
    sessionId = method === 'session/resume' ? params.sessionId : '0198f0aa-1111-7000-8000-0000000000aa'
    if (method === 'session/start') assert.equal(params.approvalMode,process.env.POLICY_PROBE ? 'denyUnmatched' : 'allowAll')
    return send({id,result:{session:{sessionId,workspaceRoot:process.env.WRONG_ROOT ? '/different-project' : process.cwd()},pendingRequests:[],viewCursor:'v1:head'}})
  }
  if (method === 'session/setModel') { assert.deepEqual(params.model,{modelId:'muse-model'}); return send({id,result:{status:'accepted'}}) }
  if (method === 'session/setApprovalMode') { assert.equal(params.mode,process.env.POLICY_PROBE ? 'denyUnmatched' : 'allowAll'); return send({id,result:{status:'accepted'}}) }
  if (method === 'session/compact') {
    assert.equal(params.sessionId, sessionId)
    send({id,result:{status:'accepted',commandId:params.commandId}})
    return setTimeout(() => send({method:'item/completed',params:{sessionId,item:{itemId:'compact',kind:'compaction',status:'completed',outcome:'compacted'}}}), 50)
  }
  if (method === 'turn/interrupt') return send({id,result:{status:'accepted'}})
  assert.equal(method,'turn/start')
  assert.equal(params.input[0].type,'text')
  turnId = process.env.ACK_LATE ? '0198f0aa-1111-7000-8000-0000000000bb' : params.commandId
  if (process.env.EARLY_EXIT) return process.exit(0)
  const ack=()=>send({id,result:{status:'accepted',turnId,disposition:'started'}})
  if(!process.env.ACK_LATE) ack()
  if (process.env.WAIT_FOR_STOP) return
  if (process.env.INTERACTIVE) return send({method:'approval/requested',params:{sessionId,turnId}})
  send({method:'item/completed',params:{sessionId:'another-session',item:{itemId:'foreign',kind:'agentMessage',text:'Ignore this'}}})
  send({method:'item/started',params:{sessionId,item:{itemId:'t',turnId,kind:'toolCall',toolName:'ambio.get_inbox'}}})
  send({method:'item/completed',params:{sessionId,item:{itemId:'t',turnId,kind:'toolCall',toolName:'ambio.get_inbox'}}})
  send({method:'item/started',params:{sessionId,item:{itemId:'r',turnId,kind:'toolCall',tool:'read_file',args:JSON.stringify({path:'app.ts'}),status:'inProgress'}}})
  send({method:'item/completed',params:{sessionId,item:{itemId:'r',turnId,kind:'toolCall',tool:'read_file',status:'completed'}}})
  send({method:'item/started',params:{sessionId,item:{itemId:'a',turnId,kind:'agentMessage',text:''}}})
  send({method:'item/delta',params:{sessionId,itemId:'a',delta:'Done.'}})
  send({method:'item/completed',params:{sessionId,item:{itemId:'a',turnId,kind:'agentMessage',text:'Done.'}}})
  send({method:'turn/completed',params:{sessionId,turnId,terminal:process.env.TERMINAL || 'completed'}})
  if(process.env.ACK_LATE) ack()
})
lines.on('close',()=>process.exit(0))
`
function museTurn(root, resume) {
  const script = path.join(root, 'muse-peer.cjs'); fs.writeFileSync(script, MUSE_PEER)
  const plan = deliveryPlan('muse', { command: 'archd', args: [] }, 'ws', 'Claim turn', { readOnly: true })
  return { workspaceId: 'ws', messageId: 'turn', hostId: 'muse', rootPath: root, revision: 'initial', threadId: 'thread', readOnly: true, prompt: 'Claim turn', driver: agentDriver('muse'), launcher: { command: process.execPath, args: [script] }, args: plan.args,
    muse: { resume, freshPrompt: 'Earlier messages, then: Claim turn', model: 'muse-model', mcpServers: [{ name: 'ambio', command: 'archd', args: ['mcp-run', '--ambio-host=muse'], env: [{ name: 'AMBIO_WORKSPACE_ID', value: 'ws' }] }] } }
}
for (const resume of [undefined, 'known', 'gone']) {
  test(`Muse sessions bind the workspace, request and model, then finish (resume: ${resume})`, async t => {
    const root = fixture(t)
    const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
    const run = await settled(runner, (await runner.start(museTurn(root, resume))).key)
    assert.equal(run.state, 'completed', run.detail)
    assert.equal(run.resumed, resume === 'known')
    assert.equal(runner.session('ws', 'thread', 'muse'), run.sessionId)
    const events = runner.events('ws', run.key)
    assert.deepEqual(events.map(event => [event.kind,event.text]), [['tool','ambio.get_inbox'],['tool','read_file'],['text','Done.']])
    assert.equal(events.find(event => event.id === 'muse:t').status, 'completed')
    assert.deepEqual(events.find(event => event.id === 'muse:r').fileTargets, [{ path: path.join(fs.realpathSync(root), 'app.ts'), operation: 'read' }])
    const requests = fs.readFileSync(path.join(root,'requests.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    // A session that is gone is replaced by one given the conversation so far.
    assert.equal(requests.find(request => request.method === 'turn/start').params.input[0].text, resume === 'known' ? 'Claim turn' : 'Earlier messages, then: Claim turn')
    const start = requests.find(request => request.method === 'session/start')
    if (start) assert.equal(start.params.modelId, 'muse-model')
    else assert.ok(requests.some(request => request.method === 'session/setModel'))
  })
}
test('Muse waits for its compaction result without a model handoff', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const input = museTurn(root, 'known')
  const command = { name: 'compact', args: '', standalone: true, hostId: 'muse' }
  const run = await settled(runner, (await runner.start({ ...input, command, muse: { ...input.muse, command } })).key)
  assert.equal(run.state, 'completed', run.detail)
  assert.deepEqual(run.command, command)
  const methods = fs.readFileSync(path.join(root, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).method)
  assert.equal(methods.filter(method => method === 'session/compact').length, 1)
  assert.ok(!methods.includes('turn/start'))
  assert.ok(runner.events('ws', run.key).some(event => event.text === 'Conversation context compacted.'))
})
for (const [setting, value, expected] of [['WRONG_ROOT','1',/different project/], ['EARLY_EXIT','1',/exited/], ['INTERACTIVE','1',/approval Ambio cannot read/], ['TERMINAL','failed',/stopped early/]]) {
  test(`Muse ${setting} cannot be mistaken for a successful turn`, async t => {
    const root = fixture(t)
    const runner = new DeliveryRunner(path.join(root, 'runs'), (command,args,options) => testSpawn(command,args,{...options,env:{...options.env,[setting]:value}}))
    const run = await settled(runner,(await runner.start(museTurn(root))).key)
    assert.equal(run.state,'failed')
    assert.match(run.detail, expected)
  })
}
test('Muse Stop interrupts the protocol turn and closes its process', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root,'runs'), (command,args,options) => testSpawn(command,args,{...options,env:{...options.env,WAIT_FOR_STOP:'1'}}))
  const started = await runner.start(museTurn(root))
  for (let tries=0; tries<100 && !runner.session('ws','thread','muse'); tries++) await new Promise(resolve=>setTimeout(resolve,10))
  runner.stop('ws',started.key)
  assert.equal((await settled(runner,started.key)).state,'stopped')
})
test('Muse model discovery uses MSP without creating a session', async t => {
  const root = fixture(t)
  const script = path.join(root,'models.cjs')
  fs.writeFileSync(script, `const lines=require('node:readline').createInterface({input:process.stdin}); lines.on('line',line=>{const {id,method}=JSON.parse(line); if(method==='initialized')return; if(!['initialize','model/list'].includes(method))process.exit(3); console.log(JSON.stringify({id,result:method==='initialize'?{schema:{version:1}}:{models:[{modelId:'muse-model',displayLabel:'Muse Model'}]}}))}); lines.on('close',()=>process.exit(0))`)
  assert.deepEqual(await listModels('muse',{command:process.execPath,args:[script]},root),[{id:'muse-model',label:'Muse Model'}])
})

test('Muse uses the acknowledged turn ID even when events precede the ack', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => testSpawn(command, args, { ...options, env: { ...options.env, ACK_LATE: '1' } }))
  const run = await settled(runner, (await runner.start(museTurn(root))).key)
  assert.equal(run.state, 'completed', run.detail)
  assert.deepEqual(runner.events('ws', run.key).map(event => event.text), ['ambio.get_inbox', 'read_file', 'Done.'])
})

function grokTurn(root, readOnly = false) {
  const peer = path.resolve('tests/e2e/fixtures/grok-muse-agent.cjs')
  return {
    workspaceId: 'ws', messageId: 'turn', hostId: 'grok', rootPath: root, revision: 'initial', threadId: 'thread', readOnly, prompt: 'Claim turn',
    driver: agentDriver('grok'), launcher: { command: process.execPath, args: [peer] },
    args: deliveryPlan('grok', { command: 'archd', args: [] }, 'ws', 'Claim turn', { readOnly }).args,
    acp: { mcpServers: [{ name: 'ambio', command: 'archd', args: ['mcp-run', '--ambio-host=grok'], env: [{ name: 'AMBIO_WORKSPACE_ID', value: 'ws' }] }] },
  }
}

test('missing Linux bubblewrap blocks Grok read-only turns before spawning', async t => {
  const root = fixture(t)
  const driver = agentDriver('grok')
  assert.throws(() => driver.preflight(true, { PATH: root }, 'linux'), /Install bubblewrap.*bwrap on PATH/)
  assert.doesNotThrow(() => driver.preflight(true, { PATH: root }, 'darwin'))
  assert.doesNotThrow(() => driver.preflight(false, { PATH: root }, 'linux'))
  let spawned = false
  const runner = new DeliveryRunner(path.join(root, 'runs'), () => { spawned = true; throw new Error('Must not spawn') })
  const input = grokTurn(root, true)
  input.driver = { ...driver, preflight: readOnly => driver.preflight(readOnly, { PATH: root }, 'linux') }
  const run = await runner.start(input)
  assert.equal(run.state, 'launch-failed')
  assert.match(run.detail, /Install bubblewrap/)
  assert.equal(spawned, false)
})

test('Windows blocks Grok /plan and cancels guided mapping before spawning', async t => {
  const root = fixture(t)
  const driver = agentDriver('grok')
  const reason = /read-only sandbox is unavailable on Windows/
  assert.throws(() => driver.preflight(true, {}, 'win32'), reason)
  assert.doesNotThrow(() => driver.preflight(false, {}, 'win32'))
  const calls = []
  const previousToken = process.env.AMBIO_API_TOKEN
  process.env.AMBIO_API_TOKEN = 'test'.repeat(8)
  t.after(() => { if (previousToken === undefined) delete process.env.AMBIO_API_TOKEN; else process.env.AMBIO_API_TOKEN = previousToken })
  const mapping = { attempt: { id: 'mapping-test', workspaceId: 'ws', state: 'mapping' }, token: 'fixture' }
  t.mock.method(globalThis, 'fetch', async url => {
    const action = new URL(url).pathname.split('/').at(-1)
    calls.push(action)
    return Response.json({ ...mapping.attempt, state: 'cancelled' })
  })
  let spawned = false
  const runner = new DeliveryRunner(path.join(root, 'runs'), () => { spawned = true; throw new Error('Must not spawn') })
  const input = grokTurn(root, true)
  input.driver = { ...driver, preflight: (readOnly, env) => driver.preflight(readOnly, env, 'win32') }
  const plan = await runner.start(input)
  const setup = await runner.start({ ...input, messageId: 'mapping', mapping })
  for (const blocked of [plan, setup]) {
    assert.equal(blocked.state, 'launch-failed')
    assert.match(blocked.detail, reason)
  }
  assert.deepEqual(calls, ['cancel', 'settle'])
  assert.equal(spawned, false)
})

test('a read-only Grok turn refuses an edit through its actual ACP permission response', async t => {
  const root = fixture(t)
  // Simulate a host with bubblewrap installed. The strict peer asks to edit
  // regardless of its sandbox, so the ACP refusal is tested independently.
  fs.writeFileSync(path.join(root, 'bwrap'), '', { mode: 0o755 })
  const input = grokTurn(root, true)
  const driver = input.driver
  input.driver = { ...driver, preflight: readOnly => driver.preflight(readOnly, { PATH: root }, 'linux') }
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const run = await settled(runner, (await runner.start(input)).key)
  assert.equal(run.state, 'completed', run.detail)
  assert.ok(runner.events('ws', run.key).some(event => event.text.includes('Refused · Edit fixture.txt')))
  assert.ok(runner.events('ws', run.key).some(event => event.text === 'Edit permission: no'))
  assert.equal(fs.existsSync(path.join(root, 'fixture-edited.txt')), false)
})

test('a present but unusable Grok sandbox fails with bubblewrap recovery guidance', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => testSpawn(command, args, { ...options, env: { ...options.env, AMBIO_FIXTURE_SANDBOX_FAIL: '1' } }))
  const input = grokTurn(root, true)
  input.driver = { ...input.driver, preflight: () => {} } // bwrap was found; its execution fails.
  const run = await settled(runner, (await runner.start(input)).key)
  assert.equal(run.state, 'failed')
  assert.match(runner.events('ws', run.key).map(event => event.text).join(' '), /install bubblewrap.*user namespaces/)
  assert.ok(input.args.includes('read-only'))
})

test('Grok sandbox warning ends a /plan run before ACP sends the prompt', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => testSpawn(command, args, { ...options, env: { ...options.env, AMBIO_FIXTURE_SANDBOX_WARN: '1' } }))
  const input = grokTurn(root, true)
  input.driver = { ...input.driver, preflight: () => {} } // Exercise the reported failure after launch.
  const run = await settled(runner, (await runner.start(input)).key)
  assert.equal(run.state, 'failed')
  assert.match(run.detail, /Grok could not start its read-only sandbox/)
  assert.equal(fs.existsSync(path.join(root, 'captured-grok.json')), false)
})

test('Grok Stop ends its protocol process while the prompt is pending', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => testSpawn(command, args, { ...options, env: { ...options.env, AMBIO_FIXTURE_WAIT: '1' } }))
  const started = await runner.start(grokTurn(root))
  for (let tries = 0; tries < 100 && !fs.existsSync(path.join(root, 'captured-grok.json')); tries++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(fs.existsSync(path.join(root, 'captured-grok.json')))
  runner.stop('ws', started.key)
  assert.equal((await settled(runner, started.key)).state, 'stopped')
})

test('no MCP binding carries the retired permission hook; each names its conversation', async () => {
  const { mcpEnvironment } = await import('./agentDrivers.ts')
  for (const host of ['claude-code', 'codex', 'copilot-cli', 'devin-cli', 'antigravity-cli', 'grok', 'muse']) {
    // The thread only says which session a call belongs to (its cursor); it
    // enables no tool, unlike AMBIO_RUN_MESSAGE_ID did.
    assert.deepEqual(mcpEnvironment(host, 'ws', 'thread-1'), { AMBIO_WORKSPACE_ID: 'ws', AMBIO_THREAD_ID: 'thread-1' })
    assert.deepEqual(mcpEnvironment(host, 'ws'), { AMBIO_WORKSPACE_ID: 'ws' })
  }
})

for (const method of ['session/new', 'session/load', 'session/resume']) {
  test(`Grok allows MCP startup beyond 30 seconds during ${method}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let client, releaseSession, finished = false
    const resume = method !== 'session/new'
    client = new AcpClient({ cwd: os.tmpdir(), prompt: 'p', readOnly: true, authentication: 'grok', mcpServers: [], ...(resume ? { resume: 'retained' } : {}), onSession() {}, onEvent() {}, send: line => {
      const request = JSON.parse(line)
      if (request.method === method) { releaseSession = () => client.receive(JSON.stringify({ id: request.id, result: { sessionId: 'retained' } })); return }
      const result = request.method === 'initialize' ? { authMethods: [{ id: 'cached_token' }], agentCapabilities: method === 'session/resume' ? { sessionCapabilities: { resume: {} } } : { loadSession: true } } : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {}
      queueMicrotask(() => client.receive(JSON.stringify({ id: request.id, result })))
    } })
    const running = client.run().finally(() => { finished = true })
    for (let turn = 0; turn < 20 && !releaseSession; turn++) await Promise.resolve()
    assert.ok(releaseSession)
    t.mock.timers.tick(35000)
    await Promise.resolve()
    assert.equal(finished, false, 'slow MCP startup was mistaken for an authentication failure')
    releaseSession()
    assert.equal((await running).stopReason, 'end_turn')
    client.close()
  })
}

for (const method of ['initialize', 'session/new', 'session/load']) {
  test(`Grok ${method} timeout has stage-specific recovery`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let client, waiting = false
    const methods = []
    client = new AcpClient({ cwd: os.tmpdir(), prompt: 'p', readOnly: true, authentication: 'grok', mcpServers: [], ...(method === 'session/load' ? { resume: 'retained' } : {}), onSession() {}, onEvent() {}, send: line => {
      const request = JSON.parse(line); methods.push(request.method)
      if (request.method === method) { waiting = true; return }
      const result = request.method === 'initialize' ? { authMethods: [{ id: 'cached_token' }], agentCapabilities: { loadSession: true } } : {}
      queueMicrotask(() => client.receive(JSON.stringify({ id: request.id, result })))
    } })
    const failure = assert.rejects(client.run(), error => {
      if (method.startsWith('session/')) assert.match(error.message, /MCP server startup/)
      return true
    })
    for (let turn = 0; turn < 20 && !waiting; turn++) await Promise.resolve()
    assert.ok(waiting)
    t.mock.timers.tick(method.startsWith('session/') ? 120000 : 30000)
    await failure
    if (method === 'session/load') assert.ok(!methods.includes('session/new'), 'a timeout must not create a duplicate session')
    client.close()
  })
}

for (const resume of [undefined, 'known']) {
  test(`Muse policy probe transmits denyUnmatched without claiming native enforcement (${resume})`, async t => {
    const root = fixture(t)
    const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => testSpawn(command, args, { ...options, env: { ...options.env, POLICY_PROBE: '1' } }))
    const input = museTurn(root, resume)
    input.muse.approvalMode = 'denyUnmatched'
    const run = await settled(runner, (await runner.start(input)).key)
    assert.equal(run.state, 'completed', run.detail)
    const requests = fs.readFileSync(path.join(root, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    const policy = requests.find(request => request.method === (resume ? 'session/setApprovalMode' : 'session/start'))
    assert.equal(resume ? policy.params.mode : policy.params.approvalMode, 'denyUnmatched')
  })
}
