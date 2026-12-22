import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { listModels } from './agentModels.ts'
import { clientUsage } from './agentUsage.ts'

/**
 * A stand-in Copilot. `answers` maps a headless method to its result; without
 * it, this is a Copilot too old for the headless connection. `help config`
 * lists every model, as the real one does.
 */
function standIn(t, answers) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-copilot-headless-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const script = path.join(directory, 'copilot.cjs')
  fs.writeFileSync(script, `
    if (process.argv.includes('help')) { console.log('  \`model\`: AI model\\n    - "every-model"\\n'); process.exit(0) }
    const answers = ${JSON.stringify(answers ?? null)}
    if (!answers) { console.error("error: unknown option '--headless'"); process.exit(1) }
    const frame = value => { const body = JSON.stringify({ jsonrpc: '2.0', ...value }); return Buffer.from('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body) }
    let input = Buffer.alloc(0)
    process.stdin.on('data', chunk => {
      input = Buffer.concat([input, chunk])
      for (let end; (end = input.indexOf('\\r\\n\\r\\n')) >= 0;) {
        const length = Number(/(\\d+)/.exec(input.toString('latin1', 0, end))[1])
        if (input.length < end + 4 + length) return
        const { id, method } = JSON.parse(input.toString('utf8', end + 4, end + 4 + length))
        input = input.subarray(end + 4 + length)
        if (method === 'connect') { process.stdout.write(frame({ id, result: { ok: true } })); continue }
        // A notice first, and the answer split inside a character.
        const reply = Buffer.concat([frame({ method: 'account.authChanged', params: {} }), frame(method in answers ? { id, result: answers[method] } : { id, error: { code: -32000, message: 'Not signed in' } })])
        const cut = Math.max(5, reply.indexOf('\\u00e9') + 1)
        process.stdout.write(reply.subarray(0, cut))
        setTimeout(() => process.stdout.write(reply.subarray(cut)), 20)
      }
    })
    process.stdin.on('end', () => process.exit(0))
  `)
  return { command: process.execPath, args: [script] }
}

const models = launcher => listModels('copilot-cli', launcher, os.homedir())

test("Copilot's models are the ones its account is offered, by name", async t => {
  const offered = [
    { id: 'auto', name: 'Auto' }, { id: 'auto', name: 'Auto' },
    { id: 'gpt-6.1-sol', name: 'Sol \u00e9', policy: { state: 'enabled' } },
    { id: 'turned-off', name: 'Turned off', policy: { state: 'disabled' } },
    { id: 'x; rm', name: 'Unsafe' },
  ]
  assert.deepEqual(await models(standIn(t, { 'models.list': { models: offered } })), [{ id: 'auto', label: 'Auto' }, { id: 'gpt-6.1-sol', label: 'Sol \u00e9' }])
})

test('a signed-out Copilot offers no models, and only one too old to be asked lists every name', async t => {
  assert.deepEqual(await models(standIn(t, {})), [])
  assert.deepEqual(await models(standIn(t)), [{ id: 'every-model', label: 'every-model' }])
})

test("Copilot's allowance is read from its account", async t => {
  const quotaSnapshots = { premium_interactions: { isUnlimitedEntitlement: false, entitlementRequests: 200, usedRequests: 10, remainingPercentage: 95, resetDate: '2027-01-01T00:00:00.000Z' } }
  const read = await clientUsage('copilot-cli', 'Copilot', standIn(t, { 'account.getQuota': { quotaSnapshots } }))
  assert.equal(read.state, 'read')
  assert.deepEqual(read.windows, [{ label: 'Monthly allowance', usedPercent: 5, resetsAt: '2027-01-01T00:00:00.000Z' }])
  assert.equal((await clientUsage('copilot-cli', 'Copilot', standIn(t, { 'account.getQuota': { quotaSnapshots: {} } }))).state, 'none')
  for (const launcher of [standIn(t, {}), standIn(t), { command: 'no-such-copilot', args: [] }]) {
    const failed = await clientUsage('copilot-cli', 'Copilot', launcher)
    assert.equal(failed.state, 'error')
    assert.match(failed.note, /signed in/)
  }
})
