import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { DeliveryRunner } from './agentDelivery.ts'
import { agentDriver } from './agentDrivers.ts'
import { TaskTracker, readClaudeTasks } from './backgroundTasks.ts'
import { CodexAppServer } from './codexAppServer.ts'
import { LINE_LIMIT } from './lineReader.ts'
import { AcpClient } from './acpClient.ts'
import { MuseClient } from './museClient.ts'
import { isTaskWake, parseBackgroundTasks, taskWakeNote } from '../src/shared/backgroundTasks.ts'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, what) {
  for (let i = 0; i < 1000; i++) {
    const value = check()
    if (value) return value
    await pause(20)
  }
  assert.fail(`Timed out waiting for ${what}`)
}
function testSpawn(command, args, options) {
  const env = { ...options.env }
  delete env.NODE_TEST_CONTEXT
  return spawn(command, args, { ...options, env })
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

/** A runner in its own folder, and turns of one conversation with a scripted agent. */
function conversation(t, hostId, script, plan) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-background-'))
  const file = path.join(root, 'agent.cjs')
  fs.writeFileSync(file, script)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn, async () => {})
  t.after(async () => { await runner.stopAll(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const ended = []
  const send = (messageId, overrides = {}) => runner.start({
    workspaceId: 'ws', messageId, threadId: 'thread', hostId, rootPath: root, revision: 'initial', prompt: messageId,
    launcher: { command: process.execPath, args: [file] }, driver: agentDriver(hostId), resumed: messageId !== 'first', sessionId: 'session',
    ended: run => { ended.push(`${run.messageId}:${run.state}`) },
    ...plan(messageId, overrides), ...overrides,
  })
  const run = id => runner.list('ws').find(item => item.messageId === id)
  const settled = id => until(() => { const found = run(id); return found && !['starting', 'running', 'stopping'].includes(found.state) && ended.some(item => item.startsWith(id)) ? found : undefined }, `${id} to end`)
  const said = id => runner.events('ws', run(id).key).filter(event => event.kind === 'text').map(event => event.text)
  const states = id => (run(id).tasks ?? []).map(task => `${task.id}:${task.state}`)
  return { root, runner, send, run, settled, said, states, ended }
}

// ─── Claude Code ─────────────────────────────────────────────────────────────
// A background task is one "task" line; "finish" ends it, which makes the agent speak by itself.
const CLAUDE = `
const out = message => console.log(JSON.stringify(message))
if (process.argv.includes('--version')) { console.log('2.1.322 (Claude Code)'); process.exit(0) }
const tasks = new Map()
const list = () => out({ type: 'system', subtype: 'background_tasks_changed', tasks: [...tasks].map(([task_id, description]) => ({ task_id, description, task_type: 'local_bash' })) })
const say = text => { out({ type: 'assistant', session_id: 'session', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } }); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) }
const end = (id, status) => { const summary = tasks.get(id); tasks.delete(id); list(); out({ type: 'system', subtype: 'task_notification', task_id: id, status, summary }) }
const state = state => out({ type: 'system', subtype: 'session_state_changed', state })
const leave = () => { if (closed && !tasks.size && !stay) process.exit(0) }
let stay = false
let closed = false, seen = []
process.stdin.on('end', () => { closed = true; setTimeout(leave, 50) })
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const { subtype, task_id } = message.request
    if (subtype !== 'get_context_usage') seen.push(subtype)
    const response = subtype === 'initialize' ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] } : subtype === 'get_task_output' ? { output: 'printed so far' } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (subtype === 'stop_task') { end(task_id, 'stopped'); leave() }
    if (subtype === 'interrupt') out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] })
    return
  }
  if (message.type !== 'user') return
  const prompt = message.message.content
  if (prompt === 'first' || prompt === 'hang') {
    tasks.set('b1', 'npm run dev'); list()
    require('node:fs').writeFileSync('pid', String(process.pid))
    const timer = setInterval(() => { if (!require('node:fs').existsSync('finish')) return; clearInterval(timer); end('b1', 'completed'); say('the build passed'); setTimeout(leave, 50) }, 20)
  }
  if (prompt === 'chain') {
    tasks.set('b1', 'npm test'); list()
    const timer = setInterval(() => {
      if (!require('node:fs').existsSync('finish')) return
      clearInterval(timer)
      end('b1', 'completed'); state('running')
      // It thinks a moment, then its reply about one task starts the next.
      setTimeout(() => { tasks.set('b2', 'wait for the game to close'); list(); say('waiting'); state('idle') }, 300)
    }, 20)
  }
  if (prompt === 'linger') { tasks.set('b1', 'npm test'); list(); stay = true; setInterval(() => {}, 1000); setTimeout(() => { end('b1', 'completed'); state('idle') }, 300) }
  if (prompt !== 'hang') say('heard ' + prompt + ' after ' + seen.filter(item => item !== 'initialize').join(','))
})`
const claude = (t) => conversation(t, 'claude-code', CLAUDE, (prompt, { options } = {}) => ({ args: [], sdk: { prompt, options: { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, ...options } } }))

test('a Claude reply ends while its command runs, and the next message goes to the same process', { timeout: 30000 }, async t => {
  const c = claude(t)
  await c.send('first')
  const first = await c.settled('first')
  assert.equal(first.state, 'completed')
  assert.deepEqual(first.tasks.map(({ id, title, kind, state, stop }) => ({ id, title, kind, state, stop })), [{ id: 'b1', title: 'npm run dev', kind: 'command', state: 'running', stop: 'task' }])
  assert.equal(await c.runner.taskOutput('ws', first.key, 'b1'), 'printed so far')
  assert.equal(c.runner.hasActiveHost('claude-code'), true)
  assert.throws(() => c.runner.assertRootAvailable(c.root), /background tasks/)

  await c.send('second', { sdk: { prompt: 'second', options: { permissionMode: 'acceptEdits', model: 'opus' } } })
  const second = await c.settled('second')
  assert.equal(second.pid, first.pid)
  // The new turn's own model and access reached the session before its message.
  assert.deepEqual(c.said('second'), ['heard second after get_task_output,set_model,set_permission_mode'])
  // The task moved on with the conversation; it is not shown twice.
  assert.equal(c.run('first').tasks, undefined)
  assert.deepEqual(c.states('second'), ['b1:running'])

  await c.runner.stopTask('ws', second.key, 'b1')
  assert.deepEqual(c.states('second'), ['b1:stopped'])
  await until(() => !alive(first.pid), 'the process to leave once nothing runs')
  await until(() => !c.runner.hasActiveHost('claude-code'), 'its session to be let go')
})

test('Claude speaking by itself when a command ends is a turn of its own', { timeout: 30000 }, async t => {
  const c = claude(t)
  const woken = []
  c.runner.onWake = async last => { woken.push(last); await c.send('wake', { wake: true }) }
  await c.send('first')
  await c.settled('first')
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  const wake = await c.settled('wake')
  assert.equal(wake.state, 'completed')
  assert.deepEqual(c.said('wake'), ['the build passed'])
  assert.deepEqual(c.said('first'), ['heard first after'])
  assert.deepEqual(woken[0].tasks.map(task => task.state), ['completed'])
  assert.deepEqual(c.states('first'), ['b1:completed'])
  assert.deepEqual(c.ended, ['first:completed', 'wake:completed'])
})

test('a reply that starts another command when one ends leaves a session the next message still reaches', { timeout: 30000 }, async t => {
  const c = claude(t)
  c.runner.onWake = async () => { await c.send('wake', { wake: true }) }
  await c.send('chain')
  const first = await c.settled('chain')
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  await c.settled('wake')
  assert.deepEqual(c.states('wake'), ['b2:running'])
  await c.send('second')
  const second = await c.settled('second')
  assert.equal(second.state, 'completed')
  assert.equal(second.pid, first.pid)
  assert.deepEqual(c.states('second'), ['b2:running'])
})

test('a message waiting for a session that is closing can be stopped, and one to a closed session with work left is refused', { timeout: 40000 }, async t => {
  const c = claude(t)
  await c.send('linger')
  const first = await c.settled('linger')
  await until(() => c.states('linger')[0] === 'b1:completed', 'its task to end')
  const held = c.runner.held.get(first.key)
  held.sdk.close()
  const waiting = c.send('second')
  await until(() => c.run('second')?.state === 'starting', 'the message to wait')
  await c.runner.stop('ws', c.run('second').key)
  assert.equal((await waiting).state, 'stopped')

  held.tasks.start({ id: 'late', kind: 'command', title: 'wait', stop: 'task' })
  const refused = await c.send('third')
  assert.equal(refused.state, 'launch-failed')
  assert.match(refused.detail, /takes no message until its background work ends/)
  // Its Stop ends the process, which hears nothing else.
  await c.runner.stopTask('ws', first.key, 'late')
  assert.equal(alive(first.pid), false)
})

test('a closed session with nothing left to do that does not leave is ended, and the message waiting for it goes', { timeout: 40000 }, async t => {
  const c = claude(t)
  await c.send('linger')
  const first = await c.settled('linger')
  const held = c.runner.held.get(first.key)
  await until(() => held.closing, 'the session to be closed')
  await c.send('second')
  const second = await c.settled('second')
  assert.equal(second.state, 'completed')
  assert.notEqual(second.pid, first.pid)
  assert.equal(alive(first.pid), false)
})

test('Stop ends a Claude reply and leaves its command running; stopping everything does not', { timeout: 30000 }, async t => {
  const c = claude(t)
  const run = await c.send('hang')
  await until(() => c.run('hang').tasks?.length, 'the task')
  await c.runner.stop('ws', run.key)
  assert.equal(c.run('hang').state, 'stopped')
  assert.deepEqual(c.states('hang'), ['b1:running'])
  const pid = Number(fs.readFileSync(path.join(c.root, 'pid'), 'utf8'))
  assert.equal(alive(pid), true)
  await c.runner.stopAll()
  assert.deepEqual(c.states('hang'), ['b1:stopped'])
  assert.equal(alive(pid), false)
})

test('a message whose settings the open session cannot take is refused, and nothing is stopped for it', { timeout: 30000 }, async t => {
  const c = claude(t)
  await c.send('first', { readOnly: true })
  await c.settled('first')
  const refused = await c.send('second')
  assert.equal(refused.state, 'launch-failed')
  assert.match(refused.detail, /Claude Code CLI is still running background tasks under its earlier settings/)
  assert.deepEqual(c.states('first'), ['b1:running'])
})

test('a team task stays one turn until everything it started is done', { timeout: 30000 }, async t => {
  const c = claude(t)
  await c.send('first', { team: { sessionId: 's', taskId: 't' } })
  await until(() => c.said('first').length, 'its first reply')
  await pause(200)
  assert.equal(c.run('first').state, 'running')
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  await c.settled('first')
  assert.deepEqual(c.said('first'), ['heard first after', 'the build passed'])
})

test('tasks an earlier Ambio was cut off from read as stopped', { timeout: 30000 }, async t => {
  const c = claude(t)
  await c.send('first')
  const first = await c.settled('first')
  await until(() => c.run('first').processIdentity, 'the process identity')
  const later = new DeliveryRunner(path.join(c.root, 'runs'), testSpawn, async () => {})
  assert.deepEqual(later.list('ws')[0].tasks.map(task => task.state), ['stopped'])
  await later.recoverTasks()
  await until(() => !alive(first.pid), 'the leftover process to be stopped')
})

test('Claude tasks: the whole list each time, how each ended, and its own housekeeping left out', () => {
  const tasks = new TaskTracker()
  const system = (subtype, rest) => readClaudeTasks(tasks, { type: 'system', subtype, ...rest })
  system('background_tasks_changed', { tasks: [{ task_id: 'a', task_type: 'local_agent', description: 'Explore' }, { task_id: 'b', task_type: 'local_bash', description: 'npm test' }, { task_id: 'c', ambient: true, task_type: 'x', description: 'hidden' }] })
  system('task_progress', { task_id: 'a', last_tool_name: 'Grep' })
  system('background_tasks_changed', { tasks: [{ task_id: 'a', task_type: 'local_agent', description: 'Explore' }] })
  system('task_notification', { task_id: 'b', status: 'failed', summary: 'exit 1' })
  assert.deepEqual(tasks.all().map(({ id, kind, state, detail }) => [id, kind, state, detail]), [['a', 'agent', 'running', 'Grep'], ['b', 'command', 'failed', 'exit 1']])
})

// ─── ACP: Antigravity's shape. It holds its prompt open while a command runs. ─
const AGY = `
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const update = update => send({ method: 'session/update', params: { sessionId: 'session', update } })
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
let held, running = false
const release = () => { if (held === undefined) return; send({ id: held, result: { stopReason: 'end_turn' } }); held = undefined }
process.stdin.on('end', () => process.exit(0))
setInterval(() => {
  if (!running || !require('node:fs').existsSync('finish')) return
  running = false
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'all green' } }] })
  say('It finished.'); setTimeout(release, 50)
}, 20)
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  if (method === 'session/new' || method === 'session/load') return send({ id, result: { sessionId: 'session' } })
  if (method !== 'session/prompt') return
  release()
  const text = params.prompt[0].text
  if (text !== 'first') { say('heard ' + text); return send({ id, result: { stopReason: 'end_turn' } }) }
  running = true; held = id
  update({ sessionUpdate: 'tool_call', toolCallId: 'cmd', kind: 'execute', title: 'npm test', status: 'in_progress' })
  say('Started the tests.')
})`
const agy = t => conversation(t, 'antigravity-cli', AGY, () => ({ args: [], driver: agentDriver('antigravity-cli'), transport: 'acp', acp: { mcpServers: [] } }))

test('an ACP prompt held open only by a command is a finished reply; the next prompt and the command\'s end each get their turn', { timeout: 60000 }, async t => {
  const c = agy(t)
  c.runner.onWake = () => c.send('wake', { wake: true })
  await c.send('first')
  const first = await c.settled('first')
  assert.deepEqual(c.said('first'), ['Started the tests.'])
  assert.deepEqual(first.tasks.map(({ title, state, stop }) => [title, state, stop]), [['npm test', 'running', 'session']])
  await c.send('second')
  const second = await c.settled('second')
  assert.equal(second.pid, first.pid)
  assert.deepEqual(c.said('second'), ['heard second'])
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  const wake = await c.settled('wake')
  assert.deepEqual(c.said('wake'), ['It finished.'])
  assert.deepEqual(c.states('second'), ['cmd:completed'])
  // The step that started it is settled where it was started.
  const step = c.runner.events('ws', first.key).find(event => event.id === 'cmd')
  assert.deepEqual([step.status, step.output], ['completed', 'all green'])
  assert.equal(c.runner.events('ws', wake.key).some(event => event.id === 'cmd'), false)
})

test('stopping work an ACP agent cannot stop by itself ends its process', { timeout: 60000 }, async t => {
  const c = agy(t)
  await c.send('first')
  const first = await c.settled('first')
  await c.runner.stopTask('ws', first.key, 'cmd')
  assert.equal(alive(first.pid), false)
  assert.deepEqual(c.states('first'), ['cmd:stopped'])
  // The conversation goes on in a new process.
  const next = await c.send('second')
  assert.notEqual(next.pid, first.pid)
  assert.equal((await c.settled('second')).state, 'completed')
})

// ─── Copilot: a step that started background work reads "completed", and events say the rest (1.0.129) ───
const COPILOT = `
const fs = require('node:fs')
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const meta = agentId => agentId ? { _meta: { 'github.com/copilot': { agentId } } } : {}
const update = (update, agentId) => send({ method: 'session/update', params: { sessionId: 'session', update: { ...update, ...meta(agentId) } } })
const say = (text, agentId) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, agentId)
const event = (type, data = {}, agentId) => send({ method: 'github.com/copilot/sessionEvent', params: { sessionId: 'session', type, data, ...(agentId ? { agentId } : {}) } })
const call = (toolCallId, kind, title, rawInput, agentId) => update({ sessionUpdate: 'tool_call', toolCallId, kind, title, status: 'pending', rawInput }, agentId)
const done = (toolCallId, content, shell, agentId) => update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: content } }], rawOutput: { content, ...shell } }, agentId)
const shell = (id, detached) => { call(id, 'execute', 'npm test', { command: 'npm test' }); done(id, '<command started in ' + (detached ? 'detached ' : '') + 'background with shellId: 0>', { structuredContent: { shellId: '0' } }) }
let held
const answer = stopReason => { if (held !== undefined) send({ id: held, result: { stopReason } }); held = undefined }
const when = (file, then) => { const timer = setInterval(() => { if (fs.existsSync(file)) { clearInterval(timer); then() } }, 20) }
const idle = () => { event('session.idle'); answer('end_turn') }
process.stdin.on('end', () => process.exit(0))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') { fs.writeFileSync('events', String(params.clientCapabilities._meta['github.com/copilot'].events)); return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) }
  if (method === 'session/new' || method === 'session/load') return send({ id, result: { sessionId: 'session' } })
  if (method !== 'session/prompt') return
  answer('cancelled')
  held = id
  const text = params.prompt[0].text
  event('assistant.turn_start')
  if (text === 'agent') {
    call('task', 'other', 'Look around', { mode: 'background' })
    event('subagent.started', { toolCallId: 'task', agentDescription: 'Look around' }, 'a1')
    done('task', 'Agent started in background')
    call('early', 'read', 'Viewing a.txt', { path: 'a.txt' }, 'a1')
    update({ sessionUpdate: 'usage_update', used: 9000, size: 100000 }); update({ sessionUpdate: 'usage_update', used: 50, size: 100000 }, 'a1')
    say('LAUN'); say('PEAR', 'a1'); say('CHED')
    event('assistant.idle')
    when('more', () => {
      done('early', 'one', {}, 'a1')
      call('late', 'execute', 'echo KIWI', { command: 'echo KIWI' }, 'a1')
      done('late', 'KIWI', { structuredContent: { shellId: '0' }, contents: [{ type: 'shell_exit', shellId: '0', exitCode: 0 }] }, 'a1')
      say('PLUM', 'a1')
    })
    when('finish', () => {
      event('subagent.completed', { toolCallId: 'task' }, 'a1')
      event('assistant.turn_start'); call('write', 'edit', 'write_agent', { agent_id: 'a1', message: 'Look again' }); done('write', 'Message delivered')
      event('assistant.turn_start', {}, 'a1'); say('It looks again.'); event('assistant.idle')
    })
    when('again', () => { event('system.notification', { kind: { type: 'agent_idle', agentId: 'a1' } }); say('It looked.'); event('assistant.idle'); idle() })
    return
  }
  if (text === 'first') {
    shell('cmd')
    say('Started the tests.'); event('assistant.idle')
    when('finish', () => {
      event('system.notification', { kind: { type: 'shell_completed', shellId: '0', exitCode: 1 } })
      call('read', 'read', 'Reading shell output', { shellId: '0' }); done('read', 'red', { contents: [{ type: 'shell_exit', shellId: '0', exitCode: 1 }] , structuredContent: { shellId: '0' } })
      event('assistant.turn_start'); say('They failed.'); event('assistant.idle'); idle()
    })
    return
  }
  if (text === 'stopped') { shell('cmd'); call('stop', 'execute', 'Stopping shell session', { shellId: '0' }); done('stop', '<command with id: 0 stopped>', { structuredContent: { shellId: '0' } }) }
  if (text === 'detached') shell('cmd', true)
  say('heard ' + text); event('assistant.idle')
  // A prompt sent while the command runs is held open for it too.
  if (fs.existsSync('hold')) return
  idle()
})`
const copilot = t => conversation(t, 'copilot-cli', COPILOT, () => ({ args: [], driver: { ...agentDriver('copilot-cli'), acp: true }, transport: 'acp', acp: { mcpServers: [] } }))

test('a Copilot reply ends at its own idle event while its command runs, and so does the next one', { timeout: 60000 }, async t => {
  const c = copilot(t)
  c.runner.onWake = () => c.send('wake', { wake: true })
  fs.writeFileSync(path.join(c.root, 'hold'), '')
  await c.send('first')
  const first = await c.settled('first')
  assert.match(fs.readFileSync(path.join(c.root, 'events'), 'utf8'), /assistant\.idle/)
  assert.equal(first.state, 'completed')
  assert.deepEqual(c.said('first'), ['Started the tests.'])
  assert.deepEqual(first.tasks.map(({ id, kind, title, state, stop, step }) => [id, kind, title, state, stop, step]), [['cmd', 'command', 'npm test', 'running', 'session', 'cmd']])
  await c.send('second')
  assert.equal((await c.settled('second')).pid, first.pid)
  assert.deepEqual(c.said('second'), ['heard second'])
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  assert.equal((await c.settled('wake')).state, 'completed')
  assert.deepEqual(c.said('wake'), ['They failed.'])
  assert.deepEqual(c.states('second'), ['cmd:failed'])
})

test('what a Copilot subagent says stays out of the reply, and its steps after the reply are its task\'s progress', { timeout: 60000 }, async t => {
  const c = copilot(t)
  let wakes = 0
  c.runner.onWake = () => c.send(`wake${++wakes}`, { wake: true })
  await c.send('agent')
  const first = await c.settled('agent')
  assert.deepEqual(c.said('agent'), ['LAUNCHED'])
  assert.equal(first.context.used, 9000)
  assert.deepEqual(first.tasks.map(({ id, kind, title, state }) => [id, kind, title, state]), [['task', 'agent', 'Look around', 'running']])
  fs.writeFileSync(path.join(c.root, 'more'), '')
  await until(() => c.run('agent').tasks[0].detail === 'echo KIWI', 'the subagent\'s progress')
  await pause(300)
  assert.equal(wakes, 0)
  const steps = c.runner.events('ws', first.key).filter(event => event.kind === 'tool').map(event => [event.id, event.status])
  assert.deepEqual(steps, [['task', 'completed'], ['early', 'completed']])
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  // Asked again, the same subagent is a task again, though Copilot does not announce it.
  await c.settled('wake1')
  assert.deepEqual(c.said('wake1'), ['It looks again.'])
  assert.deepEqual(c.states('agent'), ['task:completed'])
  assert.deepEqual(c.run('wake1').tasks.map(({ id, title, state }) => [id, title, state]), [['write', 'Look around', 'running']])
  fs.writeFileSync(path.join(c.root, 'again'), '')
  await c.settled('wake2')
  assert.deepEqual(c.said('wake2'), ['It looked.'])
  assert.deepEqual(c.states('wake1'), ['write:completed'])
})

test('a Copilot command that was stopped, or runs apart from Copilot, leaves nothing to wait for', { timeout: 60000 }, async t => {
  for (const prompt of ['stopped', 'detached']) {
    const c = copilot(t)
    await c.send(prompt)
    const run = await c.settled(prompt)
    assert.equal(run.state, 'completed')
    assert.equal((run.tasks ?? []).some(task => task.state === 'running'), false)
    await until(() => !alive(run.pid), 'Copilot to leave')
  }
})

test('a Copilot that is idle and never answers is taken at its word after a while, not before', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const lines = []
  const client = new AcpClient({ cwd: process.cwd(), prompt: 'hello', readOnly: false, mcpServers: [], copilot: true, tasks: new TaskTracker(), send: line => lines.push(JSON.parse(line)), onSession() {}, onEvent() {} })
  const turn = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  const reply = async result => { client.receive(JSON.stringify({ jsonrpc: '2.0', id: lines.at(-1).id, result })); await turn() }
  const event = type => client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'github.com/copilot/sessionEvent', params: { sessionId: 'session', type, data: {} } }))
  let outcome
  client.run().then(value => { outcome = value })
  await reply({ protocolVersion: 1, agentCapabilities: {} })
  await reply({ sessionId: 'session' })
  assert.equal(lines.at(-1).method, 'session/prompt')
  event('assistant.idle')
  t.mock.timers.tick(14000); await turn()
  assert.equal(outcome, undefined)
  // Thinking again, it is not idle.
  event('assistant.turn_start')
  t.mock.timers.tick(60000); await turn()
  assert.equal(outcome, undefined)
  event('assistant.idle')
  t.mock.timers.tick(15000); await turn()
  assert.equal(outcome.stopReason, 'end_turn')
  client.close()
})

// ─── A one-shot CLI whose process outlives its reply ─────────────────────────
test('a one-shot CLI that stays for background work ends its reply, takes no message until then, and speaks again after', { timeout: 60000 }, async t => {
  const c = conversation(t, 'cursor-cli', `
    const out = message => console.log(JSON.stringify({ session_id: 'session', ...message }))
    const say = text => { out({ type: 'assistant', message: { content: [{ type: 'text', text }] } }); out({ type: 'result', is_error: false }) }
    out({ type: 'tool_call', subtype: 'started', call_id: 'cmd', tool_call: { shellToolCall: { args: { command: 'npm test' } } } })
    say('Started the tests.')
    const timer = setInterval(() => { if (!require('node:fs').existsSync('finish')) return; clearInterval(timer); say('They passed.') }, 20)`,
  () => ({ args: [], stdin: undefined }))
  c.runner.onWake = () => c.send('wake', { wake: true })
  await c.send('first')
  const first = await c.settled('first')
  assert.equal(first.tasksHold, true)
  assert.deepEqual(first.tasks.map(task => [task.title, task.state]), [['npm test', 'running']])
  const refused = await c.send('second')
  assert.match(refused.detail, /takes no message until its background work ends/)
  fs.writeFileSync(path.join(c.root, 'finish'), '')
  assert.equal((await c.settled('wake')).state, 'completed')
  assert.deepEqual(c.said('wake'), ['They passed.'])
  assert.equal(c.run('first').tasksHold, undefined)
})

// ─── Codex ───────────────────────────────────────────────────────────────────
const CODEX = `
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
const notify = (method, params) => send({ method, params: { threadId: 'session', ...params } })
let terminals = [], turns = 0
const command = (status, rest = {}) => ({ id: 'cmd', type: 'commandExecution', command: 'npm run dev', status, ...rest })
process.stdin.on('end', () => process.exit(0))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') return send({ id, result: { userAgent: 'codex/0.171.0' } })
  if (method === 'thread/start' || method === 'thread/resume') return send({ id, result: { thread: { id: 'session' } } })
  if (method === 'thread/backgroundTerminals/list') return send({ id, result: { data: terminals, nextCursor: null } })
  if (method === 'thread/backgroundTerminals/terminate') {
    terminals = []; send({ id, result: { terminated: true } })
    return notify('item/completed', { turnId: 't1', item: command('failed', { exitCode: 1, aggregatedOutput: 'ready on 5173' }) })
  }
  if (method !== 'turn/start') return
  const turnId = 't' + ++turns
  send({ id, result: { turn: { id: turnId } } })
  notify('turn/started', { turn: { id: turnId } })
  if (turns === 1) { terminals = [{ itemId: 'cmd', processId: '7', command: 'npm run dev' }]; notify('item/started', { turnId, item: command('inProgress') }) }
  notify('item/completed', { turnId, item: { id: 'say' + turns, type: 'agentMessage', text: 'heard ' + params.input[0].text + ' ' + (params.sandboxPolicy ? params.sandboxPolicy.type + ' ' + params.model : 'fresh') } })
  notify('turn/completed', { turnId, turn: { id: turnId, status: 'completed' } })
  if (turns === 1) notify('item/commandExecution/outputDelta', { turnId, itemId: 'cmd', delta: 'ready on 5173' })
})`

test('a Codex terminal outlives its turn, the next turn keeps its own settings, and its Stop settles the first turn\'s step', { timeout: 30000 }, async t => {
  const c = conversation(t, 'codex', CODEX, () => ({ args: [], codexTransport: 'app-server', codex: { approval: 'never' } }))
  await c.send('first')
  const first = await c.settled('first')
  assert.deepEqual(first.tasks.map(({ id, title, stop, state }) => [id, title, stop, state]), [['cmd', 'npm run dev', 'task', 'running']])
  await pause(50)
  assert.equal(await c.runner.taskOutput('ws', first.key, 'cmd'), 'ready on 5173')
  await c.send('second', { codex: { approval: 'never', model: 'gpt' } })
  const second = await c.settled('second')
  assert.equal(second.pid, first.pid)
  assert.deepEqual(c.said('second'), ['heard second dangerFullAccess gpt'])
  await c.runner.stopTask('ws', second.key, 'cmd')
  assert.deepEqual(c.states('second'), ['cmd:stopped'])
  const step = await until(() => c.runner.events('ws', first.key).find(event => event.id === 'codex:cmd' && event.status === 'failed'), 'the step to settle')
  assert.equal(step.output, 'ready on 5173')
})

// A resume whose answer is one line of this many characters.
const LONG_RESUME = length => `
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('end', () => process.exit(0))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (method === 'initialize') return send({ id, result: { userAgent: 'codex/0.180.0' } })
  if (method === 'thread/resume') return send({ id, result: { thread: { id: 'session', turns: ['x'.repeat(${length})] } } })
  if (method !== 'turn/start') return
  send({ id, result: { turn: { id: 't1' } } })
  send({ method: 'item/completed', params: { threadId: 'session', turnId: 't1', item: { id: 'say', type: 'agentMessage', text: 'still here' } } })
  send({ method: 'turn/completed', params: { threadId: 'session', turnId: 't1', turn: { id: 't1', status: 'completed' } } })
})`
const resumed = () => ({ args: [], codexTransport: 'app-server', codex: { approval: 'never', resume: 'session' } })

test('a Codex answer of many megabytes on one line reaches its turn', { timeout: 30000 }, async t => {
  const c = conversation(t, 'codex', LONG_RESUME(8 * 1024 * 1024), resumed)
  await c.send('later')
  const run = await c.settled('later')
  assert.equal(run.state, 'completed', run.detail)
  assert.deepEqual(c.said('later'), ['still here'])
})

test('an answer too long to read ends the turn at once and says so', { timeout: 30000 }, async t => {
  const c = conversation(t, 'codex', LONG_RESUME(LINE_LIMIT), resumed)
  await c.send('later')
  const run = await c.settled('later')
  assert.equal(run.state, 'failed')
  assert.match(run.detail, /too large for Ambio to read/)
  assert.equal(c.runner.events('ws', run.key).filter(event => event.kind === 'error').length, 1)
})

test('Codex shows a command it moved on from as a task, and not two it started together', t => {
  const tasks = new TaskTracker()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const client = new CodexAppServer({ cwd: '.', prompt: '', readOnly: false, tasks, send: () => {}, onSession: () => {}, onEvent: () => {} })
  client.threadId = 'thread'; client.turnId = 'turn'; client.accepting = true
  const item = (method, value) => client.receive(JSON.stringify({ method, params: { threadId: 'thread', turnId: 'turn', item: value } }))
  item('item/started', { id: 'a', type: 'commandExecution', command: 'a' })
  item('item/started', { id: 'b', type: 'commandExecution', command: 'b' })
  assert.equal(tasks.running().length, 0)
  item('item/completed', { id: 'b', type: 'commandExecution', command: 'b', exitCode: 0 })
  t.mock.timers.tick(10000)
  item('item/started', { id: 'think', type: 'reasoning' })
  assert.deepEqual(tasks.running().map(task => task.title), ['a'])
})

// ─── Grok and Muse, by their published protocols ─────────────────────────────
test('Grok reports, stops and ends each of its tasks and subagents', async () => {
  const tasks = new TaskTracker(), sent = []
  const client = new AcpClient({ cwd: '.', prompt: '', readOnly: false, mcpServers: [], authentication: 'grok', tasks, onSession: () => {}, onEvent: () => {}, send: line => sent.push(JSON.parse(line)) })
  client.sessionId = 's'
  const notify = (method, update) => client.receive(JSON.stringify({ jsonrpc: '2.0', method, params: { sessionId: 's', update } }))
  notify('_x.ai/session_notification', { sessionUpdate: 'background_tasks', truncated: false, tasks: [{ task_id: 'a', command: 'sh -c x', display_command: 'npm run dev', status: 'running', started_at: '2026-12-19T10:00:00Z' }] })
  notify('_x.ai/session_notification', { sessionUpdate: 'subagent_spawned', subagent_id: 'g', child_session_id: 'g', subagent_type: 'explore', description: 'Find callers' })
  // A subagent is waited for until the reply goes on without it.
  assert.deepEqual(tasks.running().map(task => task.title), ['npm run dev'])
  await client.checkTasks()
  assert.deepEqual(tasks.running().map(task => [task.title, task.kind, task.stop]), [['npm run dev', 'command', 'task'], ['Find callers', 'agent', 'task']])
  assert.equal(tasks.get('a').startedAt, Date.parse('2026-12-19T10:00:00Z'))
  void client.stopTask('a').catch(() => {}); void client.stopTask('g').catch(() => {})
  assert.deepEqual(sent.map(({ method, params }) => [method, params.taskId ?? params.subagentId]), [['_x.ai/task/kill', 'a'], ['_x.ai/subagent/cancel', 'g']])
  notify('_x.ai/session_notification', { sessionUpdate: 'task_completed', will_wake: true, task_snapshot: { task_id: 'a', command: 'x', exit_code: 2, completed: true } })
  notify('_x.ai/session_notification', { sessionUpdate: 'subagent_finished', subagent_id: 'g', status: 'completed' })
  assert.deepEqual(tasks.all().map(task => task.state), ['failed', 'completed'])
  client.close()
})

test('Muse reports, lists and stops its tasks, and a turn it begins itself can be followed', async () => {
  const tasks = new TaskTracker(), sent = []
  const turn = { cwd: '.', prompt: '', readOnly: false, mcpServers: [], tasks, onSession: () => {}, onEvent: () => {} }
  const client = new MuseClient({ ...turn, send: line => {
    const message = JSON.parse(line); sent.push(message.method)
    if (message.method === 'task/list') queueMicrotask(() => client.receive(JSON.stringify({ id: message.id, result: { tasks: [{ taskId: 'a', command: 'npm run dev', kind: 'shell', status: 'inProgress' }] } })))
    if (message.method === 'task/stop') { assert.equal(message.params.taskId, 'a'); queueMicrotask(() => client.receive(JSON.stringify({ id: message.id, result: {} }))) }
  } })
  client.sessionId = 's'; client.turnId = 'one'
  const notify = (method, params) => client.receive(JSON.stringify({ method, params: { sessionId: 's', ...params } }))
  notify('item/updated', { item: { itemId: 'a', kind: 'toolCall', tool: 'bash', background: true, turnId: 'one', args: '{"command":"npm run dev"}' } })
  assert.deepEqual(tasks.running().map(task => [task.id, task.title]), [['a', 'npm run dev']])
  await client.checkTasks()
  await client.stopTask('a')
  notify('item/completed', { item: { itemId: 'a', kind: 'toolCall', tool: 'bash', turnId: 'one', status: 'cancelled' } })
  assert.deepEqual(tasks.all().map(task => task.state), ['stopped'])
  notify('turn/started', { turnId: 'two' })
  assert.equal(client.busy, true)
  const outcome = client.listen({ ...turn, send: () => {} })
  notify('turn/completed', { turnId: 'two', terminal: 'completed' })
  assert.deepEqual(await outcome, { stopReason: 'end_turn', resumed: true })
})

test('a wake note is told apart from what a person writes, and tasks from another device are checked', () => {
  assert.equal(isTaskWake(taskWakeNote(['npm test'])), true)
  assert.equal(isTaskWake('Did the background task finish?'), false)
  const task = { id: 'a', title: 'npm test', kind: 'command', state: 'running', stop: 'task', startedAt: 1 }
  assert.deepEqual(parseBackgroundTasks([task, { id: 'b' }, null, { ...task, state: 'odd' }]), [task])
  assert.deepEqual(parseBackgroundTasks(undefined), [])
})

test('a phone is sent the tasks with the step that started them in its own numbering', async () => {
  const { remoteTasks, turnItemId } = await import('../src/shared/remote/changes.ts')
  const first = 'a'.repeat(64), second = 'b'.repeat(64)
  const server = { id: 's', kind: 'command', title: 'npm run dev', state: 'running', stop: 'task', startedAt: 1, step: 'claude:use-s', origin: 'm1' }
  const tests = { id: 't', kind: 'command', title: 'npm test', state: 'completed', stop: 'task', startedAt: 1, endedAt: 5, step: 'claude:use-t', origin: 'm1' }
  // After a handover the running task sits on the later run, but its step is in the turn that started it.
  const runs = [{ key: first, messageId: 'm1', tasks: [tests] }, { key: second, messageId: 'm2', tasks: [server] }]
  const events = { [first]: [{ id: 'text-1' }, { id: 'claude:use-t' }, { id: 'claude:use-s' }], [second]: [{ id: 'other' }] }
  assert.deepEqual(remoteTasks(runs, key => events[key]), [{ ...server, step: turnItemId(first, 2) }])
  assert.deepEqual(remoteTasks(runs, key => events[key], true).map(task => [task.id, task.step]), [['t', turnItemId(first, 1)], ['s', turnItemId(first, 2)]])
  // A step the phone never saw is left out rather than guessed.
  const { step: _step, ...unknown } = server
  assert.deepEqual(remoteTasks([{ key: second, messageId: 'm2', tasks: [{ ...server, origin: 'm2' }] }], key => events[key]), [{ ...unknown, origin: 'm2' }])
})
