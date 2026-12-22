import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { AcpClient } from './acpClient.ts'
import { normalizeChatMessages } from './agentChat.ts'
import { DeliveryRunner } from './agentDelivery.ts'
import { agentDriver } from './agentDrivers.ts'
import { TodoTracker } from './agentTodos.ts'
import { CodexAppServer } from './codexAppServer.ts'
import { MuseClient } from './museClient.ts'
import { chatTodoTurns, currentTodos, parseAgentTodos, todoProgress, todoState } from '../src/shared/agentTodos.ts'

const states = list => list.items.map(item => `${item.id}:${item.text}:${item.state}`)
/** A tracker, and every list it told. */
function tracker(earlier) {
  const todos = new TodoTracker(earlier), told = []
  todos.changed = list => told.push(list)
  return { todos, told, last: () => told.at(-1) }
}

test('a step\'s status reads the same in every client\'s words', () => {
  assert.deepEqual(['in_progress', 'inProgress', 'TODO_STATUS_IN_PROGRESS'].map(todoState), ['active', 'active', 'active'])
  assert.deepEqual(['completed', 'TODO_STATUS_COMPLETED', 'cancelled', 'TODO_STATUS_CANCELLED'].map(todoState), ['done', 'done', 'dropped', 'dropped'])
  assert.deepEqual(['pending', 'TODO_STATUS_PENDING', undefined, 'something new'].map(todoState), ['pending', 'pending', 'pending', 'pending'])
})

test('progress leaves out dropped steps and names the step to come when none is under way', () => {
  const list = { items: [{ id: '1', text: 'a', state: 'done' }, { id: '2', text: 'b', state: 'dropped' }, { id: '3', text: 'c', state: 'pending' }] }
  assert.deepEqual(todoProgress(list), { done: 1, total: 2, finished: false, current: list.items[2] })
})

test('a finished list leaves with the next message; an unfinished one when a reply ends without touching it', () => {
  const open = { items: [{ id: '1', text: 'a', state: 'active' }] }, finished = { items: [{ id: '1', text: 'a', state: 'done' }] }
  const quiet = { working: false }, busy = { working: true }
  assert.equal(currentTodos([]), undefined)
  assert.equal(currentTodos([{ todos: finished, ...quiet }]), finished)
  assert.equal(currentTodos([{ todos: finished, ...quiet }, busy]), undefined)
  assert.equal(currentTodos([{ todos: open, ...quiet }]), open)
  assert.equal(currentTodos([{ todos: open, ...quiet }, busy]), open)
  assert.equal(currentTodos([{ todos: open, ...quiet }, quiet]), undefined)
  // Emptied by the agent, or every step dropped: nothing to show, and no older list comes back.
  assert.equal(currentTodos([{ todos: open, ...quiet }, { todos: { items: [] }, ...busy }]), undefined)
  assert.equal(currentTodos([{ todos: { items: [{ id: '1', text: 'a', state: 'dropped' }] }, ...busy }]), undefined)
})

test('a list from another device is checked before it is shown', () => {
  const list = { items: [{ id: '1', text: 'a', active: 'doing a', state: 'active' }], note: 'why' }
  assert.deepEqual(parseAgentTodos(JSON.parse(JSON.stringify(list))), list)
  assert.deepEqual(parseAgentTodos({ items: [null, 'x', { id: '2' }, list.items[0]] }).items, [list.items[0]])
  for (const value of [null, undefined, [], {}, { items: [] }]) assert.equal(parseAgentTodos(value), undefined)
})

// ─── Claude Code ─────────────────────────────────────────────────────────────
const use = (id, name, input, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id, detail, content = '', rest = {}) => ({ type: 'user', parent_tool_use_id: null, tool_use_result: detail, message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...rest }] } })

test('Claude\'s TodoWrite replaces the list once it is taken; a refused or a subagent\'s one does not', () => {
  const { todos, told, last } = tracker()
  const write = [{ content: 'Read', status: 'completed', activeForm: 'Reading' }, { content: 'Write', status: 'in_progress', activeForm: 'Writing' }]
  todos.readClaude(use('t1', 'TodoWrite', { todos: write }))
  assert.equal(told.length, 0)
  todos.readClaude(result('t1', {}))
  assert.deepEqual(states(last()), ['1:Read:done', '2:Write:active'])
  assert.equal(last().items[1].active, 'Writing')
  todos.readClaude(use('t2', 'TodoWrite', { todos: [] })); todos.readClaude(result('t2', undefined, 'refused', { is_error: true }))
  todos.readClaude(use('t3', 'TodoWrite', { todos: [] }, 'agent')); todos.readClaude(result('t3', {}))
  assert.equal(told.length, 1)
})

test('Claude\'s task tools build the list step by step, by the ids their results give', () => {
  const { todos, last } = tracker()
  todos.readClaude(use('a', 'TaskCreate', { subject: 'Read', activeForm: 'Reading' })); todos.readClaude(use('b', 'TaskCreate', { subject: 'Write' }))
  // Answers can come in another order; an older Claude says the id only in words.
  todos.readClaude(result('b', { task: { id: '8', subject: 'Write' } }))
  todos.readClaude(result('a', undefined, [{ type: 'text', text: 'Task #7 created successfully: Read' }]))
  todos.readClaude(use('c', 'TaskUpdate', { taskId: '7', status: 'in_progress' })); todos.readClaude(result('c', { success: true, taskId: '7' }))
  assert.deepEqual(states(last()), ['8:Write:pending', '7:Read:active'])
  todos.readClaude(use('d', 'TaskUpdate', { taskId: '8', status: 'completed' })); todos.readClaude(result('d', { success: false, taskId: '8' }))
  assert.equal(last().items[0].state, 'pending')
  // Its own whole list is the truth, and keeps the words for the step under way.
  todos.readClaude(use('e', 'TaskList', {})); todos.readClaude(result('e', { tasks: [{ id: '7', subject: 'Read', status: 'in_progress' }, { id: '8', subject: 'Write', status: 'completed' }] }))
  assert.deepEqual(states(last()), ['7:Read:active', '8:Write:done'])
  assert.equal(last().items[0].active, 'Reading')
  todos.readClaude(use('f', 'TaskUpdate', { taskId: '8', status: 'deleted' })); todos.readClaude(result('f', { success: true }))
  assert.deepEqual(states(last()), ['7:Read:active'])
})

test('a later turn goes on with an unfinished list and starts anew after a finished one', () => {
  const update = (todos, id, status) => { todos.readClaude(use('u', 'TaskUpdate', { taskId: id, status })); todos.readClaude(result('u', { success: true })) }
  const create = (todos, id, subject) => { todos.readClaude(use('n', 'TaskCreate', { subject })); todos.readClaude(result('n', { task: { id, subject } })) }
  const open = tracker({ items: [{ id: '1', text: 'a', state: 'done' }, { id: '2', text: 'b', state: 'active' }] })
  update(open.todos, '2', 'completed')
  assert.deepEqual(states(open.last()), ['1:a:done', '2:b:done'])
  open.todos.nextTurn(); create(open.todos, '3', 'c')
  assert.deepEqual(states(open.last()), ['3:c:pending'])
})

// ─── The protocols ───────────────────────────────────────────────────────────
const quietTurn = todos => ({ cwd: '.', prompt: '', readOnly: false, mcpServers: [], todos, onSession: () => {}, onEvent: () => {}, send: () => {} })

test('Codex sends its steps and why it changed them; another thread\'s are not this one\'s', () => {
  const { todos, told, last } = tracker()
  const client = new CodexAppServer(quietTurn(todos))
  client.threadId = 'thread'; client.turnId = 'turn'; client.accepting = true
  const plan = (threadId, explanation) => client.receive(JSON.stringify({ method: 'turn/plan/updated', params: { threadId, turnId: 'turn', explanation, plan: [{ step: 'Find it', status: 'completed' }, { step: 'Fix it', status: 'inProgress' }] } }))
  plan('thread', 'It is in the client.'); plan('subagent', null)
  assert.equal(told.length, 1)
  assert.deepEqual(states(last()), ['1:Find it:done', '2:Fix it:active'])
  assert.equal(last().note, 'It is in the client.')
  plan('thread', null)
  assert.equal(last().note, undefined)
})

test('an ACP agent\'s plan is its to-do list, but not while an old session is replayed', () => {
  const { todos, told, last } = tracker()
  const client = new AcpClient(quietTurn(todos))
  client.sessionId = 's'
  const plan = (sessionId = 's') => client.receive(JSON.stringify({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'plan', entries: [{ content: 'Find it', priority: 'high', status: 'in_progress' }] } } }))
  client.replaying = true; plan(); client.replaying = false; plan('other')
  assert.equal(told.length, 0)
  plan()
  assert.deepEqual(states(last()), ['1:Find it:active'])
})

test('Antigravity\'s update_steps is its list over both of its connections, and leaves no row', () => {
  const steps = [{ title: 'Read notes.txt', status: 'done' }, { title: 'Count its lines', status: 'in_progress' }]
  const { todos, told, last } = tracker(), events = []
  const client = new AcpClient({ ...quietTurn(todos), onEvent: event => events.push(event) })
  client.sessionId = 's'
  const update = rest => client.receive(JSON.stringify({ method: 'session/update', params: { sessionId: 's', update: { toolCallId: 'c', name: 'update_steps', kind: 'other', title: 'Run update_steps', rawInput: { steps }, ...rest } } }))
  update({ sessionUpdate: 'tool_call', status: 'in_progress' }); update({ sessionUpdate: 'tool_call_update', status: 'completed' })
  assert.deepEqual([told.length, events.length], [1, 0])
  assert.deepEqual(states(last()), ['1:Read notes.txt:done', '2:Count its lines:active'])
  const print = agentDriver('antigravity-cli').read(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 's', step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'update_steps', tool_info: { name: 'update_steps', parameters: { steps } } } }))
  assert.deepEqual(print, { sessionId: 's', events: [], todos: { items: steps } })
})

test('Muse replaces its list whole, and can empty it', () => {
  const { todos, last } = tracker()
  const client = new MuseClient(quietTurn(todos))
  client.sessionId = 's'
  const changed = items => client.receive(JSON.stringify({ method: 'session/todoListChanged', params: { sessionId: 's', items, revision: 1 } }))
  changed([{ text: 'Find it', activeForm: 'Finding it', status: 'inProgress' }, { text: 'Skip it', status: 'cancelled' }])
  assert.deepEqual(states(last()), ['1:Find it:active', '2:Skip it:dropped'])
  changed([])
  assert.deepEqual(last().items, [])
})

test('Cursor\'s to-do step gives the whole list, or only the steps that changed', () => {
  const read = tool_call => agentDriver('cursor-cli').read(JSON.stringify({ type: 'tool_call', subtype: 'completed', call_id: 'c', session_id: 's', tool_call })).todos
  const item = { id: 'a', content: 'Find it', status: 'TODO_STATUS_COMPLETED' }
  assert.deepEqual(read({ updateTodosToolCall: { args: { todos: [item], merge: true }, result: { success: {} } } }), { items: [item], merge: true })
  assert.deepEqual(read({ updateTodosToolCall: { args: { todos: [], merge: true }, result: { success: { todos: [item] } } } }), { items: [item] })
  // The list is the record of it; the transcript gets no row.
  assert.equal(read({ updateTodosToolCall: { args: { todos: [item] }, result: { error: 'no' } } }), undefined)
  assert.equal(read({ readToolCall: { args: { path: 'a' }, result: { success: {} } } }), undefined)
  const { todos, last } = tracker()
  todos.replace([{ ...item, status: 'TODO_STATUS_IN_PROGRESS' }, { id: 'b', content: 'Fix it' }]); todos.merge([item])
  assert.deepEqual(states(last()), ['a:Find it:done', 'b:Fix it:pending'])
})

test('Ambio chat\'s list is the one its latest turn wrote', () => {
  const write = (id, status, state = 'completed') => ({ id, type: 'tool', tool: 'todowrite', state: { status: state, input: { todos: [{ content: 'Find it', status, priority: 'high' }] } } })
  const messages = normalizeChatMessages([
    { info: { id: 'u1', role: 'user' }, parts: [{ id: 'p', type: 'text', text: 'go' }] },
    { info: { id: 'a1', role: 'assistant' }, parts: [write('t1', 'pending'), write('t2', 'in_progress'), write('t3', 'completed', 'error')] },
  ])
  assert.deepEqual(states(currentTodos(chatTodoTurns(messages, true))), ['1:Find it:active'])
  const next = [...messages, { id: 'u2', role: 'user', parts: [] }, { id: 'a2', role: 'assistant', parts: [] }]
  assert.ok(currentTodos(chatTodoTurns(next, true)))
  assert.equal(currentTodos(chatTodoTurns(next, false)), undefined)
})

// ─── Through the runner ──────────────────────────────────────────────────────
const CLAUDE = `
const out = message => console.log(JSON.stringify(message))
if (process.argv.includes('--version')) { console.log('2.1.322 (Claude Code)'); process.exit(0) }
if (process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS !== '1') process.exit(3)
const call = (id, name, input, detail) => {
  out({ type: 'assistant', session_id: 'session', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } })
  out({ type: 'user', session_id: 'session', parent_tool_use_id: null, tool_use_result: detail, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
}
process.stdin.on('end', () => process.exit(0))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') return out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] } } })
  if (message.type !== 'user') return
  if (message.message.content === 'first') { call('1', 'TaskCreate', { subject: 'Find it' }, { task: { id: '1' } }); call('2', 'TaskCreate', { subject: 'Fix it' }, { task: { id: '2' } }) }
  if (message.message.content === 'second') call('3', 'TaskUpdate', { taskId: '1', status: 'completed' }, { success: true })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
})`

test('a turn keeps the list it left, and a later process goes on with it', { timeout: 30000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-todos-'))
  const file = path.join(root, 'agent.cjs')
  fs.writeFileSync(file, CLAUDE)
  const runner = new DeliveryRunner(path.join(root, 'runs'), (command, args, options) => {
    const env = { ...options.env }; delete env.NODE_TEST_CONTEXT
    return spawn(command, args, { ...options, env })
  }, async () => {})
  t.after(async () => { await runner.stopAll(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const send = prompt => new Promise((resolve, reject) => {
    runner.start({
      workspaceId: 'ws', messageId: prompt, threadId: 'thread', hostId: 'claude-code', rootPath: root, revision: 'initial', prompt,
      launcher: { command: process.execPath, args: [file] }, driver: agentDriver('claude-code'), resumed: prompt !== 'first', sessionId: 'session',
      args: [], sdk: { prompt, options: { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true } }, ended: resolve,
    }).catch(reject)
  })
  const rows = id => runner.events('ws', runner.list('ws').find(run => run.messageId === id).key).filter(event => event.kind === 'tool')
  const left = id => runner.list('ws').find(run => run.messageId === id).todos
  await send('first')
  assert.deepEqual(states(left('first')), ['1:Find it:pending', '2:Fix it:pending'])
  assert.deepEqual(rows('first'), [])
  await send('second')
  assert.deepEqual(states(left('second')), ['1:Find it:done', '2:Fix it:pending'])
  await send('third')
  assert.equal(left('third'), undefined)
})
