import assert from 'node:assert/strict'
import test from 'node:test'
import { checkClaudeVersion, claudeCanUseTool, MINIMUM_CLAUDE_VERSION, startClaudeSdk } from './claudeAgentSdk.ts'

const question = {
  questions: [{ question: 'Which format?', header: 'Format', options: [{ label: 'Short' }, { label: 'Long' }] }],
}
const context = signal => ({ signal, toolUseID: 'tool-1' })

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
