import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkClaudeVersion, claudeCanUseTool, claudeSdkCommands, MINIMUM_CLAUDE_VERSION, startClaudeSdk } from './claudeAgentSdk.ts'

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
    return request.title === 'Use Bash'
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
