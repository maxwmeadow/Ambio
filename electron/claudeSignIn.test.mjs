import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentSignIn } from './agentSignIn.ts'
import { ClaudeSignIn } from './claudeSignIn.ts'

const host = 'claude-code'
const fakeCli = String.raw`
const fs = require('node:fs')
const readline = require('node:readline')
const [profile, mode, command, operation] = process.argv.slice(2)
if (command !== 'auth') process.exit(2)
if (operation === 'status') {
  const loggedIn = fs.existsSync(profile) || mode === 'api'
  console.log(JSON.stringify({ loggedIn, authMethod: mode === 'api' ? 'api_key' : 'claude.ai', apiProvider: 'firstParty',
    ...(loggedIn && mode !== 'api' ? { email: 'fixture@example.com', subscriptionType: 'pro' } : {}) }))
  process.exitCode = loggedIn ? 0 : 1
} else if (operation === 'login') {
  if (!process.argv.includes('--claudeai') || process.argv.includes('--email')) process.exit(2)
  console.log('https://evil.invalid/oauth?secret=discard')
  if (mode === 'failure') {
    console.error('Login failed. Try again at https://claude.com/oauth?token=NeverShowThis')
    process.exitCode = 1
  } else {
    fs.writeFileSync(profile + '.pid', String(process.pid))
    console.log('Visit https://claude.com/oauth?client_id=fixture-value')
    console.log('Paste code here if prompted > ')
    readline.createInterface({ input: process.stdin }).once('line', code => {
      if (code === 'fixture-code') fs.writeFileSync(profile, '')
      else process.exitCode = 1
      process.stdin.destroy()
    })
  }
} else if (operation === 'logout') {
  fs.unlinkSync(profile)
} else process.exit(2)
`

function setup(t, mode = 'normal') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-claude-sign-in-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'claude.cjs')
  const profile = path.join(directory, 'profile')
  fs.writeFileSync(file, fakeCli)
  const opened = []
  let active = false
  const provider = new ClaudeSignIn(() => ({ command: process.execPath, args: [file, profile, mode] }),
    async url => { opened.push(url) }, () => active)
  const states = []
  const listeners = new Map()
  const registry = new AgentSignIn({ [host]: provider }, state => {
    states.push(state)
    listeners.get(state.phase)?.(state)
  })
  t.after(() => registry.cancelAll())
  const until = (phase, matches = () => true) => new Promise(resolve => {
    listeners.set(phase, state => { if (matches(state)) resolve(state) })
  })
  return { registry, opened, states, until, profile, setActive: value => { active = value } }
}

test('Claude sign-in checks the native account, forwards the one-time code, verifies and signs out', { timeout: 12000 }, async t => {
  const { registry, opened, states, until, setActive } = setup(t)
  assert.equal((await registry.status(host)).phase, 'signedOut')
  const waiting = until('waiting', state => state.url && state.acceptsCode)
  const signedIn = until('signedIn')
  assert.equal((await registry.start(host)).phase, 'starting')
  assert.equal((await registry.start(host)).phase, 'starting')
  const page = await waiting
  assert.equal(page.acceptsCode, true)
  assert.deepEqual(opened, ['https://claude.com/oauth?client_id=fixture-value'])
  await assert.rejects(registry.submitCode(host, 'multi\nline'), /code from the sign-in page/)
  await registry.submitCode(host, 'fixture-code')
  const account = await signedIn
  assert.equal(account.account, 'fixture@example.com')
  assert.equal(account.plan, 'Pro')
  assert.equal(account.canSignOut, true)
  assert.equal(account.url, undefined)
  assert.ok(states.some(state => state.phase === 'verifying'))
  setActive(true)
  await assert.rejects(registry.signOut(host), /running turn first/)
  setActive(false)
  await registry.signOut(host)
  assert.equal((await registry.status(host)).phase, 'signedOut')
})

test('Claude sign-in cancellation waits for the CLI to exit', { timeout: 12000 }, async t => {
  const { registry, until, profile } = setup(t)
  const waiting = until('waiting')
  await registry.start(host)
  await waiting
  const pid = Number(fs.readFileSync(profile + '.pid', 'utf8'))
  await registry.cancel(host)
  assert.equal((await registry.status(host)).phase, 'signedOut')
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  await assert.rejects(registry.submitCode(host, 'fixture-code'), /No sign-in is waiting for a code/)
})

test('Claude sign-in redacts the provider URL and exposes no logout for API credentials', { timeout: 12000 }, async t => {
  const credentials = setup(t, 'api')
  const state = await credentials.registry.status(host)
  assert.equal(state.phase, 'signedIn')
  assert.equal(state.canSignOut, false)
  assert.equal(state.message, 'API credentials')
  await assert.rejects(credentials.registry.signOut(host), /managed outside Ambio/)
  const failure = setup(t, 'failure')
  const failed = failure.until('failed')
  await failure.registry.start(host)
  assert.equal((await failed).message, 'Login failed. Try again at [link]')
})
