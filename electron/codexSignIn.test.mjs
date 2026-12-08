import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexSignIn } from './codexSignIn.ts'
import { AgentSignIn } from './agentSignIn.ts'
import { CodexAppServer } from './codexAppServer.ts'
import { agentDriver } from './agentDrivers.ts'

const fake = String.raw`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [log, store, optionsJson, command] = process.argv.slice(2)
const options = JSON.parse(optionsJson)
if (command !== 'app-server') process.exit(2)
const account = () => existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : null
const send = object => console.log(JSON.stringify(object))
const complete = (loginId, success, error = null) => {
  if (success) writeFileSync(store, JSON.stringify({ type: 'chatgpt', email: 'person@example.test', planType: 'plus' }))
  send({ method: 'account/login/completed', params: { loginId, success, error } })
}
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(log, JSON.stringify({ method, params }) + '\n')
  const reply = result => send({ id, result })
  const error = (code, message) => send({ id, error: { code, message } })
  switch (method) {
    case 'initialize': reply({ userAgent: 'codex-cli/0.162.1' }); break
    case 'account/read':
      if (options.readMissing) error(-32601, 'Method not found')
      else reply({ account: account(), requiresOpenaiAuth: options.requiresOpenaiAuth !== false })
      break
    case 'account/login/start': {
      if (options.loginMissing) { error(-32600, 'Invalid request: unknown variant \x60account/login/start\x60'); break }
      const device = params.type === 'chatgptDeviceCode'
      if (!device && options.busy) { error(-32603, 'failed to start login server: Port 127.0.0.1:1457 is already in use'); break }
      const loginId = device ? 'device' : 'browser'
      const url = options.url ?? 'https://auth.openai.com/authorize?state=test'
      if (options.early) complete(loginId, true)
      reply(device ? { type: params.type, loginId, verificationUrl: url, userCode: 'ABCD-1234' } : { type: params.type, loginId, authUrl: url })
      if (options.mismatch) complete('other', false)
      if ((!options.hold && !options.early) || options.finishDevice && device) {
        setTimeout(() => complete(loginId, !options.fail, options.fail ? 'Invalid response at https://auth.openai.com/?secret=test-token' : null), 20)
      }
      break
    }
    case 'account/login/cancel': reply({ status: 'canceled' }); complete(params.loginId, false); break
    case 'account/logout': writeFileSync(store, 'null'); reply({}); break
  }
})
`

function fixture(t, { account, active = () => false, env = {}, timeoutMs, ...options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ambio-codex-sign-in-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, 'codex.mjs'), log = join(dir, 'requests.jsonl'), store = join(dir, 'account.json')
  writeFileSync(script, fake)
  if (account) writeFileSync(store, JSON.stringify(account))
  const opened = []
  const provider = codexSignIn({
    launcher: () => ({ command: process.execPath, args: [script, log, store, JSON.stringify(options)] }),
    openBrowser: async url => { opened.push(url) },
    hasActiveRun: active,
    env: { ...process.env, OPENAI_API_KEY: '', CODEX_API_KEY: '', ...env },
    timeoutMs,
  })
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const start = (emit = () => {}, signal = new AbortController().signal) => provider.start(emit, signal)
  return { provider, opened, requests, start }
}

test('reads Codex status without refreshing credentials or creating a thread', async t => {
  const cases = [
    [{ type: 'chatgpt', email: 'person@example.test', planType: 'teamPlus' }, {}, { phase: 'signedIn', account: 'person@example.test', plan: 'Team Plus', canSignOut: true }],
    [{ type: 'apiKey' }, {}, { phase: 'signedIn', message: 'Codex uses an API key.', canSignOut: true }],
    [{ type: 'apiKey' }, { OPENAI_API_KEY: 'dummy' }, { phase: 'signedIn', message: 'Codex uses an API key.', canSignOut: false }],
    [{ type: 'amazonBedrock' }, {}, { phase: 'signedIn', message: 'Codex uses Amazon Bedrock.' }],
    [null, {}, { phase: 'signedOut' }],
  ]
  for (const [account, env, expected] of cases) {
    const { provider, requests } = fixture(t, { account, env })
    assert.deepEqual(await provider.status(), { hostId: 'codex', ...expected })
    assert.deepEqual(requests().map(({ method }) => method), ['initialize', 'initialized', 'account/read'])
    assert.deepEqual(requests().at(-1).params, { refreshToken: false })
  }
  const { provider } = fixture(t, { requiresOpenaiAuth: false })
  assert.equal((await provider.status()).phase, 'signedIn')
  const absent = codexSignIn({ launcher: () => undefined, openBrowser: async () => {}, hasActiveRun: () => false })
  assert.deepEqual(await absent.status(), { hostId: 'codex', phase: 'unavailable', message: 'Install Codex to sign in.' })
})

test('offers an update when Codex lacks the account methods', async t => {
  const { provider } = fixture(t, { readMissing: true })
  const { start } = fixture(t, { loginMissing: true })
  assert.match((await provider.status()).message, /^Update Codex/)
  assert.equal((await start()).phase, 'unavailable')
})

test('opens native login, ignores another completion and verifies the saved account', async t => {
  const { provider, opened, requests, start } = fixture(t, { mismatch: true })
  const phases = []
  const result = await start(state => phases.push(state.phase))
  assert.deepEqual(phases, ['waiting', 'verifying'])
  assert.deepEqual(opened, ['https://auth.openai.com/authorize?state=test'])
  assert.equal(result.account, 'person@example.test')
  assert.equal((await provider.status()).account, result.account)
  assert.deepEqual(requests().find(request => request.method === 'account/login/start').params, { type: 'chatgpt' })
})

test('accepts a completion that arrives before the start reply', async t => {
  const { start, opened } = fixture(t, { early: true })
  assert.equal((await start()).phase, 'signedIn')
  assert.deepEqual(opened, [])
})

test('keeps OAuth data out of sign-in failures', async t => {
  const { start } = fixture(t, { fail: true })
  const result = await start()
  assert.equal(result.phase, 'failed')
  assert.doesNotMatch(JSON.stringify(result), /https|secret|test-token/)
})

test('cancels its own login and returns to the status reported by Codex', async t => {
  const { start, requests } = fixture(t, { hold: true })
  const abort = new AbortController()
  const result = await start(state => { if (state.phase === 'waiting') abort.abort() }, abort.signal)
  assert.equal(result.phase, 'signedOut')
  assert.deepEqual(requests().find(request => request.method === 'account/login/cancel').params, { loginId: 'browser' })
})

test('times out and cancels its login', async t => {
  const { start, requests } = fixture(t, { hold: true, timeoutMs: 600 })
  const result = await start()
  assert.equal(result.phase, 'failed')
  assert.match(result.message, /timed out/)
  assert.equal(requests().filter(request => request.method === 'account/login/cancel').length, 1)
})

test('falls back to a device code when the callback port is busy', async t => {
  const { start, requests } = fixture(t, { busy: true })
  const events = []
  assert.equal((await start(state => events.push(state))).phase, 'signedIn')
  assert.equal(events[0].userCode, 'ABCD-1234')
  assert.equal(events[0].canUseDeviceCode, undefined)
  assert.deepEqual(requests().filter(request => request.method === 'account/login/start').map(request => request.params.type), ['chatgpt', 'chatgptDeviceCode'])
})

test('the registry switches a waiting browser login to a device code', async t => {
  const { provider, opened, requests } = fixture(t, { hold: true, finishDevice: true })
  const deviceFlow = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { void registry.cancelAll(); reject(new Error('Timed out waiting for device sign-in.')) }, 15000)
    const registry = new AgentSignIn({ codex: provider }, state => {
      if (state.canUseDeviceCode) registry.start('codex', 'device-code')
      if (state.phase === 'signedIn') { clearTimeout(timer); resolve(state) }
    })
    assert.equal(registry.start('codex').phase, 'starting')
    assert.equal(registry.start('codex').phase, 'starting')
  })
  assert.equal((await deviceFlow).phase, 'signedIn')
  assert.equal(opened.length, 2)
  assert.deepEqual(requests().filter(request => request.method.startsWith('account/login/')).map(request => request.params), [
    { type: 'chatgpt' }, { loginId: 'browser' }, { type: 'chatgptDeviceCode' },
  ])
})

test('rejects unexpected origins before opening or exposing a link', async t => {
  for (const url of ['https://auth.openai.com.example.test/', 'http://auth.openai.com/', 'https://other:secret@auth.openai.com/']) {
    const { start, opened, requests } = fixture(t, { url, hold: true })
    const events = []
    assert.equal((await start(state => events.push(state))).phase, 'failed')
    assert.deepEqual(opened, [])
    assert.deepEqual(events, [])
    assert.ok(requests().some(request => request.method === 'account/login/cancel'))
  }
})

test('signs out saved accounts and refuses sign-out during a turn or for an environment key', async t => {
  const { provider, requests } = fixture(t, { account: { type: 'apiKey' } })
  assert.equal((await provider.signOut()).phase, 'signedOut')
  assert.deepEqual(requests().slice(-3).map(({ method }) => method), ['account/read', 'account/logout', 'account/read'])
  const { provider: active } = fixture(t, { active: () => true })
  await assert.rejects(active.signOut(), /Stop Codex/)
  const { provider: env, requests: envRequests } = fixture(t, { account: { type: 'apiKey' }, env: { CODEX_API_KEY: 'dummy' } })
  assert.equal((await env.signOut()).phase, 'failed')
  assert.ok(!envRequests().some(request => request.method === 'account/logout'))
})

test('marks native structured auth failures and the terminal Exec failure', async () => {
  const events = []
  const client = new CodexAppServer({
    cwd: tmpdir(), readOnly: false, prompt: 'Reply OK.', onSession() {}, onEvent: event => events.push(event),
    send(line) {
      const request = JSON.parse(line)
      const reply = result => client.receive(JSON.stringify({ id: request.id, result }))
      if (request.method === 'initialize') reply({ userAgent: 'codex-cli/0.162.1' })
      if (request.method === 'thread/start') reply({ thread: { id: 'thread' } })
      if (request.method === 'turn/start') {
        reply({ turn: { id: 'turn' } })
        const error = { message: 'upstream auth failure', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }
        client.receive(JSON.stringify({ method: 'error', params: { threadId: 'thread', turnId: 'turn', error, willRetry: false } }))
        client.receive(JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'failed', error } } }))
      }
    },
  })
  assert.equal((await client.run()).stopReason, 'failed')
  assert.deepEqual(events, [{ kind: 'error', text: 'Sign in to Codex and try again.', signIn: 'codex' }])
  const driver = agentDriver('codex')
  const message = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header'
  assert.equal(driver.read(JSON.stringify({ type: 'turn.failed', error: { message } })).events[0].signIn, 'codex')
  assert.equal(driver.read(JSON.stringify({ type: 'error', message: 'Reconnecting... ' + message })).events[0].signIn, undefined)
})
