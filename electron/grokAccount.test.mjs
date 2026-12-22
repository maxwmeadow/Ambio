import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { findDeliveryCli, selectedDeliveryCli } from './agentDelivery.ts'
import { listModels } from './agentModels.ts'
import { AgentSignIn } from './agentSignIn.ts'
import { clientUsage } from './agentUsage.ts'
import { grokSignInRequired } from './grokHeadless.ts'
import { GrokSignIn } from './grokSignIn.ts'

// A Grok of its published source (1.x) and one that keeps only what 2.x is known to have.
// The profile file is the saved sign-in; a `finish` file is the person finishing in the browser.
const fakeCli = String.raw`
const fs = require('node:fs')
const [profile, mode, ...args] = process.argv.slice(2)
const [command, flag] = args, signedIn = () => fs.existsSync(profile), two = mode.startsWith('2')
const out = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
if (command === 'login') {
  if (flag && mode === 'no-code') { console.error("error: unexpected argument '" + flag + "' found"); process.exit(2) }
  if (mode === 'refused') { console.error('error: access denied'); process.exit(1) }
  fs.writeFileSync(profile + (flag || '') + '.pid', String(process.pid))
  process.stderr.write(flag ? '\nTo sign in, open this URL in your browser:\n\n  https://auth.x.ai/device?user_code=AB12-CD34\n\nConfirm this code in your browser:\n\n  AB12' : 'Signing in with Grok...\n\nOpen this URL to sign in:\n  https://auth.x.ai/oauth2/auth')
  setTimeout(() => process.stderr.write(flag ? '-CD34\n\n\x1b[90mOnly continue with a code you requested.\x1b[0m\n\nWaiting for authorization...\n' : 'orize?state=s\n'), 30)
  setInterval(() => { if (fs.existsSync(profile + '.finish')) { fs.writeFileSync(profile, ''); process.exit(0) } }, 20)
} else if (command === 'logout') { fs.rmSync(profile, { force: true }) }
else if (command === 'usage') {
  if (!two) { console.error("error: unexpected argument '--json' found"); process.exit(2) }
  console.log(mode === '2-refuses' ? '{"status":"unavailable"}' : '{"status":"ok","plan":"SuperGrok","period":"weekly","usedPercent":41.26,"resetsAt":"2026-12-28T00:00:00Z"}')
} else if (command === 'models') console.log('Available models:\n  * grok-old (default)\n  - grok-older')
else if (command === 'agent') {
  if (mode === 'broken') process.exit(1)
  fs.appendFileSync(profile + '.asked', 'start\n')
  const state = { currentModelId: 'grok-4.6', availableModels: [
    { modelId: 'grok-4.6', name: 'Grok 4.6', _meta: { supportsReasoningEffort: true, reasoningEffort: 'high', reasoningEfforts: [{ value: 'xhigh' }, { value: 'high' }, { value: 'low' }] } },
    { modelId: 'grok-4.5', name: 'Grok 4.5', _meta: { supportsReasoningEffort: true } }, { modelId: 'plain' }, { modelId: '--bad flag' }] }
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    fs.appendFileSync(profile + '.asked', method + '\n')
    const refuse = (code, message) => out({ id, error: { code, message } })
    if (method === 'initialize') return out({ id, result: { protocolVersion: 1,
      authMethods: [...(process.env.XAI_API_KEY ? [{ id: 'xai.api_key' }] : []), ...(!two && signedIn() ? [{ id: 'cached_token' }] : []), { id: 'grok.com' }],
      _meta: { agentVersion: two ? '2.0.21' : '1.0.70', ...(two ? {} : { modelState: state }) } } })
    if (method === '_x.ai/models/list' && mode !== '2-old') return out({ id, result: { result: state } })
    if (method === 'session/new') return signedIn() ? out({ id, result: { sessionId: 's' } }) : refuse(-32000, 'Authentication required')
    if (method === '_x.ai/session/delete') return out({ id, result: { ok: params.sessionId === 's' } })
    if (method === '_x.ai/auth/info' && !two) return out({ id, result: { email: 'person@example.com' } })
    if (method === '_x.ai/billing' && !two && signedIn()) return out({ id, result: { config: { creditUsagePercent: 12.34, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: '2027-01-01T00:00:00Z' } }, subscription_tier: 'SuperGrok Heavy' } })
    refuse(-32601, 'Method not found')
  }).on('close', () => process.exit(0))
}
`

const host = 'grok'
function setup(t, mode = '1', signedIn = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-grok-account-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const file = path.join(directory, 'grok.cjs'), profile = path.join(directory, 'profile')
  fs.writeFileSync(file, fakeCli)
  if (signedIn) fs.writeFileSync(profile, '')
  const launcher = { command: process.execPath, args: [file, profile, mode] }
  let active = false
  const waiters = []
  const registry = new AgentSignIn({ [host]: new GrokSignIn(() => launcher, () => active) }, state => {
    for (const waiter of [...waiters]) if (waiter.matches(state)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(state) }
  })
  t.after(() => registry.cancelAll())
  const until = matches => new Promise(resolve => { waiters.push({ matches, resolve }) })
  const asked = () => fs.readFileSync(`${profile}.asked`, 'utf8').trim().split('\n').filter(name => name !== 'start')
  return { launcher, registry, until, profile, asked, finish: () => fs.writeFileSync(`${profile}.finish`, ''), setActive: value => { active = value } }
}
const stopped = pid => { try { process.kill(pid, 0); return false } catch { return true } }

test('Grok lists the account\'s models with their thinking levels, or an older one\'s names', async t => {
  const levels = ids => ids.map(([id, label]) => ({ id, label }))
  for (const mode of ['1', '2']) {
    const { launcher, asked } = setup(t, mode)
    assert.deepEqual(await listModels(host, launcher, os.homedir()), [
      { id: 'grok-4.6', label: 'Grok 4.6', thinkingLevels: levels([['low', 'Low'], ['high', 'High'], ['xhigh', 'Extra high']]), defaultThinking: 'high' },
      { id: 'grok-4.5', label: 'Grok 4.5', thinkingLevels: levels([['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']]) },
      { id: 'plain', label: 'plain' },
    ])
    assert.ok(!asked().some(method => method.startsWith('session/') || method === 'authenticate'))
  }
  for (const mode of ['2-old', 'broken']) assert.deepEqual((await listModels(host, setup(t, mode).launcher, os.homedir())).map(model => model.id), ['grok-old', 'grok-older'])
})

test('Grok reports its plan limits by command on 2.x and from its account on 1.x', async t => {
  const usage = (mode, signedIn = true) => clientUsage(host, 'Grok Build CLI', setup(t, mode, signedIn).launcher)
  const two = await usage('2')
  assert.deepEqual([two.state, two.plan, two.windows], ['read', 'SuperGrok', [{ label: 'Weekly', usedPercent: 41.3, resetsAt: '2026-12-28T00:00:00Z' }]])
  const one = await usage('1')
  assert.deepEqual([one.state, one.plan, one.windows], ['read', 'SuperGrok Heavy', [{ label: 'Monthly', usedPercent: 12.3, resetsAt: '2027-01-01T00:00:00Z' }]])
  for (const none of [await usage('2-refuses'), await usage('1', false)]) {
    assert.equal(none.state, 'none')
    assert.match(none.note, /xAI account/)
  }
})

test('Grok signs in through the browser it opens itself, and signs out', { timeout: 30000 }, async t => {
  for (const mode of ['1', '2']) {
    const { registry, until, finish, setActive, asked } = setup(t, mode)
    assert.equal((await registry.status(host)).phase, 'signedOut')
    const waiting = until(state => state.phase === 'waiting')
    registry.start(host)
    assert.deepEqual(await waiting, { hostId: host, phase: 'waiting', url: 'https://auth.x.ai/oauth2/authorize?state=s', canUseDeviceCode: true })
    const signedIn = until(state => state.phase === 'signedIn')
    finish()
    assert.deepEqual(await signedIn, { hostId: host, phase: 'signedIn', canSignOut: true, ...(mode === '1' ? { account: 'person@example.com' } : {}) })
    setActive(true)
    await assert.rejects(registry.signOut(host), /running turn/)
    setActive(false)
    await registry.signOut(host)
    assert.equal((await registry.status(host)).phase, 'signedOut')
    assert.ok(!asked().includes('authenticate'), 'that would open a sign-in page by itself')
    if (mode === '2') assert.ok(asked().includes('_x.ai/session/delete'), 'the session opened to check is removed')
  }
})

test('Grok signs in with a code, and Cancel stops its process', { timeout: 30000 }, async t => {
  const { registry, until, profile } = setup(t)
  const page = until(state => state.phase === 'waiting')
  registry.start(host); await page
  const code = until(state => !!state.userCode)
  registry.start(host, 'device-code')
  assert.deepEqual(await code, { hostId: host, phase: 'waiting', url: 'https://auth.x.ai/device?user_code=AB12-CD34', userCode: 'AB12-CD34' })
  assert.ok(stopped(Number(fs.readFileSync(`${profile}.pid`, 'utf8'))))
  await registry.cancel(host)
  assert.ok(stopped(Number(fs.readFileSync(`${profile}--device-auth.pid`, 'utf8'))))
  assert.equal((await registry.status(host)).phase, 'signedOut')
})

test('Grok sign-in explains what went wrong, and leaves an API key alone', { timeout: 30000 }, async t => {
  const refused = setup(t, 'refused'), failure = refused.until(state => state.phase === 'failed')
  refused.registry.start(host)
  assert.match((await failure).message, /did not finish signing in/)
  assert.equal((await setup(t, 'broken').registry.status(host)).phase, 'failed')
  const old = setup(t, 'no-code'), page = old.until(state => state.phase === 'waiting')
  old.registry.start(host); await page
  const none = old.until(state => state.phase === 'unavailable')
  old.registry.start(host, 'device-code')
  assert.match((await none).message, /Sign in with the browser/)
  const previous = process.env.XAI_API_KEY
  process.env.XAI_API_KEY = 'fixture-only'
  try {
    const { registry } = setup(t)
    assert.deepEqual(await registry.status(host), { hostId: host, phase: 'signedIn', canSignOut: false, message: 'Signed in with an API key' })
    await assert.rejects(registry.signOut(host), /managed outside Ambio/)
  } finally { if (previous === undefined) delete process.env.XAI_API_KEY; else process.env.XAI_API_KEY = previous }
})

test('only a refusal for want of an account asks the person to sign in', () => {
  const error = (code, message) => Object.assign(new Error(message), { code })
  assert.ok(grokSignInRequired(new Error('wrapped', { cause: error(-32000, 'Authentication required') })))
  assert.ok(!grokSignInRequired(error(-32000, 'The server is busy')))
  assert.ok(!grokSignInRequired(new Error('Authentication required')))
})

test('Grok Build 2.x is found under its own name, and Cursor\'s command that starts it is not Cursor', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-grok-find-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const put = (file, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: 0o755 }); return file }
  const local = path.join(home, 'AppData', 'Local'), env = { PATH: '', LOCALAPPDATA: local, APPDATA: path.join(home, 'AppData', 'Roaming') }
  const find = (host, platform = 'win32') => findDeliveryCli(host, env, platform, home)

  const agentHost = put(path.join(home, '.grok', 'bin', 'agent-host.exe'))
  assert.equal(find('grok').command, agentHost)
  const grok = put(path.join(home, '.grok', 'bin', 'grok.exe'))
  assert.equal(find('grok').command, grok, 'the version `grok` starts comes first')

  const folder = path.join(local, 'cursor-agent'), script = put(path.join(folder, 'cursor-agent.cmd'), '@echo off\r\nversions\\...\\node.exe index.js')
  for (const version of ['2026.11.30-aaaaaaa', '2026.12.02-8b70b6c']) for (const name of ['node.exe', 'index.js']) put(path.join(folder, 'versions', version, name))
  const newest = path.join(folder, 'versions', '2026.12.02-8b70b6c')
  const cursor = { command: path.join(newest, 'node.exe'), args: [path.join(newest, 'index.js')] }
  assert.deepEqual(find('cursor-cli'), cursor)
  assert.deepEqual(selectedDeliveryCli('cursor-cli', script, 'win32'), cursor)
  put(script, 'rem cursor-agent-host-switch\r\n"%USERPROFILE%\\.grok\\bin\\agent-host.exe" %*')
  assert.equal(find('cursor-cli'), undefined)

  // On macOS and Linux the old command becomes a link to the new program.
  const link = path.join(home, '.local', 'bin', 'cursor-agent')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  try { fs.symlinkSync(put(path.join(home, '.grok', 'downloads', 'agent-host-2.0.21-linux-x64')), link) }
  catch (error) { if (error.code === 'EPERM') return; throw error }
  assert.equal(find('cursor-cli', 'linux'), undefined)
  assert.throws(() => selectedDeliveryCli('cursor-cli', link), /now starts Grok Build/)
})
