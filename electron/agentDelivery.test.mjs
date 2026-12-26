import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DeliveryRunner, thoughtLine, deliveryArguments, deliveryTargets, findDeliveryCli, checkDeliveryMessage, fitArguments } from './agentDelivery.ts'
import { buildHosts } from './agentInstallers.ts'
import { CLI_CLIENTS } from '../src/shared/agentDelivery.ts'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-delivery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function testSpawn(command, args, options) {
  const env = { ...options.env }
  delete env.NODE_TEST_CONTEXT
  return spawn(command, args, { ...options, env })
}
async function state(runner, workspace, expected, key) {
  for (let i = 0; i < 200; i++) {
    const run = runner.list(workspace).find(run => (key ? run.key === key : run.state === expected))
    if (run?.state === expected) return run
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`Expected ${expected}: ${JSON.stringify(runner.list(workspace))}`)
}
function input(root, overrides = {}) {
  return { workspaceId: 'ws', messageId: 'order', hostId: 'codex', rootPath: root, revision: 'initial', launcher: { command: process.execPath, args: [] }, args: ['-e', 'process.stdin.resume(); process.stdin.on("end",()=>{ console.log(process.cwd()); console.log(process.env.AMBIO_WORKSPACE_ID) })'], prompt: 'claim exactly order', ...overrides }
}

test('long runs retain every event and compact growing snapshots without losing history after restart', async t => {
  const root = fixture(t), directory = path.join(root, 'receipts')
  const runner = new DeliveryRunner(directory, testSpawn)
  const code = `process.stdin.resume(); process.stdin.on('end',()=>{for(let i=0;i<1100;i++)console.log(JSON.stringify({kind:'tool',text:'Step '+i}));for(let i=0;i<200;i++)console.log(JSON.stringify({id:'growing',kind:'text',text:'x'.repeat(32768)+i}));})`
  const run = await runner.start(input(root, { args: ['-e', code], driver: { resumable: false, read: line => ({ events: [JSON.parse(line)] }) } }))
  await state(runner, 'ws', 'completed', run.key)
  const restored = new DeliveryRunner(directory).events('ws', run.key)
  assert.equal(restored.length, 1101)
  assert.equal(restored[0].text, 'Step 0')
  assert.equal(restored[1099].text, 'Step 1099')
  assert.ok(restored[1100].text.endsWith('199'))
  assert.equal(runner.events('ws', run.key, 1000).length, 101)
  assert.ok(fs.statSync(path.join(directory, `${run.key}.events.jsonl`)).size < 4 * 1024 * 1024)
})

test('a prompt too long for a command line reaches the agent through a file', async t => {
  const root = fixture(t), directory = path.join(root, 'receipts')
  const file = path.join(root, 'prompt.md')
  assert.deepEqual(fitArguments(['-p', 'x'.repeat(24_000)], file, 'win32'), ['-p', 'x'.repeat(24_000)])
  assert.equal(fs.existsSync(file), false)
  // Quoting makes these longer than they look.
  assert.notEqual(fitArguments(['"'.repeat(20_000)], file, 'win32')[0][0], '"')
  assert.notEqual(fitArguments(['語'.repeat(50_000)], file, 'linux')[0][0], '語')

  const prompt = '語"\\ '.repeat(25_000)
  const code = `const file = process.argv[1].match(/the whole file (.*) first\\./)[1]; console.log(JSON.stringify({ kind: 'text', text: String(require('fs').readFileSync(file, 'utf8').length) }))`
  const runner = new DeliveryRunner(directory, testSpawn)
  const run = await runner.start(input(root, { hostId: 'cursor-cli', prompt, stdin: undefined, args: ['-e', code, prompt], driver: { resumable: false, read: line => ({ events: [JSON.parse(line)] }) } }))
  await state(runner, 'ws', 'completed', run.key)
  assert.equal(runner.events('ws', run.key)[0].text, String(prompt.length))
  assert.equal(fs.existsSync(path.join(directory, `${run.key}.prompt.md`)), false)
})

test('connected drivers publish each tool phase once, scoped to the actual checkout', async t => {
  const root = fs.realpathSync(fixture(t))
  const steps = []
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn, async () => {}, step => steps.push(step))
  const read = { id: 'read', kind: 'tool', text: 'Read two paths', status: 'completed', fileTargets: [{ path: 'src/a.ts', operation: 'read' }, { path: '../outside.ts', operation: 'read' }] }
  const fail = { ...read, id: 'fail', status: 'failed' }
  const started = { ...read, status: 'inProgress' }
  const command = { id: 'shell', kind: 'tool', text: 'Run a check', status: 'inProgress' }
  const messages = [command, { ...command, status: 'completed' }, { ...fail, status: 'inProgress' }, fail, started, started, read, read]
  const code = `process.stdin.resume(); process.stdin.on('end', () => { for (const item of ${JSON.stringify(messages)}) console.log(JSON.stringify(item)) })`
  const run = await runner.start(input(root, { args: ['-e', code], driver: { resumable: false, read: line => ({ events: [JSON.parse(line)] }) } }))
  await state(runner, 'ws', 'completed', run.key)
  const targets = [{ path: path.join(root, 'src', 'a.ts'), operation: 'read' }]
  // A command with no files is a thought for the cursor, not a file step.
  assert.deepEqual(steps.filter(step => step.thought).map(step => step.thought), ['Run a check'])
  assert.deepEqual(steps.filter(step => !step.thought).map(({ itemId, runId, targets, phase }) => ({ itemId, runId, targets, phase })), [
    { itemId: 'fail', runId: run.key, targets, phase: 'running' },
    { itemId: 'fail', runId: run.key, targets, phase: 'failed' },
    { itemId: 'read', runId: run.key, targets, phase: 'running' },
    { itemId: 'read', runId: run.key, targets, phase: undefined },
  ])
  assert.deepEqual(runner.events('ws', run.key).find(event => event.id === 'read').fileTargets, targets)
  assert.equal(runner.events('ws', run.key).find(event => event.id === 'shell').status, 'completed')
})

test('Antigravity mapping continues its live session and draft after a refused edit', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn)
  const attempt = { id: 'mapping-test', workspaceId: 'ws', state: 'mapping', systemCount: 3 }
  const previousToken = process.env.AMBIO_API_TOKEN
  process.env.AMBIO_API_TOKEN = 'test'.repeat(8)
  t.after(() => { if (previousToken === undefined) delete process.env.AMBIO_API_TOKEN; else process.env.AMBIO_API_TOKEN = previousToken })
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /\/api\/mapping-attempts\/mapping-test(?:\?|\/)/)
    if (url.pathname.endsWith('/cancel') && attempt.state === 'mapping') attempt.state = 'cancelled'
    if (url.pathname.endsWith('/settle')) attempt.endedAt = Date.now()
    return Response.json(attempt)
  })
  const peer = fileURLToPath(new URL('../tests/e2e/fixtures/antigravity-agent.cjs', import.meta.url))
  const waitForPause = async (key, check) => {
    for (let i = 0; i < 250; i++) {
      const run = runner.list('ws').find(item => item.key === key)
      if (run?.mappingPaused && check(runner.events('ws', key))) return run
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Mapping did not pause with the expected transcript')
  }
  try {
    const started = await runner.start(input(root, { hostId: 'antigravity-cli', args: [peer, 'acp'], readOnly: true, transport: 'acp', acp: { mcpServers: [] }, mapping: { attempt, token: 'fixture' } }))
    const paused = await waitForPause(started.key, events => events.some(event => event.status === 'declined' && event.output?.includes('edit_systems')))
    assert.equal(attempt.state, 'mapping')
    assert.equal(runner.events('ws', paused.key).find(event => event.id === 'command')?.status, 'failed')
    assert.equal(fs.existsSync(path.join(root, 'fixture.txt')), false)
    const requests = await Promise.allSettled([runner.continueMapping('ws', paused.key), runner.continueMapping('ws', paused.key)])
    assert.equal(requests.filter(request => request.status === 'fulfilled').length, 1)
    const continued = await waitForPause(started.key, events => events.some(event => event.text.startsWith(`Continued in ${paused.sessionId}:`)))
    assert.equal(continued.pid, paused.pid)
    assert.equal(continued.sessionId, paused.sessionId)
    assert.equal(continued.mappingAttemptId, attempt.id)
    assert.equal(attempt.systemCount, 3)
    attempt.state = 'submitted'
    await assert.rejects(runner.continueMapping('ws', paused.key), /no longer waiting/)
    await state(runner, 'ws', 'completed', paused.key)
    assert.ok(attempt.endedAt)
  } finally { await runner.stopAll() }
})

test('every installer host has a delivery route; editor hosts never masquerade as headless agents', t => {
  const root = fixture(t)
  const hosts = buildHosts(root, path.join(root, 'appdata'), 'linux')
  const targets = deliveryTargets(hosts, { PATH: root }, 'linux', root)
  assert.doesNotThrow(() => structuredClone(targets))
  assert.deepEqual(targets.map(host => host.id), [...hosts.map(host => host.id), ...CLI_CLIENTS.filter(client => !hosts.some(host => host.id === client.id)).map(client => client.id)])
  for (const id of ['claude-desktop', 'cursor', 'windsurf', 'antigravity', 'jetbrains', 'zed']) {
    const target = targets.find(host => host.id === id)
    assert.notEqual(target.route, 'run')
    assert.equal(target.available, true)
    assert.match(target.detail, /Paste|paste/)
  }
  assert.deepEqual(targets.filter(host => host.route === 'run').map(host => host.id), CLI_CLIENTS.map(client => client.id))
})

test('native CLI detection does not accept shell shims; npm Windows installs use bundled Node', t => {
  const root = fixture(t)
  fs.writeFileSync(path.join(root, 'claude.cmd'), 'not a native executable')
  assert.equal(findDeliveryCli('claude-code', { PATH: root, APPDATA: root }, 'win32', root), undefined)
  const script = path.join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, '')
  assert.deepEqual(findDeliveryCli('claude-code', { PATH: root, APPDATA: root }, 'win32', root, 'bundled-runtime'), { command: 'bundled-runtime', args: [script], bundledNode: true })
})

test('CLI configurations bind each MCP process to the requested workspace and host', () => {
  const mcp = { command: 'C:\\Ambio Install\\archd.exe', args: ['mcp-run', 'runtime', 'entry'] }
  const prompt = 'Claim work order order, not a queue'
  for (const host of ['codex', 'copilot-cli']) {
    const args = deliveryArguments(host, mcp, 'ws-123', prompt)
    assert.ok(args.join(' ').includes('ws-123'))
    assert.ok(args.join(' ').includes(`--ambio-host=${host}`))
    // A build is given full access (decision 2026-10-19); see agentDrivers.test.mjs.
    if (host === 'codex') { assert.ok(args.includes('danger-full-access')); assert.equal(args.at(-1), '-') }
    else {
      const config = JSON.parse(args[args.indexOf('--additional-mcp-config') + 1])
      assert.equal(config.mcpServers.ambio.command, mcp.command)
      assert.equal(config.mcpServers.ambio.env.AMBIO_WORKSPACE_ID, 'ws-123')
    }
  }
  assert.throws(() => deliveryArguments('cursor', mcp, 'ws', prompt), /no direct/)
})

test('delivery rejects wrong projects, closed orders, legacy queues and live claims', () => {
  const message = { id: 'order', workspaceId: 'ws', status: 'queued', deliveryMode: 'addressed' }
  checkDeliveryMessage(message, 'ws', 'order', 100)
  assert.throws(() => checkDeliveryMessage(message, 'other', 'order'), /another project/)
  assert.throws(() => checkDeliveryMessage({ ...message, status: 'answered' }, 'ws', 'order'), /closed/)
  assert.throws(() => checkDeliveryMessage({ ...message, deliveryMode: 'open' }, 'ws', 'order'), /addressed/)
  assert.throws(() => checkDeliveryMessage({ ...message, status: 'delivered', leaseExpiresAt: 101 }, 'ws', 'order', 100), /already holds/)
  checkDeliveryMessage({ ...message, status: 'delivered', leaseExpiresAt: 99 }, 'ws', 'order', 100)
})

test('real child gets literal prompt, correct cwd and workspace; duplicate clicks and reloads do not launch again', async t => {
  const root = fixture(t)
  const directory = path.join(root, 'receipts')
  const runner = new DeliveryRunner(directory, testSpawn)
  const script = 'const fs=require("fs"); const text=fs.readFileSync(0,"utf8");fs.writeSync(1,JSON.stringify({cwd:process.cwd(),workspace:process.env.AMBIO_WORKSPACE_ID,host:process.env.AMBIO_AGENT_HOST,text}))'
  const request = input(root, { args: ['-e', script], prompt: '`touch injected` $(touch injected)\nclaim order' })
  const first = await runner.start(request)
  const duplicate = await runner.start({ ...request, hostId: 'claude-code' })
  assert.equal(duplicate.key, first.key)
  const done = await state(runner, 'ws', 'completed')
  const output = JSON.parse(fs.readFileSync(done.logPath, 'utf8'))
  assert.equal(output.cwd, fs.realpathSync(root)); assert.equal(output.workspace, 'ws'); assert.equal(output.host, 'codex'); assert.equal(output.text, request.prompt)
  assert.equal(fs.existsSync(path.join(root, 'injected')), false)
  assert.equal((await new DeliveryRunner(directory).start(request)).startedAt, first.startedAt)
  assert.deepEqual(runner.list('other-workspace'), [])
  const revised = await runner.start({ ...request, revision: 'review-2' })
  assert.notEqual(revised.key, first.key)
  await state(runner, 'ws', 'completed', revised.key)
})

test('a spawn failure is visible and retryable, while a host failure cannot silently execute twice', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn)
  const missing = await runner.start(input(root, { launcher: { command: path.join(root, 'missing-cli'), args: [] } }))
  assert.equal(missing.state, 'launch-failed')
  const retried = await runner.start(input(root, { args: ['-e', 'require("fs").writeSync(2,"sign in required");process.exit(7)'] }))
  assert.equal(retried.key, missing.key)
  const failed = await state(runner, 'ws', 'failed')
  assert.match(failed.detail, /7/); assert.match(fs.readFileSync(failed.logPath, 'utf8'), /sign in/)
  const replay = await runner.start(input(root))
  assert.equal(replay.state, 'failed'); assert.equal(replay.startedAt, retried.startedAt)
})

test('runs work side by side in one folder, Stop kills the managed process, and a restart is reported honestly', async t => {
  const root = fixture(t)
  const directory = path.join(root, 'receipts')
  const runner = new DeliveryRunner(directory, testSpawn)
  const request = input(root, { args: ['-e', 'setInterval(()=>{},1000)'] })
  const run = await runner.start(request)
  t.after(() => runner.stopAll())
  // A second agent in the same folder starts beside the first (DECISIONS 2026-11-24).
  const second = await runner.start({ ...request, messageId: 'second' })
  assert.notEqual(second.key, run.key)
  await runner.stop('ws', second.key)
  await state(runner, 'ws', 'stopped', second.key)
  assert.equal(new DeliveryRunner(directory).list('ws').find(item => item.key === run.key).state, 'interrupted')
  assert.throws(() => new DeliveryRunner(directory).start({ ...request, messageId: 'third' }), /may still be running/)
  await assert.rejects(() => runner.stop('other', run.key), /no longer controlled/)
  await runner.stop('ws', run.key)
  await state(runner, 'ws', 'stopped')
})

test('the title an agent writes never reaches its reply, even while it streams, and names the conversation', async t => {
  const root = fixture(t)
  const titles = []
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn, async () => {}, undefined, title => titles.push(title))
  // The host streams its reply in pieces that split the tag, then sends it whole.
  const lines = [
    { session: 'abc' },
    { partial: '<ambio-ti' }, { partial: 'tle>Fix the lo' }, { partial: 'gin page</ambio-title>\nFixed the ' }, { partial: 'redirect.' },
    { event: { kind: 'text', text: '<ambio-title>Fix the login page</ambio-title>\nFixed the redirect.' } },
    { event: { kind: 'thinking', text: 'I will start with <ambio-title>Fix the login page</ambio-title> as asked.' } },
    { event: { kind: 'text', text: '<ambio-title>Only a title</ambio-title>' } },
  ]
  const code = `process.stdin.resume(); process.stdin.on('end', () => { for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line)) })`
  const driver = {
    resumable: false,
    read: line => { const item = JSON.parse(line); return { ...(item.session ? { sessionId: item.session } : {}), ...(item.partial ? { partial: item.partial } : {}), events: item.event ? [item.event] : [] } },
    sessionTitle: id => id === 'abc' ? '  Login redirect fix. ' : undefined,
  }
  const run = await runner.start(input(root, { messageId: 'first', threadId: 'thread-1', args: ['-e', code], driver }))
  await state(runner, 'ws', 'completed', run.key)
  const events = runner.events('ws', run.key)
  for (const event of events) assert.ok(!/ambio-title|Fix the login page|Only a title/.test(event.text ?? ''), JSON.stringify(event))
  assert.deepEqual(events.filter(event => event.kind === 'text').map(event => event.text), ['Fixed the redirect.'])
  assert.equal(events.find(event => event.kind === 'thinking').text, 'I will start with as asked.')
  assert.deepEqual(titles.map(({ threadId, title, source }) => [threadId, title, source]).filter((item, index, all) => all.findIndex(other => other.join() === item.join()) === index), [
    ['thread-1', 'Fix the login page', 'agent'],
    ['thread-1', 'Only a title', 'agent'],
    ['thread-1', 'Login redirect fix', 'native'],
  ])
})

test('a cursor thought is the latest whole sentence, and a file name is not split', () => {
  assert.equal(thoughtLine('Storage modules protect against anomalies by wrapping storage.ts'), 'Storage modules protect against anomalies by wrapping storage.ts')
  assert.equal(thoughtLine('First I read it. Then I edit queue.ts.'), 'Then I edit queue.ts.')
  // Still streaming: the last sentence that ended, not the half-written one.
  assert.equal(thoughtLine('I will check the queue. Then wrap', true), 'I will check the queue.')
  assert.equal(thoughtLine('Then wr', true), '')
})

test('Grok Build is told whether to remember, and left alone when Ambio has no answer', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn)
  const before = process.env.GROK_MEMORY
  delete process.env.GROK_MEMORY
  t.after(() => { if (before !== undefined) process.env.GROK_MEMORY = before })
  const code = 'process.stdin.resume(); process.stdin.on("end",()=>console.log(JSON.stringify({kind:"text",text:`memory ${process.env.GROK_MEMORY}`})))'
  for (const [grokMemory, said] of [[true, 'memory 1'], [false, 'memory 0'], [undefined, 'memory undefined']]) {
    const run = await runner.start(input(root, { hostId: 'grok', messageId: `m-${grokMemory}`, args: ['-e', code], ...(grokMemory === undefined ? {} : { grokMemory }), driver: { resumable: false, read: line => ({ events: [JSON.parse(line)] }) } }))
    await state(runner, 'ws', 'completed', run.key)
    assert.equal(runner.events('ws', run.key).find(event => event.kind === 'text').text, said)
  }
})

test('a finished turn keeps the model it ran with and shows the agent works here', async t => {
  const root = fixture(t), directory = path.join(root, 'receipts')
  const runner = new DeliveryRunner(directory, testSpawn)
  assert.equal(runner.hasWorked('codex'), false)
  const code = `process.stdin.resume(); process.stdin.on('end',()=>console.log('exact-model-1'))`
  const run = await runner.start(input(root, { args: ['-e', code], driver: { resumable: false, read: line => ({ usedModel: line.trim(), events: [] }) } }))
  await state(runner, 'ws', 'completed', run.key)
  const restarted = new DeliveryRunner(directory)
  assert.equal(restarted.list('ws').find(item => item.key === run.key).usedModel, 'exact-model-1')
  assert.equal(restarted.hasWorked('codex'), true)
  assert.equal(restarted.hasWorked('grok'), false)
})

test('a summarised conversation is announced once, with the run it happened in', async t => {
  const root = fixture(t), summarised = []
  const runner = new DeliveryRunner(path.join(root, 'receipts'), testSpawn)
  runner.onCompacted = run => summarised.push([run.workspaceId, run.threadId])
  const code = `process.stdin.resume(); process.stdin.on('end',()=>{ console.log('compacted'); console.log('more') })`
  const run = await runner.start(input(root, { threadId: 'lead', args: ['-e', code], driver: { resumable: false,
    read: line => line.trim() === 'compacted' ? { events: [], compacted: { id: 'c', before: 180000, after: 20000 } } : { events: [] } } }))
  await state(runner, 'ws', 'completed', run.key)
  assert.deepEqual(summarised, [['ws', 'lead']])
})
