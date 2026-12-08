import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResumeScheduler } from './resumeScheduler.ts'

const MINUTE = 60_000
const usage = { class: 'usage_limit', message: 'out', retryable: true }

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-resume-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let now = 1_000_000_000_000
  const resumed = []
  const file = path.join(dir, 'resume.json')
  const make = () => new ResumeScheduler({ file, now: () => now, resume: async entry => { resumed.push(entry) }, ...options })
  const scheduler = make()
  t.after(() => scheduler.dispose())
  return { scheduler, resumed, file, make, advance: ms => { now += ms }, now: () => now }
}

const input = (extra = {}) => ({ workspaceId: 'ws', kind: 'cli', threadId: 't1', client: 'claude-code', failedTurn: 'm1', failure: usage, ...extra })

test('a known reset continues the conversation a minute after it', async t => {
  const f = fixture(t)
  const resetAt = new Date(f.now() + 30 * MINUTE).toISOString()
  const entry = f.scheduler.schedule(input({ failure: { ...usage, resetAt }, model: 'opus', access: 'confirm' }))
  assert.equal(entry.state, 'scheduled')
  f.advance(30 * MINUTE)
  await f.scheduler.tick()
  assert.equal(f.resumed.length, 0)
  f.advance(MINUTE)
  await f.scheduler.tick()
  assert.equal(f.resumed.length, 1)
  assert.equal(f.resumed[0].model, 'opus')
  assert.equal(f.resumed[0].access, 'confirm')
  assert.deepEqual(f.scheduler.list(), [])
})

test('an unknown reset waits for the client\'s reading, then continues', async t => {
  let reading = { state: 'read', windows: [{ label: '5-hour', usedPercent: 100 }] }
  const f = fixture(t, { usage: async () => reading })
  f.scheduler.schedule(input())
  f.advance(15 * MINUTE)
  await f.scheduler.tick()
  assert.equal(f.resumed.length, 0)
  assert.equal(f.scheduler.list()[0].attempts, 1)
  reading = { state: 'read', windows: [{ label: '5-hour', usedPercent: 40 }] }
  f.advance(30 * MINUTE)
  await f.scheduler.tick()
  assert.equal(f.resumed.length, 1)
})

test('a reading that names the reset is used', async t => {
  const resetAt = new Date(1_000_000_000_000 + 2 * 60 * MINUTE).toISOString()
  const g = fixture(t, { usage: async () => ({ state: 'read', windows: [{ label: 'Weekly', usedPercent: 100, resetsAt: resetAt }] }) })
  g.scheduler.schedule(input())
  g.advance(15 * MINUTE)
  await g.scheduler.tick()
  assert.equal(g.scheduler.list()[0].resetAt, resetAt)
})

test('a person\'s own message cancels the plan, and a working conversation is never interrupted', async t => {
  let working = false
  const f = fixture(t, { working: () => working })
  f.scheduler.schedule(input({ failure: { ...usage, resetAt: new Date(f.now() + MINUTE).toISOString() } }))
  f.scheduler.cancel('ws', 't1')
  assert.deepEqual(f.scheduler.list(), [])
  f.scheduler.schedule(input({ failure: { ...usage, resetAt: new Date(f.now() + MINUTE).toISOString() } }))
  working = true
  f.advance(3 * MINUTE)
  await f.scheduler.tick()
  assert.equal(f.resumed.length, 0)
  assert.deepEqual(f.scheduler.list(), [])
})

test('the schedule survives a restart, and switching it off keeps the plan for later', async t => {
  const f = fixture(t)
  f.scheduler.setEnabled(false)
  const entry = f.scheduler.schedule(input({ failure: { ...usage, resetAt: new Date(f.now() + MINUTE).toISOString() } }))
  assert.equal(entry.state, 'off')
  const again = f.make()
  t.after(() => again.dispose())
  assert.equal(again.enabled, false)
  assert.equal(again.list().length, 1)
  f.advance(5 * MINUTE)
  await again.tick()
  assert.equal(f.resumed.length, 0)
  again.setEnabled(true)
  await again.tick()
  assert.equal(f.resumed.length, 1)
})

test('a resume that cannot start is retried, and nothing is planned for other failures', async t => {
  let fail = true
  const resumed = []
  const f = fixture(t, { resume: async entry => { if (fail) throw new Error('busy'); resumed.push(entry) } })
  assert.equal(f.scheduler.schedule(input({ failure: { class: 'auth', message: 'x', retryable: false } })), undefined)
  f.scheduler.schedule(input({ failure: { ...usage, resetAt: new Date(f.now() + MINUTE).toISOString() } }))
  f.advance(2 * MINUTE)
  await f.scheduler.tick()
  assert.equal(f.scheduler.list()[0].lastError, 'busy')
  fail = false
  f.advance(30 * MINUTE)
  await f.scheduler.tick()
  assert.equal(resumed.length, 1)
})
