import assert from 'node:assert/strict'
import test from 'node:test'
import { GIVE_UP_MS, ReachTracker, reachWord, SETTLE_MS } from './reach.ts'

function setup() {
  let now = 0
  let timer
  const said = []
  const tracker = new ReachTracker(reach => said.push(reach), {
    now: () => now,
    setTimeout: (fn, ms) => (timer = { fn, at: now + ms }),
    clearTimeout: handle => { if (timer === handle) timer = undefined },
  })
  const pass = ms => {
    const until = now + ms
    if (timer && timer.at <= until) { const { fn, at } = timer; timer = undefined; now = at; fn() }
    now = until
  }
  return { tracker, pass, said, last: () => said.at(-1)?.state ?? 'trying' }
}
const connecting = attempt => ({ kind: 'connecting', attempt })
const failed = { kind: 'offline', retryAt: 1 }
const online = { kind: 'online', route: 'ws://pc', grants: {} }

test('retries that hang do not keep a sleeping computer looking like it is connecting', () => {
  const { tracker, pass, last } = setup()
  tracker.status({ kind: 'offline' })
  tracker.status(connecting(1))
  pass(8000)
  assert.equal(last(), 'trying')
  tracker.status(failed)
  pass(0)
  assert.equal(last(), 'unreachable')
  tracker.status(connecting(2))
  tracker.status(failed)
  assert.equal(last(), 'unreachable', 'the retries behind it stay quiet')
  tracker.status(online)
  assert.equal(last(), 'connected')
})

test('several hanging routes are given up on by the deadline', () => {
  const { tracker, pass, last } = setup()
  tracker.status(connecting(1))
  pass(8000)
  tracker.status(connecting(2))
  pass(GIVE_UP_MS - 8000)
  assert.equal(last(), 'unreachable')
})

test('a first try refused while the network wakes up is not a failure yet', () => {
  const { tracker, pass, said, last } = setup()
  tracker.status(connecting(1))
  pass(50)
  tracker.status(failed)
  pass(500)
  tracker.status(connecting(2))
  pass(300)
  tracker.status(online)
  assert.deepEqual(said.map(reach => reach.state), ['connected'])

  const refused = setup()
  refused.tracker.status(connecting(1))
  refused.tracker.status(failed)
  refused.pass(1000)
  refused.tracker.status(connecting(2))
  refused.tracker.status(failed)
  refused.pass(SETTLE_MS - 1000)
  assert.equal(refused.last(), 'unreachable', 'the wait does not start over with every retry')
  assert.equal(last(), 'connected')
})

test('a drop and coming back to the app both try again, with time to answer', () => {
  const { tracker, pass, last } = setup()
  tracker.status(online)
  pass(60_000)
  tracker.status(connecting(1))
  assert.equal(last(), 'trying')
  pass(GIVE_UP_MS)
  assert.equal(last(), 'unreachable')
  tracker.retry()
  assert.equal(last(), 'trying')
  pass(GIVE_UP_MS)
  assert.equal(last(), 'unreachable')
})

test('a refused pairing stays refused, and a paused relay still counts as connected', () => {
  const { tracker, pass, said, last } = setup()
  tracker.status({ kind: 'unpaired', message: 'Pair again' })
  tracker.retry()
  pass(GIVE_UP_MS)
  assert.equal(last(), 'unreachable')
  assert.equal(reachWord(said.at(-1)), 'Not paired')

  const paused = setup()
  paused.tracker.status({ kind: 'offline', retryAt: 1, error: { code: 'relay-paused', message: '' } })
  assert.equal(paused.last(), 'connected')
})
