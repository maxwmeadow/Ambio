import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { DeliveryRunner } from './agentDelivery.ts'
import { agentDriver } from './agentDrivers.ts'
import { AgentSignIn } from './agentSignIn.ts'
import { AntigravitySignIn } from './antigravitySignIn.ts'

const HOST = 'antigravity-cli'
const CODE = '4/fixture-code_1.2~3'
const CALLBACK = 'https://antigravity.google/oauth-callback'
const NONCE = 'fixture-state'
const CALLBACK_URL = CALLBACK + '?state=' + NONCE + '&code=' + CODE

function googleLink(redirect = CALLBACK) {
  const url = new URL('https://accounts.google.com/o/oauth2/auth')
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', NONCE)
  url.searchParams.set('redirect_uri', redirect)
  return url.href
}

function fakeAgy() {
  const fs = require('node:fs')
  const readline = require('node:readline')
  const { spawn } = require('node:child_process')
  const options = JSON.parse(process.argv[2])
  const [command, flag] = process.argv.slice(3)
  const saveLogin = () => fs.writeFileSync(options.profile, 'signed in')
  if (command === '-p') {
    // Split the OAuth prompt over chunks to exercise raw-log filtering.
    process.stderr.write('Authentication required. Please visit the URL')
    setTimeout(() => {
      process.stderr.write(' to log in:\n' + options.url.slice(0, 36))
      process.stderr.write(options.url.slice(36) + '\nWaiting for authentication (timeout 60s)...\n')
    }, 10)
    setInterval(() => {}, 1000)
  } else if (command === 'acp' && flag === '--help') {
    console.log(options.old ? 'Usage: agy acp' : '  --login     Log in with Google interactively')
  } else if (command === 'acp' && flag === '--login') {
    if (options.spawnHelper) {
      const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
      fs.writeFileSync(options.helperPid, String(helper.pid))
    }
    if (options.hang) {
      setInterval(() => {}, 1000)
    } else {
      if (options.legacy) console.log('Open the following link to authenticate the ACP server: ' + options.url)
      else console.log('Open this link in a browser to log in with Google:\n\n  ' + options.url + '\n')
      if (options.loopback) setTimeout(() => { saveLogin(); process.exit(0) }, 75)
      else readline.createInterface({ input: process.stdin }).once('line', code => {
        if (code === options.expected && !options.fail) {
          if (!options.skipSaving) saveLogin()
          process.exit(0)
        } else {
          fs.writeSync(2, 'Provider error with secret ' + code + ' and url ' + options.url)
          process.exit(3)
        }
      })
    }
  } else {
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      const message = { jsonrpc: '2.0', id }
      if (method === 'initialize') message.result = { authMethods: [{ id: 'oauth-personal' }] }
      if (method === 'session/new') {
        if (!params.cwd || params.mcpServers.length) process.exit(2)
        if (fs.existsSync(options.profile)) message.result = { sessionId: 'test' }
        else message.error = options.noBrowser ? { code: -32603, message: 'No browser is available here' }
          : { code: -32000, message: 'Authentication required' }
      }
      console.log(JSON.stringify(message))
    })
  }
}

function fixture(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agy-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const script = path.join(root, 'agy.cjs')
  fs.writeFileSync(script, '(' + fakeAgy.toString() + ')()')
  const profile = path.join(root, 'signed-in')
  const helperPid = path.join(root, 'helper.pid')
  const launcher = { command: process.execPath, args: [script, JSON.stringify({ profile, helperPid, url: googleLink(), expected: CODE, ...settings })] }
  const opened = []
  const provider = new AntigravitySignIn(() => launcher, async url => { opened.push(url) }, settings.timeout)
  return { root, profile, helperPid, launcher, provider, opened }
}

function start(provider, controller = new AbortController()) {
  const states = []
  let ready
  const waiting = new Promise(resolve => { ready = resolve })
  const done = provider.start(state => {
    states.push(state)
    if (state.phase === 'waiting') ready(state)
  }, controller.signal)
  return { states, done, waiting: () => Promise.race([waiting, done.then(state => { throw new Error('Expected waiting, got ' + state.phase) })]) }
}

test('reads the installed CLI status without triggering sign-in', async t => {
  const current = fixture(t)
  assert.equal((await current.provider.status()).phase, 'signedOut')
  assert.equal((await fixture(t, { noBrowser: true }).provider.status()).phase, 'signedOut')
  fs.writeFileSync(current.profile, 'signed in')
  assert.equal((await current.provider.status()).phase, 'signedIn')
  assert.deepEqual(current.opened, [])

  assert.equal((await fixture(t, { old: true }).provider.status()).phase, 'unavailable')
  const missing = new AntigravitySignIn(() => undefined, async () => {})
  assert.deepEqual(await missing.status(), { hostId: HOST, phase: 'unavailable', message: 'Install Antigravity to sign in.' })
})

test('validates the current prompt, submits a bare code and verifies the saved login', async t => {
  const { provider, opened } = fixture(t)
  const flow = start(provider)
  assert.equal((await flow.waiting()).acceptsCode, true)
  assert.deepEqual(opened, [googleLink()])
  await assert.rejects(provider.submitCode('fake-code\nanother-command'), /code from the Antigravity page/)
  await provider.submitCode(CODE)
  assert.deepEqual(await flow.done, { hostId: HOST, phase: 'signedIn' })
  assert.deepEqual(flow.states.map(state => state.phase), ['waiting', 'verifying'])
  await assert.rejects(provider.submitCode(CODE), /no longer waiting/)
})

test('accepts a callback URL only for the pending login and expected redirect', async t => {
  const { provider } = fixture(t, { expected: CALLBACK_URL, legacy: true })
  const flow = start(provider)
  await flow.waiting()
  for (const wrong of [
    CALLBACK_URL.replace(NONCE, 'other-state'),
    CALLBACK_URL.replace('antigravity.google', 'other.test'),
    CALLBACK_URL + '&state=' + NONCE,
  ]) await assert.rejects(provider.submitCode(wrong), /code from the Antigravity page/)
  await provider.submitCode(CALLBACK_URL)
  assert.equal((await flow.done).phase, 'signedIn')
})

test('opens the supported loopback URL without asking for a code', async t => {
  const url = googleLink('http://127.0.0.1:8888/callback').replace('/o/oauth2/auth?', '/o/oauth2/v2/auth?')
  const { provider, opened } = fixture(t, { url, loopback: true, legacy: true })
  const flow = start(provider)
  assert.equal((await flow.waiting()).acceptsCode, false)
  assert.deepEqual(opened, [url])
  assert.equal((await flow.done).phase, 'signedIn')
})

test('rejects untrusted sign-in links without opening them', async t => {
  for (const url of [
    googleLink().replace('accounts.google.com', 'example.com'),
    googleLink() + '&state=second',
    googleLink('http://127.0.0.1:80/callback'),
    googleLink('https://antigravity.google/wrong'),
  ]) {
    const { provider, opened } = fixture(t, { url })
    const outcome = await start(provider).done
    assert.equal(outcome.phase, 'failed')
    assert.match(outcome.message, /does not recognise/)
    assert.deepEqual(opened, [])
  }
})

test('fails safely when the CLI rejects a code or exits without saving the login', async t => {
  for (const settings of [{ fail: true }, { skipSaving: true }]) {
    const { provider } = fixture(t, settings)
    const flow = start(provider)
    await flow.waiting()
    await provider.submitCode(CODE)
    const outcome = await flow.done
    assert.equal(outcome.phase, 'failed')
    assert.ok(!outcome.message.includes(CODE) && !outcome.message.includes(NONCE))
  }
})

test('shares one flow and kills the login process tree on Cancel', { timeout: 30_000 }, async t => {
  const { provider, helperPid } = fixture(t, { spawnHelper: true })
  let ready
  const waiting = new Promise(resolve => { ready = resolve })
  const registry = new AgentSignIn({ [HOST]: provider }, state => {
    if (state.phase !== 'starting') ready(state.phase)
  })
  t.after(() => registry.stopAll())
  const first = await registry.start(HOST)
  assert.equal(first.phase, 'starting')
  assert.equal(await registry.start(HOST), first)
  assert.equal(await waiting, 'waiting')
  const pid = Number(fs.readFileSync(helperPid, 'utf8'))
  assert.equal((await registry.cancel(HOST)).phase, 'signedOut')
  if (process.platform === 'win32') {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  }
  assert.equal((await registry.status(HOST)).phase, 'signedOut')
})

test('times out a login process that prints no link', async t => {
  const { provider, opened } = fixture(t, { hang: true, timeout: 150 })
  const outcome = await start(provider).done
  assert.equal(outcome.phase, 'failed')
  assert.match(outcome.message, /timed out/)
  assert.deepEqual(opened, [])
})

test('a signed-out Antigravity turn offers sign-in through either transport', async t => {
  const { root, launcher } = fixture(t)
  const runner = new DeliveryRunner(path.join(root, 'receipts'))
  t.after(() => runner.stopAll())
  for (const transport of ['acp', 'print']) {
    const run = await runner.start({
      workspaceId: 'ws', messageId: transport, hostId: HOST, rootPath: root, revision: 'initial', prompt: 'Hello',
      launcher, args: transport === 'acp' ? ['acp'] : ['-p', 'Hello'], transport,
      driver: agentDriver(HOST, transport),
      ...(transport === 'acp' ? { acp: { mcpServers: [] } } : {}),
    })
    const deadline = Date.now() + 15_000
    while (runner.list('ws').find(item => item.key === run.key)?.state !== 'failed') {
      assert.ok(Date.now() < deadline, 'signed-out turn did not fail')
      await delay(10)
    }
    const events = runner.events('ws', run.key)
    assert.equal(events.length, 1)
    assert.equal(events[0].signIn, HOST)
    assert.equal(events[0].kind, 'error')
    assert.doesNotMatch(fs.readFileSync(run.logPath, 'utf8'), /accounts\.google\.com|fixture-state/)
  }
})
