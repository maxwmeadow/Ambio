import test from 'node:test'
import assert from 'node:assert/strict'
import { AgentSignIn } from './agentSignIn.ts'

test('only registered sign-in hosts are advertised', () => {
  const registry = new AgentSignIn({ codex: {} }, () => {})
  assert.equal(registry.supports('codex'), true)
  assert.equal(registry.supports('claude-code'), false)
  assert.equal(registry.supports('grok'), false)
})

test('status checks share a cache until a new run rejects the cached account', async () => {
  const signedIn = { hostId: 'codex', phase: 'signedIn' }
  const signedOut = { hostId: 'codex', phase: 'signedOut' }
  let reads = 0
  const registry = new AgentSignIn({
    codex: { status: async () => reads++ === 0 ? signedIn : signedOut },
  }, () => {})

  assert.deepEqual(await Promise.all([registry.status('codex'), registry.status('codex')]), [signedIn, signedIn])
  assert.deepEqual(await registry.status('codex'), signedIn)
  assert.equal(reads, 1)

  registry.accountRejected('codex')
  assert.deepEqual(await registry.status('codex'), signedOut)
  registry.accountRejected('codex')
  assert.deepEqual(await registry.status('codex'), signedOut)
  assert.equal(reads, 2)
})
