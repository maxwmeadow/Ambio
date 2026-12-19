import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, randomBytes, generateKeyPairSync } from 'node:crypto'
import { LookoutSubscriptions } from './lookout.ts'
import { activityPayload, deliverActivity } from '../../relay/src/cloudflare/activity.ts'
import { lookoutUpdate, suggestedAnswer, waitingUpdate, workPhase } from '../../src/shared/remote/lookout.ts'

const question = { kind: 'question', id: 'Q1', askedAt: 10, workspaceId: 'p', questions: [
  { question: 'Where should drafts live?', options: [{ label: 'On iPhone' }, { label: 'Sync' }] },
] }
const watch = { bundle: 'com.maxwmeadow.ambio', conversation: 'Private conversation', turn: 't', token: 'aa'.repeat(32),
  key: randomBytes(32).toString('base64'), preview: true }
const summary = { id: watch.conversation, workspaceId: 'p', activeTurnId: 't' }

function fixture() {
  const frames = []
  const link = { state: { kind: 'online' }, activityBundle: watch.bundle, send: frame => frames.push(frame) }
  const grants = { read: true, approve: true, projects: ['p'] }
  const requests = []
  const subscriptions = new LookoutSubscriptions(() => link, {
    summary: id => id === summary.id ? summary : undefined, openAttention: () => requests,
  }, () => grants)
  const emit = (...changes) => subscriptions.changed(summary.id, changes.map(change => ({ change })))
  return { frames, link, grants, requests, subscriptions, emit }
}

function decrypt({ box }) {
  const bytes = Buffer.from(box, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(watch.key, 'base64'), bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString())
}

test('Live Activity shows only complete single questions with permission and previews', () => {
  const pending = { phase: 'waiting', at: 10 }
  for (const requests of [[{ ...question, deadline: 11 }], [{ ...question, kind: 'permission' }], [question, question],
    [{ ...question, questions: [{ ...question.questions[0], multiSelect: true }] }]]) {
    assert.deepEqual(waitingUpdate(requests, true, 12), pending)
  }
  assert.deepEqual(waitingUpdate([question], false, 12), pending)
  assert.deepEqual(waitingUpdate([question], true, 12).prompt.choices, ['On iPhone', 'Sync'])
  const described = { ...question.questions[0], options: [{ label: 'Yes', description: 'Changes all settings' }] }
  assert.deepEqual(waitingUpdate([{ ...question, questions: [described] }], true, 12).prompt.choices, [])
  assert.equal(workPhase({ tool: { name: 'Bash', input: 'npm test' } }), 'testing')
  const state = { summary, turns: [{ id: 't', at: 20, items: [{ tool: { name: 'Edit', input: 'private' } }] }], attention: [] }
  assert.deepEqual(lookoutUpdate(state, 't', false, 33), { phase: 'editing', at: 20 })
  assert.equal(lookoutUpdate(state, 'old', true, 33).phase, 'stopped')
})

test('a suggested answer cannot change targets or become an approval after unlock', () => {
  const state = { summary, attention: [{ ...question, deadline: 20 }] }
  const target = { ...watch, workspace: 'p' }
  const reply = { request: 'Q1', question: question.questions[0].question, choice: 'Sync' }
  assert.equal(suggestedAnswer(state, target, reply, 15).attentionId, 'Q1')
  for (const change of [{ request: 'Q2' }, { choice: 'yes' }, { question: 'Other?' }])
    assert.equal(suggestedAnswer(state, target, { ...reply, ...change }, 15), undefined)
  for (const change of [{ workspace: 'x' }, { conversation: 'other' }, { turn: 'next' }])
    assert.equal(suggestedAnswer(state, { ...target, ...change }, reply, 15), undefined)
  assert.equal(suggestedAnswer(state, target, reply, 20), undefined)
  state.attention[0].kind = 'permission'
  assert.equal(suggestedAnswer(state, target, reply, 15), undefined)
})

test('subscription needs a live grant, correct turn, topic and key, and stops on revocation', () => {
  const { subscriptions, grants, frames, emit } = fixture()
  for (const patch of [{ bundle: 'bad' }, { key: 'secret' }, { token: 'bad' }, { turn: 'old' }, { conversation: 'other' }])
    assert.equal(subscriptions.register('d', { ...watch, ...patch }).ok, false)
  assert.ok(subscriptions.register('d', watch).ok)
  grants.projects = []
  emit({ kind: 'conversation.updated' })
  assert.equal(subscriptions.register('d', watch).ok, false)
  grants.projects = ['p']
  emit({ kind: 'conversation.updated' })
  assert.equal(frames.length, 0)
})

test('background APNs payload has no readable question, title, ids or answer and suppresses repeats', () => {
  const { subscriptions, requests, frames, emit } = fixture()
  subscriptions.register('d', watch)
  requests.push(question)
  emit({ kind: 'attention.opened' })
  emit({ kind: 'conversation.updated' })
  assert.equal(frames.length, 1)
  assert.equal(frames[0].event, 'waiting')
  const payload = activityPayload(frames[0], 123)
  assert.equal(payload.aps.event, 'update')
  assert.equal(payload.aps['stale-date'], 1023)
  assert.equal(decrypt(payload.aps['content-state']).prompt.question, question.questions[0].question)
  for (const value of ['Where should', 'On iPhone', watch.conversation, watch.key]) assert.ok(!JSON.stringify(frames).includes(value))
  assert.equal(activityPayload({ ...frames[0], token: 'path/../' }, 123), undefined)
  subscriptions.clear()
})

test('a final push survives relay reconnect and never follows the next turn', () => {
  const { subscriptions, frames, emit, link } = fixture()
  subscriptions.register('d', watch)
  link.state.kind = 'offline'
  emit({ kind: 'turn.ended', turnId: 't', outcome: 'completed', at: 42 })
  emit({ kind: 'turn.started', turnId: 'next' })
  assert.equal(frames.length, 0)
  link.state.kind = 'online'
  subscriptions.flush()
  emit({ kind: 'turn.started', turnId: 'next' })
  assert.equal(frames.length, 1)
  assert.equal(frames[0].event, 'end')
  assert.deepEqual(decrypt(frames[0]), { phase: 'done', at: 42 })
})

test('APNs uses a scoped Live Activity topic and signed provider token, without a network request', async t => {
  const { subscriptions, frames, emit } = fixture()
  subscriptions.register('d', watch)
  emit({ kind: 'turn.ended', turnId: 't', outcome: 'failed', at: 42 })
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(''))
  const env = { APNS_BUNDLE: watch.bundle, APNS_TEAM_ID: 'TEAM', APNS_KEY_ID: 'KEY',
    APNS_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) }
  await deliverActivity({}, frames[0])
  await deliverActivity(env, frames[0])
  assert.equal(mock.mock.callCount(), 1)
  const [url, req] = mock.mock.calls[0].arguments
  assert.equal(url, 'https://api.push.apple.com/3/device/' + watch.token)
  assert.equal(req.headers['apns-topic'], watch.bundle + '.push-type.liveactivity')
  assert.equal(req.headers.authorization.split('.').length, 3)
  assert.equal(JSON.parse(req.body).aps.event, 'end')
})
