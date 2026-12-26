import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkClaudeVersion, claudeCanUseTool, claudeContext, claudeSdkCommands, MINIMUM_CLAUDE_VERSION, startClaudeSdk } from './claudeAgentSdk.ts'

const question = {
  questions: [{ question: 'Which format?', header: 'Format', options: [{ label: 'Short' }, { label: 'Long' }] }],
}
const context = signal => ({ signal, toolUseID: 'tool-1' })

test('the Claude SDK discovers initial and live commands and executes the native line once', { timeout: 12000 }, async () => {
  const launcher = { command: process.execPath, args: [fileURLToPath(new URL('../tests/e2e/fixtures/claude-agent-sdk.cjs', import.meta.url))] }
  const env = { ...process.env, AMBIO_FIXTURE_COMMANDS: '1' }
  delete env.NODE_TEST_CONTEXT
  const initial = [{ name: 'context', description: 'Show context', inputHint: '<scope>' }]
  assert.deepEqual(await claudeSdkCommands(launcher, process.cwd(), env), initial)
  for (const [args, standalone, expected] of [
    ['', true, ['/context']],
    ['', false, ['/context', 'Explicit follow-up']],
    ['refused', false, ['/context refused']],
  ]) {
    const sent = [], errors = [], catalogs = []
    let stream
    await startClaudeSdk({
      plan: { options: {}, prompt: 'Explicit follow-up', command: { name: 'context', args, standalone } },
      executable: process.execPath, cwd: process.cwd(), env,
      spawn: options => {
        const child = spawn(launcher.command, [...launcher.args, ...options.args], { env: options.env, stdio: 'pipe' })
        const write = child.stdin.write.bind(child.stdin)
        child.stdin.write = (chunk, ...options) => {
          for (const line of String(chunk).trim().split('\n')) {
            const message = JSON.parse(line)
            if (message.type === 'user') sent.push(message.message.content)
          }
          return write(chunk, ...options)
        }
        return child
      },
      onStream: value => { stream = value },
      onCommands: value => catalogs.push(value),
      onMessage: message => message.type === 'result' ? { ended: true, failed: message.is_error } : {},
      onError: error => errors.push(error), onClosed: () => {},
    })
    await stream.done
    assert.deepEqual(errors, [])
    assert.deepEqual(sent, expected)
    assert.deepEqual(catalogs[0], initial)
    if (!args) assert.equal(catalogs.at(-1)[0].name, 'updated')
  }
})

test('Claude maps tool decisions and answers through the SDK callback', async () => {
  const seen = []
  const signal = new AbortController().signal
  const permission = claudeCanUseTool(async (request, received) => {
    assert.equal(received, signal)
    seen.push(request)
    if (request.questions) return { answers: { 'Which format?': 'Short' } }
    return request.title === 'Run a command'
  })
  const input = { command: 'echo hello' }
  assert.deepEqual(await permission('Bash', input, context(signal)), { behavior: 'allow', updatedInput: input })
  assert.equal((await permission('Write', { file_path: 'fixture.txt' }, context(signal))).behavior, 'deny')
  assert.deepEqual(await permission('AskUserQuestion', question, context(signal)), {
    behavior: 'allow', updatedInput: { ...question, answers: { 'Which format?': 'Short' } },
  })
  assert.equal(seen[0].detail, input.command)
  assert.equal(seen[2].questions[0].header, 'Format')
})

test('Claude denies a timed-out request and one released when the turn closes', async () => {
  const timedOut = claudeCanUseTool(async () => false)
  assert.equal((await timedOut('AskUserQuestion', question, context(new AbortController().signal))).behavior, 'deny')

  const controller = new AbortController()
  const interrupted = claudeCanUseTool(async () => {
    controller.abort()
    return true
  })
  assert.equal((await interrupted('Bash', { command: 'echo ok' }, context(controller.signal))).behavior, 'deny')
})

test('Claude requires the qualified installed executable before running the SDK', async () => {
  const launcher = version => ({ command: process.execPath, args: ['-e', `console.log("${version} (Claude Code)")`, '--'] })
  await assert.rejects(checkClaudeVersion(launcher('2.1.321'), process.cwd(), process.env), /Update Claude Code to version 2\.1\.322 or later/)
  await checkClaudeVersion(launcher(MINIMUM_CLAUDE_VERSION), process.cwd(), process.env)
  await assert.rejects(startClaudeSdk({ executable: '' }), /Could not find the installed Claude Code executable/)
})

test('Claude context keeps what fills the window and where it compacts', () => {
  const categories = [
    { id: 'system_prompt', name: 'System prompt', tokens: 6100, kind: 'used' }, { id: 'system_tools', name: 'System tools', tokens: 0, kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: 100, kind: 'used' }, { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 9000, kind: 'deferred' },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' }, { id: 'free_space', name: 'Free space', tokens: 1, kind: 'free' },
  ]
  const usage = { categories, totalTokens: 6200, maxTokens: 200000, isAutoCompactEnabled: true }
  assert.deepEqual(claudeContext(usage), { used: 6200, window: 200000, compactsAt: 167000, parts: [{ id: 'system_prompt', label: 'System prompt', tokens: 6100 }, { id: 'messages', label: 'Messages', tokens: 100 }] })
  assert.equal(claudeContext({ ...usage, autoCompactThreshold: 160000 }).compactsAt, 160000)
  assert.equal(claudeContext({ ...usage, isAutoCompactEnabled: false }).compactsAt, undefined)
  assert.equal(claudeContext({}), undefined)
})

test('a Claude that never answers for its context still ends its turn', { timeout: 12000 }, async () => {
  const source = `const out = m => console.log(JSON.stringify(m))
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line)
      if (m.type === 'control_request' && m.request.subtype !== 'get_context_usage') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], agents: [], models: [], account: {} } } })
      if (m.type === 'user') out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
    }).on('close', () => process.exit(0))`
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  let stream
  const errors = [], contexts = []
  await startClaudeSdk({
    plan: { options: {}, prompt: 'Hello' }, executable: process.execPath, cwd: process.cwd(), env,
    spawn: options => spawn(process.execPath, ['-e', source], { env: options.env, stdio: 'pipe' }),
    onStream: value => { stream = value }, onMessage: message => message.type === 'result' ? { ended: true } : {},
    onContext: reading => contexts.push(reading), onError: error => errors.push(error), onClosed: () => {},
  })
  await stream.done
  assert.deepEqual([errors, contexts], [[], []])
})
