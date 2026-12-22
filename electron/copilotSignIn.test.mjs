import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentSignIn } from './agentSignIn.ts'
import { copilotSignInRequired } from './copilotHeadless.ts'
import { CopilotSignIn } from './copilotSignIn.ts'

const host = 'copilot-cli'
// The profile file holds the signed-in account's kind; a `finish` file is the person finishing on GitHub.
const fakeCli = String.raw`
const fs = require('node:fs')
const [profile, mode, command, flow] = process.argv.slice(2)
const account = () => { try { return fs.readFileSync(profile, 'utf8') } catch { return mode === 'gh' ? 'gh-cli' : '' } }
if (command === 'login') {
  if (mode === 'old') { console.error("error: unexpected argument '" + flow + "' found"); process.exit(2) }
  if (mode === 'refused') { console.log('https://evil.invalid/login/oauth/authorize?x=1'); console.error('error: access denied'); process.exit(1) }
  fs.writeFileSync(profile + flow + '.pid', String(process.pid))
  if (flow === '--web-flow') process.stdout.write('Opening your browser to authenticate...\nIf it doesn\'t open automatically, visit:\nhttps://github.com/login/oauth/authorize?cli')
  setTimeout(() => console.log(flow === '--web-flow' ? 'ent_id=fixture&state=s\nWaiting for authorization...' : 'To authenticate, visit https://github.com/login/device and enter code 8FCC-D681\nWaiting for authorization...'), 30)
  setInterval(() => { if (fs.existsSync(profile + '.finish')) { fs.writeFileSync(profile, 'user'); console.log('Signed in successfully as fixture.'); process.exit(0) } }, 20)
} else if (command === '--headless') {
  if (mode === 'no-headless') process.exit(1)
  const reply = value => { const body = JSON.stringify({ jsonrpc: '2.0', ...value }); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) }
  let input = ''
  process.stdin.on('data', chunk => {
    input += chunk
    for (let end; (end = input.indexOf('\r\n\r\n')) >= 0;) {
      const length = Number(/(\d+)/.exec(input)[1])
      if (input.length < end + 4 + length) return
      const { id, method, params } = JSON.parse(input.slice(end + 4, end + 4 + length)); input = input.slice(end + 4 + length)
      const type = account()
      if (method === 'connect') reply({ id, result: { ok: true } })
      else if (method === 'auth.getStatus') reply({ id, result: type ? { isAuthenticated: true, authType: type, login: 'fixture' } : { isAuthenticated: false } })
      else if (method === 'account.getCurrentAuth') reply({ id, result: { authInfo: { type, host: 'https://github.com', login: 'fixture' } } })
      else if (method === 'account.logout' && params.authInfo.login === 'fixture') { fs.unlinkSync(profile); reply({ id, result: { hasMoreUsers: false } }) }
      else reply({ id, error: { code: -32601, message: 'unknown' } })
    }
  }).on('end', () => process.exit(0))
}
`

function setup(t, mode = 'normal') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-copilot-sign-in-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const file = path.join(directory, 'copilot.cjs'), profile = path.join(directory, 'profile')
  fs.writeFileSync(file, fakeCli)
  const opened = [], states = []
  let active = false
  const waiters = []
  const registry = new AgentSignIn({ [host]: new CopilotSignIn(() => ({ command: process.execPath, args: [file, profile, mode] }), async url => { opened.push(url) }, () => active) }, state => {
    states.push(state)
    for (const waiter of [...waiters]) if (waiter.matches(state)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(state) }
  })
  t.after(() => registry.cancelAll())
  const until = matches => new Promise(resolve => { waiters.push({ matches, resolve }) })
  return { registry, opened, states, until, profile, finish: () => fs.writeFileSync(`${profile}.finish`, ''), setActive: value => { active = value } }
}

const stopped = pid => { try { process.kill(pid, 0); return false } catch { return true } }

test('Copilot signs in through the browser it opens itself, and signs out', { timeout: 30000 }, async t => {
  const { registry, opened, until, finish, setActive } = setup(t)
  assert.equal((await registry.status(host)).phase, 'signedOut')
  const waiting = until(state => state.phase === 'waiting')
  registry.start(host)
  const page = await waiting
  assert.equal(page.url, 'https://github.com/login/oauth/authorize?client_id=fixture&state=s')
  assert.equal(page.canUseDeviceCode, true)
  assert.deepEqual(opened, [], 'Copilot opens the browser; a second tab would not help')
  const signedIn = until(state => state.phase === 'signedIn')
  finish()
  assert.deepEqual(await signedIn, { hostId: host, phase: 'signedIn', canSignOut: true, account: 'fixture' })
  setActive(true)
  await assert.rejects(registry.signOut(host), /running turn/)
  setActive(false)
  await registry.signOut(host)
  assert.equal((await registry.status(host)).phase, 'signedOut')
})

test('the browser sign-in can become a code to enter on GitHub, and cancelling stops Copilot', { timeout: 30000 }, async t => {
  const { registry, opened, until, profile } = setup(t)
  const waiting = until(state => state.phase === 'waiting')
  registry.start(host)
  await waiting
  const code = until(state => !!state.userCode)
  registry.start(host, 'device-code')
  assert.deepEqual(await code, { hostId: host, phase: 'waiting', url: 'https://github.com/login/device', userCode: '8FCC-D681' })
  assert.deepEqual(opened, ['https://github.com/login/device'])
  await registry.cancel(host)
  assert.equal((await registry.status(host)).phase, 'signedOut')
  for (const flow of ['--web-flow', '--device-code']) assert.ok(stopped(Number(fs.readFileSync(`${profile}${flow}.pid`, 'utf8'))), flow)
})

test("an account from the GitHub CLI is named as that, and is not Ambio's to sign out", { timeout: 30000 }, async t => {
  const { registry } = setup(t, 'gh')
  assert.deepEqual(await registry.status(host), { hostId: host, phase: 'signedIn', canSignOut: false, account: 'fixture (GitHub CLI)' })
  await assert.rejects(registry.signOut(host), /outside Ambio/)
})

test('a Copilot too old, or a refused sign-in, says so without a link Ambio does not know', { timeout: 30000 }, async t => {
  assert.equal((await setup(t, 'no-headless').registry.status(host)).phase, 'unavailable')
  for (const [mode, phase] of [['old', 'unavailable'], ['refused', 'failed']]) {
    const { registry, states, until } = setup(t, mode)
    const ended = until(state => state.phase === phase)
    registry.start(host)
    await ended
    assert.ok(!states.some(state => state.url), mode)
  }
})

test('only a missing account offers sign-in on a failed turn', () => {
  const refused = (message, code) => new Error('wrapped', { cause: Object.assign(new Error(message), { code }) })
  assert.equal(copilotSignInRequired(refused('Authentication required', -32000)), true)
  assert.equal(copilotSignInRequired(refused('Model "x" is not available', -32000)), false)
  assert.equal(copilotSignInRequired(new Error('Authentication required')), false)
})
