import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { clientUsage } from './agentUsage.ts'
import { deliveryPlan } from './agentDelivery.ts'
import { imageDelivery } from '../src/shared/attachments.ts'

/**
 * A stand-in ACP agent (as Devin and Cursor start with `acp`): it lists the
 * commands it is given, answers "/usage" with a usage report, and records
 * every prompt it receives.
 */
function standIn(commands) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-acp-usage-'))
  const log = path.join(directory, 'prompts.log')
  const script = path.join(directory, 'agent.cjs')
  fs.writeFileSync(script, `
    const fs = require('fs')
    const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n')
    require('readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'cached_token' }] } })
      if (method === 'authenticate') return send({ id, result: {} })
      if (method === 'session/new') {
        send({ id, result: { sessionId: 's1' } })
        return send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'available_commands_update', availableCommands: ${JSON.stringify(commands.map(name => ({ name, description: '' })))} } } })
      }
      if (method === 'session/prompt') {
        fs.appendFileSync(${JSON.stringify(log)}, params.prompt[0].text + '\\n')
        send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACU used: 120 of 500 this cycle' } } } })
        return send({ id, result: { stopReason: 'end_turn' } })
      }
      if (method === 'session/close') return send({ id, result: {} })
    })
  `)
  return { launcher: { command: process.execPath, args: [script] }, prompts: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] }
}

test("an ACP agent's own /usage is shown when the agent lists it", async () => {
  const agent = standIn(['usage', 'plan'])
  const usage = await clientUsage('devin-cli', 'Devin CLI', agent.launcher)
  assert.equal(usage.state, 'text')
  assert.equal(usage.text, 'ACU used: 120 of 500 this cycle')
  assert.deepEqual(agent.prompts(), ['/usage'])
})

test('an ACP agent that does not list /usage is never sent it (it would go to the model); the panel says where to look', async () => {
  const agent = standIn(['plan'])
  const usage = await clientUsage('cursor-cli', 'Cursor CLI', agent.launcher)
  assert.equal(usage.state, 'none')
  assert.match(usage.note, /Cursor shows your plan meters/)
  assert.deepEqual(agent.prompts(), [])
})

test('a client with no headless usage says where its limits are, without starting it', async () => {
  for (const hostId of ['copilot-cli', 'grok', 'muse']) {
    const usage = await clientUsage(hostId, hostId, { command: 'never-started', args: [] })
    assert.equal(usage.state, 'none')
    assert.ok(usage.note.length > 20, hostId)
  }
})

test("Copilot's print mode gets attached images with --attachment, in formats it takes", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-copilot-images-'))
  const png = path.join(directory, 'shot.png'), bmp = path.join(directory, 'old.bmp')
  const plan = deliveryPlan('copilot-cli', { command: 'archd', args: [] }, 'ws', 'Check the work order', {
    attachments: [{ path: png, kind: 'image', label: 'shot.png' }, { path: bmp, kind: 'image', label: 'old.bmp' }, { path: directory, kind: 'folder', label: 'docs' }],
  })
  assert.deepEqual(plan.args.filter(arg => arg.startsWith('--attachment=')), [`--attachment=${png}`])
  assert.match(plan.args[plan.args.indexOf('--prompt') + 1], /^Check the work order\n\nThe image the person attached/)
  assert.equal(imageDelivery('copilot-cli'), 'if-supported')
  assert.equal(imageDelivery('cursor-cli'), 'path')
})

test('Copilot, Devin and Grok list their own commands over ACP, as Antigravity does', async () => {
  const { listAgentCommands } = await import('./agentCommands.ts')
  for (const hostId of ['copilot-cli', 'devin-cli', 'grok']) {
    const agent = standIn(['review', 'plan'])
    const commands = await listAgentCommands(hostId, agent.launcher, os.tmpdir(), os.tmpdir())
    assert.deepEqual(commands.map(command => command.name), ['review', 'plan'], hostId)
    assert.deepEqual(agent.prompts(), [], 'listing commands sends no prompt')
  }
  assert.deepEqual(await listAgentCommands('cursor-cli', standIn(['plan']).launcher, os.tmpdir(), os.tmpdir()), [], 'Cursor runs in print mode, where its commands are not run')
})

function antigravityStandIn(mode) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agy-usage-'))
  const log = path.join(directory, 'calls.log')
  const script = path.join(directory, 'agy.cjs')
  const payload = JSON.stringify({
    command: {
      name: 'usage',
      data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-08T18:33:14Z' }] }] },
    },
  })
  fs.writeFileSync(script, `
    const fs = require('fs')
    const args = process.argv.slice(2)
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null }) + '\\n')
    if (args[0] === 'usage') {
      if (${JSON.stringify(mode)} === 'direct') {
        process.stdout.write(${JSON.stringify(payload)} + '\\n')
        process.exit(0)
      }
      if (${JSON.stringify(mode)} === 'legacy') {
        process.stderr.write('Error: unexpected argument "usage".\\n')
        process.exit(2)
      }
      process.stderr.write('Not signed in.\\n')
      process.exit(1)
    }
    if (args[0] === '-p' && args[1] === '/usage') {
      process.stdout.write(JSON.stringify({ event: 'command_result', ...${payload} }) + '\\n')
      process.exit(0)
    }
    process.exit(1)
  `)
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [])
  return { launcher: { command: process.execPath, args: [script] }, calls }
}

test('Antigravity usage prefers `agy usage --json` and falls back to `/usage` only on older CLIs', async () => {
  const direct = antigravityStandIn('direct')
  const directResult = await clientUsage('antigravity-cli', 'Antigravity', direct.launcher)
  assert.equal(directResult.state, 'read')
  assert.deepEqual(directResult.windows, [{ label: 'Weekly (Gemini Models)', usedPercent: 25, resetsAt: '2026-12-08T18:33:14Z' }])
  assert.deepEqual(direct.calls(), [{ args: ['usage', '--json'], disableAutoUpdate: 'true' }])

  const legacy = antigravityStandIn('legacy')
  const legacyResult = await clientUsage('antigravity-cli', 'Antigravity', legacy.launcher)
  assert.equal(legacyResult.state, 'read')
  assert.deepEqual(legacyResult.windows, [{ label: 'Weekly (Gemini Models)', usedPercent: 25, resetsAt: '2026-12-08T18:33:14Z' }])
  assert.deepEqual(legacy.calls(), [
    { args: ['usage', '--json'], disableAutoUpdate: 'true' },
    { args: ['-p', '/usage', '--output-format', 'stream-json'], disableAutoUpdate: 'true' },
  ])

  const signedOut = antigravityStandIn('signed-out')
  const signedOutResult = await clientUsage('antigravity-cli', 'Antigravity', signedOut.launcher)
  assert.equal(signedOutResult.state, 'error')
  assert.deepEqual(signedOut.calls(), [{ args: ['usage', '--json'], disableAutoUpdate: 'true' }])
})
