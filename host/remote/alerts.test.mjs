import assert from 'node:assert/strict'
import { createDecipheriv, generateKeyPairSync, randomBytes } from 'node:crypto'
import test from 'node:test'
import { PhoneAlerts } from './alerts.ts'
import { alertPayload, deliverAlert } from '../../relay/src/cloudflare/alert.ts'
import { alertText, firstWords } from '../../src/shared/remote/alerts.ts'

const BUNDLE = 'com.maxwmeadow.ambio'
const target = { token: 'ab'.repeat(32), key: randomBytes(32).toString('base64'), bundle: BUNDLE }

function open(box, key = target.key) {
  const bytes = Buffer.from(box, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString())
}

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const clock = { now: 1_000_000 }
  const frames = []
  const link = { state: { kind: 'online' }, activityBundle: BUNDLE, alerts: true, send: frame => frames.push(frame) }
  const summaries = new Map(['a', 'b', 'c'].map(id => [id, { id, workspaceId: 'p', title: `Title ${id}`, client: 'claude-code', status: 'idle' }]))
  const requests = new Map()
  const seen = new Map()
  const delegated = new Set()
  const device = { id: 'd', name: 'Phone', grants: { read: true, projects: ['p'] } }
  const devices = {
    list: () => [device], active: () => (device.revoked ? undefined : device),
    setPush: (_id, push) => { if (push) device.push = push; else delete device.push },
  }
  const alerts = new PhoneAlerts({
    link: () => link, devices, host: 'HOST', projectName: () => 'Radial', now: () => clock.now,
    store: { summary: id => summaries.get(id), openAttention: id => requests.get(id) ?? [], seen: () => seen },
    delegated: (_workspace, id) => delegated.has(id),
  })
  const ended = (id, outcome = 'completed', answer = 'All **done**.', at = clock.now) => alerts.changed(id, [{ change: { kind: 'turn.ended', turnId: `t${id}`, at, outcome, answer } }])
  const asks = (id, request = {}) => {
    const attention = { id: `q${id}`, kind: 'permission', title: 'Run npm test', workspaceId: 'p', askedAt: clock.now, ...request }
    requests.set(id, [attention])
    alerts.changed(id, [{ change: { kind: 'attention.opened', attention } }])
  }
  const settle = () => t.mock.timers.tick(1600)
  return { alerts, clock, frames, link, summaries, requests, seen, delegated, device, ended, asks, settle }
}

test('a finished turn tells the phone, in words only it can read', t => {
  const { alerts, frames, ended, settle } = fixture(t)
  assert.deepEqual(alerts.register('d', target), { ok: true, result: { delivers: true } })
  ended('a')
  assert.equal(frames.length, 0)
  settle()
  assert.equal(frames.length, 1)
  assert.equal(frames[0].kind, 'finished')
  assert.deepEqual(open(frames[0].box), { title: 'Title a', subtitle: 'Radial', body: 'All done.', host: 'HOST', workspace: 'p', conversation: 'a' })
  const readable = JSON.stringify({ ...frames[0], box: '' })
  for (const secret of ['Title a', 'Radial', 'done.', target.key]) assert.ok(!readable.includes(secret))
})

test('a replay, a stopped turn, one that carried on and an agent’s own session say nothing', t => {
  const { alerts, clock, frames, summaries, delegated, ended, settle } = fixture(t)
  alerts.register('d', target)
  ended('a', 'completed', 'Old', clock.now - 3 * 60_000)
  ended('a', 'stopped')
  summaries.get('b').status = 'running'
  ended('b')
  delegated.add('c')
  ended('c')
  settle()
  assert.equal(frames.length, 0)
})

test('a request alerts unless it was answered first, and a read reply does not', t => {
  const { alerts, clock, frames, requests, seen, ended, asks, settle } = fixture(t)
  alerts.register('d', target)
  asks('a')
  requests.set('a', [])
  seen.set('b', clock.now)
  ended('b')
  settle()
  assert.equal(frames.length, 0)
  asks('a')
  settle()
  assert.equal(open(frames[0].box).body, 'Claude Code needs your approval: Run npm test')
})

test('several at once are one alert, and a conversation speaks once', t => {
  const { alerts, frames, ended, asks, settle } = fixture(t)
  alerts.register('d', target)
  ended('a')
  asks('a')
  settle()
  assert.equal(open(frames[0].box).conversation, 'a')
  assert.equal(frames[0].kind, 'waiting')
  ended('b'); ended('c', 'failed'); asks('a')
  settle()
  assert.equal(frames.length, 2)
  assert.deepEqual(open(frames[1].box), { title: '3 conversations', body: '1 needs you, 1 finished, 1 couldn’t finish', host: 'HOST' })
  assert.notEqual(frames[0].collapse, frames[1].collapse)
})

test('the phone’s choices, its projects and its pairing are checked when the alert is sent', t => {
  const { alerts, frames, device, ended, settle } = fixture(t)
  alerts.register('d', { ...target, choices: { finished: false } })
  ended('a')
  settle()
  alerts.register('d', target)
  device.grants.projects = []
  ended('a')
  settle()
  device.grants.projects = ['p']
  device.revoked = true
  ended('a')
  settle()
  assert.equal(frames.length, 0)
  device.revoked = false
  alerts.register('d', { stop: true })
  ended('a')
  settle()
  assert.equal(frames.length, 0)
  for (const bad of [{ token: 'x' }, { key: 'x' }, { bundle: '' }]) assert.equal(alerts.register('d', { ...target, ...bad }).ok, false)
})

test('alerts wait for the relay, not for ever, and a relay without a push key offers none', t => {
  const { alerts, clock, frames, link, ended, asks, settle } = fixture(t)
  link.state.kind = 'connecting'
  assert.deepEqual(alerts.register('d', target).result, { delivers: null })
  ended('a')
  asks('b')
  settle()
  assert.equal(frames.length, 0)
  clock.now += 11 * 60_000
  link.state.kind = 'online'
  alerts.flush()
  assert.equal(frames.length, 1)
  assert.equal(open(frames[0].box).conversation, 'b')
  assert.ok(alerts.tellsOfWaiting('d'))
  link.alerts = false
  assert.deepEqual(alerts.register('d', target).result, { delivers: false })
  assert.ok(!alerts.tellsOfWaiting('d'))
  ended('a')
  settle()
  assert.equal(frames.length, 1)
})

test('a removed app is forgotten', t => {
  const { alerts, device } = fixture(t)
  alerts.register('d', target)
  alerts.gone('cd'.repeat(32))
  assert.ok(device.push)
  alerts.gone(target.token)
  assert.equal(device.push, undefined)
})

test('words: questions, plain first lines, and a size Apple takes', () => {
  assert.equal(firstWords('```sh\nls\n```\n\n## Three [things](x) are `left`\n\nMore'), 'Three things are left')
  assert.equal(firstWords('| a | b |\n|---|---|\n\nAfter'), 'After')
  const summary = { id: 'a', workspaceId: 'p', client: 'codex', title: '🎉'.repeat(200) }
  const request = { kind: 'question', questions: [{ question: '設'.repeat(1500) }] }
  const { text } = alertText([{ kind: 'waiting', summary, request }], 'H'.repeat(32), () => 'プ'.repeat(90))
  assert.match(text.body, /^Codex asks: 設+…$/)
  const box = Buffer.alloc(Buffer.byteLength(JSON.stringify(text)) + 28).toString('base64')
  const payload = alertPayload({ t: 'alert', token: target.token, kind: 'waiting', collapse: 'c'.repeat(32), box, expires: 1 })
  assert.ok(payload, 'the relay takes the longest alert')
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 4096)
})

test('the relay adds only generic words, and says when an address is gone', async t => {
  const frame = { t: 'alert', token: target.token, kind: 'waiting', collapse: 'c'.repeat(32), box: Buffer.alloc(60).toString('base64'), expires: Math.floor(Date.now() / 1000) + 60 }
  const env = { APNS_BUNDLE: BUNDLE, APNS_TEAM_ID: 'TEAM', APNS_KEY_ID: 'KEYA',
    APNS_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) }
  let answer = () => new Response('')
  const mock = t.mock.method(globalThis, 'fetch', async () => answer())
  t.mock.method(console, 'warn', () => {})
  assert.deepEqual(await deliverAlert({}, frame), { gone: false })
  assert.equal(mock.mock.callCount(), 0)
  assert.deepEqual(await deliverAlert(env, frame), { gone: false })
  const [url, { headers, body }] = mock.mock.calls[0].arguments
  assert.equal(url, 'https://api.push.apple.com/3/device/' + target.token)
  assert.equal(headers['apns-topic'], BUNDLE)
  assert.equal(headers['apns-push-type'], 'alert')
  assert.deepEqual(JSON.parse(body), { aps: { alert: { title: 'Ambio', body: 'An agent needs you.' }, sound: 'default', 'mutable-content': 1 }, box: frame.box })
  answer = () => Response.json({ reason: 'Unregistered' }, { status: 410 })
  assert.deepEqual(await deliverAlert(env, frame), { gone: true })
  answer = () => Response.json({ reason: 'TooManyRequests' }, { status: 429 })
  assert.deepEqual(await deliverAlert(env, frame), { gone: false })
  for (const bad of [{ kind: 'toString' }, { token: '../x' }, { collapse: 'x y' }, { box: 'plain words' }]) assert.equal(alertPayload({ ...frame, ...bad }), undefined)
})
