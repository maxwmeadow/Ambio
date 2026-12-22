import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { DeliveryRunner, deliveryPlan, deliveryTargets, findDeliveryCli } from './agentDelivery.ts'
import { claudeOpening } from './claudeAgentSdk.ts'
import { agentDriver, codexSandbox, readClaudeMessage, thoughts } from './agentDrivers.ts'

const mcp = { command: 'C:\\Ambio Install\\archd.exe', args: ['mcp-run', 'runtime', 'entry'] }
const HOSTS = ['claude-code', 'codex', 'copilot-cli', 'cursor-cli', 'antigravity-cli', 'grok', 'muse']

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-drivers-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function testSpawn(command, args, options) {
  const env = { ...options.env }
  delete env.NODE_TEST_CONTEXT
  return spawn(command, args, { ...options, env })
}
async function settled(runner, workspace, key) {
  for (let i = 0; i < 400; i++) {
    const run = runner.list(workspace).find(item => item.key === key)
    if (run && ['completed', 'failed', 'stopped', 'launch-failed'].includes(run.state)) return run
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`run did not settle: ${JSON.stringify(runner.list(workspace))}`)
}

test('agents Ambio runs get every permission they offer; a read-only turn loses only file editing', () => {
  for (const host of HOSTS) {
    {
      const { args, sdk } = deliveryPlan(host, mcp, 'ws', 'Claim work order x', { readOnly: true })
      if (host === 'claude-code') {
        assert.equal(sdk.options.permissionMode, 'bypassPermissions')
        assert.deepEqual(sdk.options.disallowedTools, ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
        assert.deepEqual(sdk.options.allowedTools, ['mcp__ambio'])
      }
      // Commands run; the sandbox stops writes where Codex can start one.
      if (host === 'codex') assert.equal(args[args.indexOf('--sandbox') + 1], codexSandbox(true))
      if (host === 'copilot-cli') {
        assert.ok(args.includes('--allow-all-tools') && !args.includes('--yolo'))
        assert.equal(args[args.indexOf('--deny-tool') + 1], 'write')
      }
      if (host === 'cursor-cli') assert.equal(args[args.indexOf('--mode') + 1], 'plan')
      if (host === 'grok') assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only')
      if (host === 'muse') assert.deepEqual(args, ['serve'])
      if (host === 'antigravity-cli') assert.ok(args.includes('--dangerously-skip-permissions'))
    }
    const { args: build, sdk } = deliveryPlan(host, mcp, 'ws', 'Claim work order x', { readOnly: false })
    if (host === 'claude-code') {
      assert.equal(sdk.options.permissionMode, 'bypassPermissions')
      assert.equal(sdk.options.disallowedTools, undefined)
    }
    if (host === 'codex') assert.equal(build[build.indexOf('--sandbox') + 1], 'danger-full-access')
    if (host === 'copilot-cli') assert.ok(build.includes('--yolo') && !build.includes('--deny-tool'))
    if (host === 'cursor-cli') assert.ok(build.includes('--force'))
    if (host === 'grok') assert.equal(build[build.indexOf('--sandbox') + 1], 'off')
    if (host === 'muse') assert.deepEqual(build, ['serve'])
    if (host === 'antigravity-cli') assert.ok(build.includes('--dangerously-skip-permissions'))
  }
  // A continued Codex session is given the same sandbox.
  const resumed = deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: false, resume: 'thread-1' }).args
  assert.ok(resumed.includes('sandbox_mode="danger-full-access"'))
})

test('every destination the picker can show explains how to use it', async () => {
  const { DESTINATION_GUIDE } = await import('../src/shared/agentDelivery.ts')
  const { CLI_CLIENTS, CHAT_DELIVERY } = await import('../src/shared/agentDelivery.ts')
  // Only agents Ambio runs, and Ambio chat, are offered (DECISIONS 2026-11-16).
  for (const id of [...CLI_CLIENTS.map(client => client.id), CHAT_DELIVERY]) {
    assert.ok(DESTINATION_GUIDE[id]?.how.length && DESTINATION_GUIDE[id].can.length && DESTINATION_GUIDE[id].need.length, `no guide for ${id}`)
  }
  for (const id of ['copilot', 'cursor', 'claude-desktop', '@watching', '']) assert.equal(DESTINATION_GUIDE[id], undefined, id)
})

test('readiness is said in each kind of agent’s own terms', async () => {
  const { deliveryReadiness } = await import('../src/shared/agentDelivery.ts')
  const hosts = [
    { id: 'claude-code', label: 'Claude Code', route: 'run', available: true, detail: '' },
    { id: 'codex', label: 'Codex', route: 'run', available: false, detail: '' },
    { id: 'copilot', label: 'VS Code', route: 'open', available: true, detail: '' },
  ]
  const ready = (hostId, extra = {}) => deliveryReadiness({ hostId, hosts, ...extra })
  // A started agent needs nothing open, and no MCP connection, to be ready.
  assert.equal(ready('claude-code').tone, 'ready')
  assert.deepEqual([ready('codex').tone, ready('codex').fix], ['blocked', 'agents'])
  // An agent in another app is asked in that app; nothing here sends to it.
  assert.equal(ready('copilot', { toolSetup: 'configured' }).tone, 'blocked')
  assert.equal(ready('', { chat: { service: 'OpenAI', keyMissing: false } }).tone, 'ready')
  assert.equal(ready('', { chat: { service: 'OpenAI', keyMissing: true } }).fix, 'connections')
  for (const result of [ready('claude-code'), ready('copilot'), ready('', { chat: { service: 'OpenAI', keyMissing: false } })]) assert.doesNotMatch(result.text, /MCP/)
})

test('a later turn continues the host session where the host can, and names a new one where it lets Ambio', () => {
  const first = deliveryPlan('claude-code', mcp, 'ws', 'p')
  assert.match(first.sessionId, /^[0-9a-f-]{36}$/)
  assert.equal(first.sdk.options.sessionId, first.sessionId)
  assert.equal(first.sdk.options.extraArgs['replay-user-messages'], null)
  assert.deepEqual(first.args, [])
  const message = claudeOpening(first.sdk.prompt)
  assert.deepEqual([message.type, message.message.content], ['user', 'p'])
  assert.match(message.uuid, /^[0-9a-f-]{36}$/)
  const next = deliveryPlan('claude-code', mcp, 'ws', 'p', { resume: 'session-1' })
  assert.equal(next.sdk.options.resume, 'session-1')
  assert.equal(next.sdk.options.sessionId, undefined)

  const codex = deliveryPlan('codex', mcp, 'ws', 'p', { resume: 'thread-9', readOnly: true }).args
  assert.deepEqual(codex.slice(0, 3), ['exec', 'resume', 'thread-9'])
  // resume takes no --sandbox; the same sandbox goes in as configuration.
  assert.ok(!codex.includes('--sandbox'))
  assert.ok(codex.includes(`sandbox_mode="${codexSandbox(true)}"`))
  assert.equal(codex.at(-1), '-')
  assert.ok(deliveryPlan('cursor-cli', mcp, 'ws', 'p', { resume: 'chat-3' }).args.includes('--resume=chat-3'))

  // Copilot's print mode reports no session; its ACP server keeps one, so
  // that is how a turn is started, with print mode behind it.
  const acp = agentDriver('copilot-cli').acpArgs({ hostId: 'copilot-cli', mcp, workspaceId: 'ws', prompt: 'p', readOnly: false, messageId: 'turn-1' })
  assert.equal(acp[0], '--acp')
  // Its ACP server ignores MCP servers named in session/new, so Ambio's goes on the command line.
  const config = JSON.parse(acp[acp.indexOf('--additional-mcp-config') + 1])
  assert.equal(config.mcpServers.ambio.env.AMBIO_WORKSPACE_ID, 'ws')
  assert.equal(agentDriver('copilot-cli').resumable, true)
  assert.equal(deliveryPlan('copilot-cli', mcp, 'ws', 'p').stdin, undefined)
  assert.throws(() => deliveryPlan('cursor', mcp, 'ws', 'p'), /no direct/)
})

test('Claude Code tool calls become one item each, completed by their result (2.1.198 shapes)', () => {
  const claude = agentDriver('claude-code')
  const use = (block, parent = null) => readClaudeMessage({ type: 'assistant', parent_tool_use_id: parent, message: { content: [block] } }).events[0]
  const result = (content, extra = {}) => readClaudeMessage({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [content] }, ...extra }).events
  // A command: running, then its output and exit code; a failure reports "Exit code N".
  assert.deepEqual(use({ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'echo hi && exit 3' } }),
    { id: 'claude:b1', kind: 'tool', text: 'Bash · echo hi && exit 3', status: 'inProgress' })
  assert.deepEqual(result({ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'Exit code 3\nhi' }),
    [{ id: 'claude:b1', kind: 'tool', text: 'Bash · echo hi && exit 3', status: 'failed', output: 'hi', exitCode: 3 }])
  use({ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'ls' } })
  assert.deepEqual(result({ type: 'tool_result', tool_use_id: 'b2', content: [{ type: 'text', text: 'a.txt' }] })[0], { id: 'claude:b2', kind: 'tool', text: 'Bash · ls', status: 'completed', output: 'a.txt', exitCode: 0 })
  // An edit shows what it means to change, then the patch Claude applied.
  assert.match(use({ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'notes.txt', old_string: 'beta', new_string: 'gamma' } }).diff, /-beta\n\+gamma/)
  const edited = result({ type: 'tool_result', tool_use_id: 'e1', content: 'The file notes.txt has been updated successfully.' },
    { tool_use_result: { filePath: 'notes.txt', structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' alpha', '-beta', '+gamma'] }] } })[0]
  assert.equal(edited.status, 'completed'); assert.equal(edited.output, undefined)
  assert.equal(edited.diff, '--- notes.txt\n+++ notes.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma')
  // Reads report how they went, not the file; a refused tool is an error with its reason.
  use({ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a.ts' } })
  assert.deepEqual(result({ type: 'tool_result', tool_use_id: 'r1', content: '1\tconst a = 1' })[0], { id: 'claude:r1', kind: 'tool', text: 'Read · a.ts', status: 'completed', fileTargets: [{ path: 'a.ts', operation: 'read' }] })
  use({ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'b.ts', content: 'x' } })
  assert.deepEqual(result({ type: 'tool_result', tool_use_id: 'w1', is_error: true, content: 'Permission denied by the user' })[0],
    { id: 'claude:w1', kind: 'tool', text: 'Write · b.ts', status: 'failed', output: 'Permission denied by the user', fileTargets: [{ path: 'b.ts', operation: 'write' }] })
  // A subagent's tool is still marked as its; a result for an unknown call adds nothing.
  assert.equal(use({ type: 'tool_use', id: 's1', name: 'Grep', input: { pattern: 'x' } }, 'parent').text, 'Subagent · Grep · x')
  assert.deepEqual(result({ type: 'tool_result', tool_use_id: 'nobody', content: 'x' }), [])
  // The turn's usage, in the shape every agent reports: input counts cached and newly cached tokens.
  assert.deepEqual(claude.read(JSON.stringify({ type: 'result', is_error: false, result: 'Done.', usage: { input_tokens: 26, cache_creation_input_tokens: 52199, cache_read_input_tokens: 25244, output_tokens: 631 } })).usage,
    { inputTokens: 77469, cachedInputTokens: 25244, outputTokens: 631, reasoningOutputTokens: 0, totalTokens: 78100 })
})

test('Claude SDK runs at the chosen access level and mapping keeps its scoped MCP configuration', () => {
  const plan = access => deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: false, messageId: 'turn-1', access }).sdk.options
  assert.equal(plan('confirm').permissionMode, 'default')
  assert.equal(plan('edits').permissionMode, 'acceptEdits')
  assert.equal(plan('auto').permissionMode, 'auto')
  for (const access of ['full', undefined]) {
    assert.equal(plan(access).permissionMode, 'bypassPermissions')
    assert.equal(plan(access).allowDangerouslySkipPermissions, true)
  }
  assert.deepEqual(plan('confirm').allowedTools, ['mcp__ambio'])
  assert.equal(plan('confirm').strictMcpConfig, false)
  const mapped = deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: false, messageId: 'turn-7', access: 'confirm', mapping: { attempt: { id: 'a1' }, token: 't' } }).sdk.options
  assert.equal(mapped.strictMcpConfig, true)
  assert.equal(mapped.permissionMode, 'bypassPermissions')
  assert.equal(mapped.allowedTools, undefined)
  assert.equal(mapped.mcpServers.ambio.env.AMBIO_RUN_MESSAGE_ID, undefined)
  assert.deepEqual(agentDriver('claude-code').access, ['confirm', 'edits', 'auto', 'full'])
  assert.deepEqual(agentDriver('codex').access, ['confirm', 'auto', 'full'])
  assert.equal(agentDriver('copilot-cli').access, undefined)
  // Cursor's headless run accepts the workspace and Ambio's MCP server itself.
  const cursor = deliveryPlan('cursor-cli', mcp, 'ws', 'p', { readOnly: true }).args
  assert.ok(cursor.includes('--trust') && cursor.includes('--approve-mcps'))
})

test('each host\'s output is read for its session and for what the agent is doing', () => {
  const claude = agentDriver('claude-code')
  assert.deepEqual(claude.read(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' })), { sessionId: 's1', events: [] })
  assert.deepEqual(claude.read(JSON.stringify({ type: 'assistant', session_id: 's1', message: { content: [
    { type: 'text', text: 'Reading the worker.' },
    { type: 'tool_use', name: 'Read', input: { file_path: 'src/worker.ts' } },
    { type: 'tool_use', name: 'mcp__ambio__reply_to_canvas', input: {} },
  ] } })).events, [
    { kind: 'text', text: 'Reading the worker.' },
    { kind: 'tool', text: 'Read · src/worker.ts' },
    { kind: 'tool', text: 'Ambio · reply_to_canvas' },
  ])
  // A subagent's words stay in its transcript; what it does is shown as its.
  assert.deepEqual(claude.read(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'sub', message: { content: [
    { type: 'text', text: 'subagent' }, { type: 'tool_use', name: 'Grep', input: { pattern: 'retry' } },
  ] } })).events, [{ kind: 'tool', text: 'Subagent · Grep · retry' }])
  assert.equal(claude.read(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })).events[0].kind, 'error')
  // The result ends the turn; an echoed message is the agent taking it in.
  assert.equal(claude.read(JSON.stringify({ type: 'result', is_error: false, result: 'ok' })).ended, true)
  assert.equal(claude.read(JSON.stringify({ type: 'user', isReplay: true, uuid: 'm-1', message: { content: 'x' } })).delivered, 'm-1')
  assert.equal(claude.read(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } })).delivered, undefined)
  // Text and thinking as they are written, and pending tool_use starts before arguments finish.
  const delta = (text, parent = null) => JSON.stringify({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
  assert.equal(claude.read(delta('Look')).partial, 'Look')
  assert.equal(claude.read(delta('sub', 'tool-1')).partial, undefined)
  const thinkingStream = claude.read(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } } }))
  assert.equal(thinkingStream.partial, undefined)
  assert.equal(thinkingStream.partialThinking, 'x')
  const toolStart = claude.read(JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'stream-1', name: 'mcp__ambio__get_architecture' } } }))
  assert.deepEqual(toolStart.events, [{ id: 'claude:stream-1', kind: 'tool', text: 'Ambio · get_architecture', status: 'pending' }])
  assert.equal(readClaudeMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'stream-1', name: 'mcp__ambio__get_architecture', input: { scope: 'overview' } }] } }).events[0].status, 'inProgress')
  assert.equal(readClaudeMessage({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'stream-1', content: 'ok' }] } }).events[0].status, 'completed')
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p').sdk.options.includePartialMessages, true)
  assert.deepEqual(claude.read('not json').events, [])

  const codex = agentDriver('codex')
  assert.equal(codex.read(JSON.stringify({ type: 'thread.started', thread_id: 't1' })).sessionId, 't1')
  assert.deepEqual(codex.read(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done.' } })).events, [{ kind: 'text', text: 'Done.' }])
  assert.deepEqual(codex.read(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'go test ./...' } })).events, [{ kind: 'tool', text: 'Shell · go test ./...', status: 'inProgress' }])
  assert.deepEqual(codex.read(JSON.stringify({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'ambio', tool: 'get_inbox' } })).events, [{ kind: 'tool', text: 'Ambio · get_inbox' }])
  assert.equal(codex.read(JSON.stringify({ type: 'turn.failed', error: { message: 'quota' } })).events[0].text, 'quota')

  assert.deepEqual(agentDriver('copilot-cli').read('Working on it').events, [{ kind: 'text', text: 'Working on it' }])
  const cursor = agentDriver('cursor-cli')
  assert.deepEqual(cursor.read(JSON.stringify({ type: 'tool_call', subtype: 'started', session_id: 'c1', tool_call: { readToolCall: { args: { path: 'a.ts' } } } })),
    { sessionId: 'c1', events: [{ kind: 'tool', text: 'read · a.ts' }] })
})

test('Antigravity\'s own CLI runs in print mode with every permission granted, and continues its conversation', t => {
  const driver = agentDriver('antigravity-cli')
  const first = driver.plan({ hostId: 'antigravity-cli', readOnly: false, mcp, workspaceId: 'ws', prompt: 'Claim work order x' })
  // Its print mode cannot ask, so every permission is granted up front.
  assert.deepEqual(first.args, ['-p', 'Claim work order x', '--output-format', 'stream-json', '--print-timeout', '24h', '--dangerously-skip-permissions'])
  assert.equal(driver.resumable, true)
  assert.equal(first.stdin, undefined)
  const next = driver.plan({ hostId: 'antigravity-cli', readOnly: true, mcp, workspaceId: 'ws', prompt: 'p', resume: 'conv-1' })
  assert.deepEqual(next.args.slice(-2), ['--conversation', 'conv-1'])
  assert.ok(next.args.includes('--dangerously-skip-permissions'))
  assert.equal(driver.read(JSON.stringify({ type: 'init', conversation_id: 'conv-1' })).sessionId, 'conv-1')
  assert.deepEqual(driver.read(JSON.stringify({ type: 'step_update', step: { type: 'tool', status: 'started', tool: { name: 'read_file', args: { path: 'a.ts' } } } })).events, [{ kind: 'tool', text: 'read_file · a.ts' }])
  assert.deepEqual(driver.read(JSON.stringify({ type: 'step_update', step: { type: 'agent_response', text: 'Done.' } })).events, [{ kind: 'text', text: 'Done.' }])
  assert.deepEqual(driver.read(JSON.stringify({ type: 'step_update', step: { type: 'agent_response', delta: 'Do' } })).events, [])
  assert.equal(driver.read(JSON.stringify({ type: 'result', status: 'ERROR', error: 'authentication required' })).events[0].kind, 'error')
  assert.deepEqual(driver.read(JSON.stringify({ type: 'result', status: 'SUCCESS' })).events, [])

  const root = fixture(t)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy'), '', { mode: 0o755 })
  const offered = deliveryTargets([{ id: 'antigravity', label: 'Antigravity' }], { PATH: bin }, process.platform, root).find(target => target.id === 'antigravity-cli')
  assert.equal(offered?.route, 'run')
  assert.match(offered.detail, /started by Ambio/); assert.doesNotMatch(offered.detail, /Experimental/)
})

test('Antigravity 1.4 reports each step as it happens: tools when they start, text when it is done', () => {
  const driver = agentDriver('antigravity-cli')
  // Lines as agy 1.4.2 printed them.
  const conversation = '1c5cd41f-9b8f-46db-bbba-f1aa1f697898'
  const line = (event, payload) => JSON.stringify({ event, [event]: { conversation_id: conversation, ...payload } })
  assert.equal(driver.read(line('init', { cwd: 'C:\\proj' })).sessionId, conversation)
  assert.deepEqual(driver.read(line('step_update', { step_index: 0, state: 'DONE', step_type: 'user_input' })).events, [])
  assert.deepEqual(driver.read(line('step_update', { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'Get-ChildItem' } } })).events,
    [{ id: `agy:${conversation}:2`, kind: 'tool', text: 'run_command · Get-ChildItem', status: 'inProgress' }])
  assert.deepEqual(driver.read(line('step_update', { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command' })).events,
    [{ id: `agy:${conversation}:2`, kind: 'tool', text: 'run_command · Get-ChildItem', status: 'completed' }])
  // An MCP call names its server, tool and arguments the way agy 1.5 writes them.
  const mcpCall = (Arguments, ServerName = 'ambio') => line('step_update', { step_index: 5, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName, ToolName: 'edit_systems', Arguments } } })
  assert.deepEqual(driver.read(mcpCall({ op: 'abort_session', sessionId: 's' })).events, [{ id: `agy:${conversation}:5`, kind: 'tool', text: 'Ambio · edit_systems · abort_session', status: 'inProgress' }])
  assert.deepEqual(driver.read(mcpCall({ op: 'add_chunk', chunkId: 'chunk_1', systems: [] })).events, [{ id: `agy:${conversation}:5`, kind: 'tool', text: 'Ambio · edit_systems · add_chunk', status: 'inProgress' }])
  assert.deepEqual(driver.read(mcpCall({}, 'other')).events, [{ id: `agy:${conversation}:5`, kind: 'tool', text: 'edit_systems', status: 'inProgress' }])
  assert.deepEqual(driver.read(line('step_update', { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Files in the current dir' })).events, [])
  assert.deepEqual(driver.read(line('step_update', { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ectory.' })).events, [])
  assert.deepEqual(driver.read(line('step_update', { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '\n' })).events,
    [{ kind: 'text', text: 'Files in the current directory.' }])
  // A step of a kind Ambio does not know is still said, so a long wait is never silent.
  assert.deepEqual(driver.read(line('step_update', { step_index: 4, state: 'ACTIVE', step_type: 'background_task' })).events, [{ kind: 'tool', text: 'background task' }])
  assert.equal(driver.read(line('result', { status: 'ERROR', error: 'quota exceeded' })).events[0].text, 'quota exceeded')
  assert.deepEqual(driver.read(line('result', { status: 'SUCCESS', response: 'done' })).events, [])
  // An agy too old for stream-json says how to fix it.
  assert.match(driver.read('flag provided but not defined: -output-format').events[0].text, /agy update/)
})

test('a host that exits cleanly after being stopped from using Ambio is a failed turn that says how to fix it', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const driver = agentDriver('antigravity-cli')
  // What agy 1.0.16 prints, on its error output, before exiting 0.
  const refusal = 'jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied.'
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'turn-agy', hostId: 'antigravity-cli', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [] }, args: ['-e', `console.error(${JSON.stringify(refusal)})`], stdin: undefined,
    threadId: 'thread', readOnly: true, driver,
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'failed')
  assert.match(run.detail, /could not do this turn/)
  const [event] = runner.events('ws', run.key)
  assert.equal(event.kind, 'error')
  assert.match(event.text, /mcp\(ambio\/\*\).*permissions\.allow/)
  // Any other refusal ends the run too, and says which permission it was.
  assert.match(driver.readError('a tool required the "command" permission that headless mode cannot prompt for').events[0].text, /"command" permission/)
  // The project folder is named as the workspace, or its MCP config is never loaded.
  assert.deepEqual(deliveryPlan('antigravity-cli', mcp, 'ws', 'p', { cwd: '/proj' }).args, ['-p', 'p', '--output-format', 'stream-json', '--print-timeout', '24h', '--dangerously-skip-permissions', '--add-dir', '/proj'])
})

test('an npm-installed CLI is found by the entry its package declares, or the one it used to have', t => {
  const root = fixture(t)
  const npm = path.join(root, 'AppData', 'Roaming', 'npm', 'node_modules')
  // Copilot CLI 1.0.98 declares npm-loader.js, not the index.js it once had.
  const copilot = path.join(npm, '@github', 'copilot')
  fs.mkdirSync(copilot, { recursive: true })
  fs.writeFileSync(path.join(copilot, 'package.json'), JSON.stringify({ bin: { copilot: 'npm-loader.js' } }))
  fs.writeFileSync(path.join(copilot, 'npm-loader.js'), '')
  const env = { PATH: '', APPDATA: path.join(root, 'AppData', 'Roaming') }
  assert.deepEqual(findDeliveryCli('copilot-cli', env, 'win32', root, 'node.exe'), { command: 'node.exe', args: [path.join(copilot, 'npm-loader.js')], bundledNode: true })
  // A package without a manifest is still found at its old entry.
  const codex = path.join(npm, '@openai', 'codex', 'bin')
  fs.mkdirSync(codex, { recursive: true })
  fs.writeFileSync(path.join(codex, 'codex.js'), '')
  assert.deepEqual(findDeliveryCli('codex', env, 'win32', root, 'node.exe').args, [path.join(codex, 'codex.js')])
})

test('Cursor CLI stays listed when missing and becomes available when installed independently of the editor', t => {
  const root = fixture(t)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const env = { PATH: bin }
  const hosts = [{ id: 'cursor', label: 'Cursor' }, { id: 'codex', label: 'Codex' }]
  assert.equal(deliveryTargets(hosts, env, process.platform, root).find(target => target.id === 'cursor-cli').available, false)
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'cursor-agent.exe' : 'cursor-agent'), '', { mode: 0o755 })
  const offered = deliveryTargets(hosts, env, process.platform, root).find(target => target.id === 'cursor-cli')
  assert.equal(offered?.route, 'run')
  assert.match(offered.detail, /started by Ambio/); assert.doesNotMatch(offered.detail, /Experimental/)
  assert.equal(deliveryTargets([{ id: 'codex', label: 'Codex' }], env, process.platform, root).find(target => target.id === 'cursor-cli').available, true)
})

// A stand-in for a host CLI: prints the lines it is given, one a line, and
// exits with the given code.
const speak = (lines, code = 0, stderr = '') => ['-e', `for (const line of ${JSON.stringify(lines)}) console.log(line); ${stderr ? `console.error(${JSON.stringify(stderr)}); ` : ''}process.exit(${code})`]

test('a run records what the agent said and did, and remembers its session for the next turn', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const driver = agentDriver('claude-code')
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'host-session' }),
    JSON.stringify({ type: 'assistant', session_id: 'host-session', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Grep', input: { pattern: 'retry' } }] } }),
    JSON.stringify({ type: 'result', is_error: false, result: 'ok' }),
  ]
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'turn-1', hostId: 'claude-code', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [] }, args: speak(lines), stdin: 'p',
    threadId: 'thread', readOnly: true, driver, sessionId: 'named-by-ambio',
  })
  // The session Ambio named is usable before the host has said anything.
  assert.equal(runner.session('ws', 'thread', 'claude-code') !== undefined, true)
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'completed')
  assert.equal(run.sessionId, 'host-session')
  assert.equal(runner.session('ws', 'thread', 'claude-code'), 'host-session')
  assert.equal(runner.session('ws', 'another-thread', 'claude-code'), undefined)
  assert.equal(runner.session('ws', 'thread', 'codex'), undefined)
  assert.deepEqual(runner.events('ws', run.key).map(event => [event.kind, event.text]), [['text', 'Looking.'], ['tool', 'Grep · retry']])
  assert.deepEqual(runner.events('ws', run.key, 1).map(event => event.text), ['Grep · retry'])
  // Another project cannot read this run's activity.
  assert.deepEqual(runner.events('other', run.key), [])
  assert.deepEqual(runner.events('ws', '../escape'), [])
})

test('Claude streaming thinking, text, and pending tool starts settle cleanly into one item each', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const driver = agentDriver('claude-code')
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-stream' }),
    JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Checking ' } } }),
    JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Reading ' } } }),
    JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't1', name: 'Read' } } }),
    JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { content: [
      { type: 'thinking', thinking: '**Checking**\nReading the file.' },
      { type: 'text', text: 'Reading the file.' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'src/app.ts' } },
    ] } }),
    JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
    JSON.stringify({ type: 'result', is_error: false, result: 'Done.' }),
  ]
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'turn-stream', hostId: 'claude-code', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [] }, args: speak(lines), stdin: 'p',
    threadId: 'thread-stream', readOnly: true, driver, sessionId: 'named-by-ambio',
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'completed')
  assert.deepEqual(
    runner.events('ws', run.key).map(event => ({ kind: event.kind, text: event.text, status: event.status, live: event.live })),
    [
      { kind: 'thinking', text: 'Checking — Reading the file.', status: undefined, live: undefined },
      { kind: 'text', text: 'Reading the file.', status: undefined, live: undefined },
      { kind: 'tool', text: 'Read · src/app.ts', status: 'completed', live: undefined },
    ],
  )
})

const streamingHost = fileURLToPath(new URL('../tests/e2e/fixtures/claude-agent-sdk.cjs', import.meta.url))
async function said(runner, key, text) {
  for (let i = 0; i < 400; i++) {
    if (runner.events('ws', key).some(event => event.text === text)) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`never said ${text}: ${JSON.stringify(runner.events('ws', key))}`)
}
function streamingTurn(root, messageId, prompt = 'p') {
  const plan = deliveryPlan('claude-code', mcp, 'ws', prompt, { messageId })
  return {
    workspaceId: 'ws', messageId, hostId: 'claude-code', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [streamingHost] }, args: [], sdk: plan.sdk,
    threadId: 'thread', readOnly: false, driver: agentDriver('claude-code'), sessionId: plan.sessionId,
  }
}

test('a message sent while Claude Code works joins its turn, and the turn ends when the agent says so', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const started = await runner.start(streamingTurn(root, 'turn-steer'))
  await said(runner, started.key, 'heard p')
  // What it is still writing shows last as one live item, saved as it grows.
  await said(runner, started.key, 'Still writing')
  assert.equal(runner.list('ws').find(run => run.key === started.key).canSteer, true)
  const writing = runner.events('ws', started.key).at(-1)
  assert.equal(writing.live, true); assert.match(writing.id, /^live:/)
  // Resolves once the agent has taken it in, which is recorded in the turn.
  await runner.steer('ws', started.key, 'also check the tests')
  await said(runner, started.key, 'heard also check the tests')
  const events = runner.events('ws', started.key)
  assert.ok(events.some(event => event.kind === 'sent' && event.text === 'also check the tests'))
  // The live item was replaced in place by the whole message that followed it.
  assert.equal(events.find(event => event.id === writing.id).live, undefined)
  assert.equal(events.filter(event => event.live).length, events.at(-1).live ? 1 : 0)
  // The host leaves only because its stdin was closed when the turn ended.
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'completed')
  await assert.rejects(() => runner.steer('ws', started.key, 'too late'), /not accepting input/)
  await assert.rejects(() => runner.steer('other', started.key, 'x'), /not accepting input/)
  assert.match(fs.readFileSync(run.logPath, 'utf8'), /Sent into this turn: also check the tests/)
})

test('Stop asks Claude Code to end its turn, so it leaves on its own with its session intact', async t => {
  const root = fixture(t)
  const released = []
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn, async run => { released.push(run.messageId) })
  const started = await runner.start(streamingTurn(root, 'turn-stop'))
  await said(runner, started.key, 'heard p')
  assert.deepEqual(released, [])
  const asked = Date.now()
  await runner.stop('ws', started.key)
  // What the stopped turn still had waiting (a permission card, a question) is released, once.
  assert.deepEqual(released, ['turn-stop'])
  // Well inside the grace period after which it would have been ended.
  assert.ok(Date.now() - asked < 3000, `took ${Date.now() - asked}ms`)
  const run = runner.list('ws').find(item => item.key === started.key)
  assert.equal(run.state, 'stopped')
  assert.equal(run.sessionId, 'stream-session')
  // The interrupt was answered: the process was not killed mid-turn.
  assert.match(fs.readFileSync(run.logPath, 'utf8'), /"control_response"/)
  // Ending the stopped turn is not reported as an error of its own.
  assert.ok(!runner.events('ws', run.key).some(event => event.kind === 'error'))
})

test('a signed-out Claude run shows one sign-in action and does not retry a resumed prompt', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const text = 'Not logged in. Please run /login'
  const lines = [
    JSON.stringify({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text }] } }),
    JSON.stringify({ type: 'result', is_error: true, result: text }),
  ]
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'signed-out', hostId: 'claude-code', rootPath: root, revision: 'initial',
    launcher: { command: process.execPath, args: [] }, args: speak(lines, 1), stdin: 'p', prompt: 'p',
    driver: agentDriver('claude-code'), sessionId: 'prior-session', resumed: true,
    fresh: () => assert.fail('a signed-out run should wait for the user to resend'),
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'failed')
  assert.deepEqual(runner.events('ws', run.key).map(({ kind, text, signIn }) => ({ kind, text, signIn })), [
    { kind: 'error', text: 'Claude Code is not signed in.', signIn: 'claude-code' },
  ])
})

test('expired Claude OAuth login prompts sign-in, while invalid API key keeps its message', () => {
  const expired = readClaudeMessage({
    type: 'result',
    is_error: true,
    result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs.',
  })
  assert.deepEqual(expired.events, [
    { kind: 'error', text: 'Claude Code is not signed in.', signIn: 'claude-code' },
  ])

  const apiKey = readClaudeMessage({
    type: 'result',
    is_error: true,
    result: 'Invalid API key · Fix external API key',
  })
  assert.deepEqual(apiKey.events, [
    { kind: 'error', text: 'Invalid API key · Fix external API key' },
  ])
})

test('a session that cannot be continued starts the same turn fresh instead of failing it', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const driver = agentDriver('codex')
  let freshStarts = 0
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'turn-2', hostId: 'codex', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [] },
    // The continued session is refused: the host reports an error and exits.
    args: speak([JSON.stringify({ type: 'error', message: 'no such session' })], 1), stdin: 'p', threadId: 'thread', readOnly: false, driver, sessionId: 'gone', resumed: true,
    fresh: () => {
      freshStarts++
      return { args: speak([JSON.stringify({ type: 'thread.started', thread_id: 'new-thread' }), JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Built.' } })]), stdin: 'p' }
    },
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(freshStarts, 1)
  assert.equal(run.state, 'completed')
  assert.equal(run.resumed, false)
  assert.equal(run.sessionId, 'new-thread')
  assert.equal(runner.session('ws', 'thread', 'codex'), 'new-thread')
  assert.deepEqual(runner.events('ws', run.key).map(event => event.text), ['Built.'])
  assert.match(fs.readFileSync(run.logPath, 'utf8'), /could not be continued/)
})

test('a continued session that fails after it has spoken is a failed run, not a silent restart', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  let freshStarts = 0
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'turn-3', hostId: 'codex', rootPath: root, revision: 'initial', prompt: 'p',
    launcher: { command: process.execPath, args: [] },
    args: speak([JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Halfway.' } })], 1),
    stdin: 'p', threadId: 'thread', readOnly: false, driver: agentDriver('codex'), sessionId: 'live', resumed: true,
    fresh: () => { freshStarts++; return { args: speak([]) } },
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'failed')
  assert.equal(freshStarts, 0)
})

test('Codex reads in a read-only sandbox, except on Windows where that sandbox cannot start a shell', () => {
  assert.equal(codexSandbox(true, 'linux'), 'read-only')
  assert.equal(codexSandbox(true, 'darwin'), 'read-only')
  assert.equal(codexSandbox(true, 'win32'), 'danger-full-access')
  assert.equal(codexSandbox(false, 'linux'), 'danger-full-access')
})

test('Codex is asked for reasoning summaries and they reach the turn as thinking', () => {
  const codex = agentDriver('codex')
  assert.ok(deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: true }).args.includes('model_reasoning_summary="auto"'))
  const line = JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: '**Checking the map**\n\nSkill Execution already has both runtimes.' } })
  assert.deepEqual(codex.read(line).events, [{ kind: 'thinking', text: 'Checking the map — Skill Execution already has both runtimes.' }])
  // One item can carry several summary sections, some only a heading; each is its own thought.
  const several = JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: '**Splitting large leaves**\n\n**Grouping indexer files**\n**Grouping state files**\n\nThe store and\nits migrations.' } })
  assert.deepEqual(codex.read(several).events.map(event => event.text), ['Splitting large leaves', 'Grouping indexer files', 'Grouping state files — The store and its migrations.'])
})

test('each agent\'s reasoning reaches the turn as thinking, where the agent shows it', () => {
  const claude = agentDriver('claude-code')
  const said = claude.read(JSON.stringify({ type: 'assistant', session_id: 's', message: { content: [
    { type: 'thinking', thinking: 'The **map** already\nhas both runtimes.' },
    { type: 'thinking', thinking: '', signature: 'x' },
    { type: 'text', text: 'Both exist.' },
  ] } }))
  // A thinking block the model left empty says nothing.
  assert.deepEqual(said.events.map(event => [event.kind, event.text]), [['thinking', 'The map already has both runtimes.'], ['text', 'Both exist.']])

  const cursor = agentDriver('cursor-cli')
  assert.deepEqual(cursor.read(JSON.stringify({ type: 'thinking', subtype: 'delta', session_id: 'c', text: 'Looking at ' })).events, [])
  assert.deepEqual(cursor.read(JSON.stringify({ type: 'thinking', subtype: 'delta', session_id: 'c', text: 'the sheet.' })).events, [])
  assert.deepEqual(cursor.read(JSON.stringify({ type: 'thinking', subtype: 'completed', session_id: 'c' })).events, [{ kind: 'thinking', text: 'Looking at the sheet.' }])

  const antigravity = agentDriver('antigravity-cli')
  // agy 1.4 reports only a count of thinking tokens: nothing to show.
  assert.deepEqual(antigravity.read(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'a', step_type: 'agent_response', state: 'DONE', usage: { thinking_tokens: 771 } } })).events, [])
  assert.deepEqual(antigravity.read(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'a', step_type: 'agent_response', thinking: 'Planning the reply.' } })).events, [{ kind: 'thinking', text: 'Planning the reply.' }])
})


test('direct driver plans retain the finite mapping credential', () => {
  const mapping = { attempt: { id: 'map-only' }, token: 'scoped-token' }
  for (const host of ['claude-code', 'codex', 'copilot-cli']) {
    const plan = deliveryPlan(host, mcp, 'ws', 'Map only', { readOnly: true, messageId: 'request', mapping })
    const serialized = plan.sdk ? JSON.stringify(plan.sdk.options.mcpServers) : plan.args.join(' ')
    assert.match(serialized, /AMBIO_MAPPING_ATTEMPT/)
    assert.match(serialized, /map-only/)
    assert.match(serialized, /scoped-token/)
    assert.doesNotMatch(serialized, /AMBIO_RUN_MESSAGE_ID/)
  }
})

test('what an agent says and thinks reaches the conversation whole', () => {
  const claude = agentDriver('claude-code')
  const long = `${'Every word of this answer matters. '.repeat(80)}The end.`
  const said = claude.read(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `${long}\n\n- one\n- two` }] } }))
  // Long replies keep their last words and their markdown line breaks.
  assert.equal(said.events[0].text, `${long.trim()}\n\n- one\n- two`)
  // Long reasoning is not cut short; wrapped lines join, paragraphs stay apart.
  const reasoning = `${'I should read the store first. '.repeat(30)}\nthen its tests.\n\nNext, the migrations.`
  const [thought] = thoughts(reasoning)
  assert.match(thought, /then its tests\.\n\nNext, the migrations\.$/)
  assert.doesNotMatch(thought, /…/)
})

test("a command the person called runs first; when its turn ends, Ambio's request follows in the same session", async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const plan = deliveryPlan('claude-code', mcp, 'ws', 'handoff', { messageId: 'turn-command', command: { name: 'deploy', args: 'staging' } })
  const started = await runner.start({ ...streamingTurn(root, 'turn-command'), sdk: plan.sdk, sessionId: plan.sessionId })
  await said(runner, started.key, 'heard /deploy staging')
  // The command's turn ended; the request went next instead of the stream closing.
  await said(runner, started.key, 'heard handoff')
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'completed')
})

test('every agent Ambio runs gets Ambio tools beside Ambio, and a mapping turn does not', async () => {
  const { toolsServer } = await import('./agentDrivers.ts')
  const tools = { command: 'node', args: ['ambio-tools.mjs'] }
  const mapping = { attempt: { id: 'a1' }, token: 't' }
  const flag = (args, name) => JSON.parse(args[args.indexOf(name) + 1]).mcpServers
  // Claude Code
  assert.deepEqual(deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: true, cwd: '/proj', tools }).sdk.options.mcpServers['ambio-tools'],
    { command: 'node', args: ['ambio-tools.mjs', '--ambio-host=claude-code'], env: { AMBIO_TOOLS_CWD: '/proj' } })
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: false, tools, mapping }).sdk.options.mcpServers['ambio-tools'], undefined)
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: true }).sdk.options.mcpServers['ambio-tools'], undefined)
  // Codex exec and App Server, without Ambio's own auto-approval.
  const codex = deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: true, cwd: '/proj', tools }).args
  assert.ok(codex.includes('mcp_servers.ambio-tools.command="node"'))
  assert.ok(codex.includes('mcp_servers.ambio-tools.env.AMBIO_TOOLS_CWD="/proj"'))
  assert.ok(!codex.some(arg => arg.includes('ambio-tools.default_tools_approval_mode')))
  assert.ok(agentDriver('codex').appServerArgs({ hostId: 'codex', mcp, workspaceId: 'ws', prompt: 'p', readOnly: true, cwd: '/proj', tools }).includes('mcp_servers.ambio-tools.enabled=true'))
  assert.ok(!deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: false, tools, mapping }).args.join(' ').includes('ambio-tools'))
  // Copilot CLI, over ACP and in print mode.
  const copilot = agentDriver('copilot-cli').acpArgs({ hostId: 'copilot-cli', mcp, workspaceId: 'ws', prompt: 'p', readOnly: false, tools })
  assert.deepEqual(flag(copilot, '--additional-mcp-config')['ambio-tools'].tools, ['*'])
  assert.ok(flag(deliveryPlan('copilot-cli', mcp, 'ws', 'p', { tools }).args, '--additional-mcp-config')['ambio-tools'])
  // ACP and Muse agents (Antigravity, Grok, Windsurf's Devin, Muse) get it in their session from main.ts through toolsServer.
  assert.deepEqual(toolsServer({ tools, hostId: 'devin-cli', cwd: '/proj' }), { command: 'node', args: ['ambio-tools.mjs', '--ambio-host=devin-cli'], env: { AMBIO_TOOLS_CWD: '/proj' } })
  assert.equal(toolsServer({ tools, hostId: 'grok', cwd: '/proj', mapping }), undefined)
})
test('Copilot print mode reports tool calls in place and streams the final answer', () => {
  const driver = agentDriver('copilot-cli')
  const read = (type, data) => driver.read(JSON.stringify({ type, data }))
  const callId = 'copilot-print-test'
  const [started] = read('tool.execution_start', { toolCallId: callId, toolName: 'view', arguments: { path: 'first.txt' } }).events
  assert.equal(started.status, 'inProgress')
  assert.match(started.text, /first\.txt/)
  const [completed] = read('tool.execution_complete', { toolCallId: callId, success: true, result: { content: 'alder\n' } }).events
  assert.equal(completed.id, started.id)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.output, 'alder')
  assert.equal(read('assistant.message_delta', { deltaContent: 'alder' }).partial, 'alder')
  assert.deepEqual(read('assistant.message', { content: 'alder/cedar' }).events, [{ kind: 'text', text: 'alder/cedar' }])
})

test('a Claude run that runs out of usage says so, with when it resets', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  const lines = [
    JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' } }),
    JSON.stringify({ type: 'result', is_error: true, result: "You've hit your 5-hour limit" }),
  ]
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'limited', hostId: 'claude-code', rootPath: root, revision: 'initial',
    launcher: { command: process.execPath, args: [] }, args: speak(lines, 1), stdin: 'p', prompt: 'p',
    driver: agentDriver('claude-code'),
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'failed')
  assert.equal(run.failure.class, 'usage_limit')
  assert.equal(run.failure.resetAt, new Date(resetsAt * 1000).toISOString())
  assert.match(run.detail, /out of usage/)
  const error = runner.events('ws', run.key).find(event => event.kind === 'error')
  assert.equal(error.failure.class, 'usage_limit')
})

test('any client whose error says it ran out is out of usage, with no client-specific code', async t => {
  const root = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'runs'), testSpawn)
  const started = await runner.start({
    workspaceId: 'ws', messageId: 'limited-copilot', hostId: 'copilot-cli', rootPath: root, revision: 'initial',
    launcher: { command: process.execPath, args: [] }, args: speak([], 1, 'Error: You have exceeded your monthly quota. Try again in 2h.'), stdin: 'p', prompt: 'p',
    driver: agentDriver('copilot-cli'),
  })
  const run = await settled(runner, 'ws', started.key)
  assert.equal(run.state, 'failed')
  assert.equal(run.failure?.class, 'usage_limit')
  assert.ok(Date.parse(run.failure.resetAt) > Date.now())
})

test("a team's lead gets the team endpoint on the Ambio server Ambio configures for its turn; nobody else does", () => {
  const team = { url: 'http://127.0.0.1:5', token: 'lead-token' }
  // Clients Ambio configures per turn. ACP clients get it with their session (main.ts);
  // clients whose Ambio server comes from their own settings claim it (TeamEndpoint discovery).
  for (const host of ['claude-code', 'codex', 'copilot-cli']) {
    const lead = deliveryPlan(host, mcp, 'ws', 'Plan the widget', { team })
    const plain = deliveryPlan(host, mcp, 'ws', 'Plan the widget')
    const text = JSON.stringify(lead)
    assert.ok(text.includes('lead-token') && text.includes('AMBIO_TEAM_URL'), `${host} passes the team endpoint to Ambio's server`)
    assert.ok(!JSON.stringify(plain).includes('AMBIO_TEAM'), `${host} gives no team tool to a conversation that does not lead one`)
  }
  const mapping = deliveryPlan('claude-code', mcp, 'ws', 'Map it', { team, mapping: { attempt: { id: 'a' }, token: 't' } })
  assert.ok(!JSON.stringify(mapping).includes('AMBIO_TEAM'), 'a mapping turn never leads a team')
})

test('Codex’s memory follows the person’s choice, except while it maps the project', () => {
  const args = turn => deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: false, ...turn }).args.join(' ')
  assert.match(args({ codexMemory: true }), /-c features\.memories=true/)
  assert.match(args({ codexMemory: false, resume: 'thread-1' }), /-c features\.memories=false/)
  assert.doesNotMatch(args({}), /features\.memories/)
})
