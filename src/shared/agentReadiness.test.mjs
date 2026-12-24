import assert from 'node:assert/strict'
import test from 'node:test'
import { agentReadiness, chatProviderUsable, chatReadiness, deliveryReadiness } from './agentReadiness.ts'

const claude = { id: 'claude-code', label: 'Claude Code CLI', route: 'run', available: true, detail: '', signIn: 'claude-code' }
const cursor = { id: 'cursor-cli', label: 'Cursor CLI', route: 'run', available: true, detail: '' }
const signedIn = { phase: 'signedIn' }
const look = facts => { const { state, tone } = agentReadiness(facts); return [state, tone] }

test('the color says whether an agent can take a message now', () => {
  assert.deepEqual(look({}), ['checking', 'off'])
  assert.deepEqual(look({ host: claude }), ['checking', 'off'])
  assert.deepEqual(look({ host: claude, signIn: signedIn }), ['ready', 'ready'])
  assert.deepEqual(look({ host: claude, signIn: { phase: 'signedOut' } }), ['signIn', 'attention'])
  assert.deepEqual(look({ host: claude, signIn: { phase: 'waiting' } }), ['signingIn', 'attention'])
  assert.deepEqual(look({ host: { ...claude, available: false } }), ['missing', 'off'])
  assert.deepEqual(look({ host: { ...claude, available: false, discoveryError: 'gone' } }), ['broken', 'broken'])
  assert.deepEqual(look({ host: claude, signIn: signedIn, startError: 'bad build' }), ['broken', 'broken'])
})

test('whether Ambio is in the person’s own sessions never changes it', () => {
  for (const toolSetup of [undefined, 'missing', 'unavailable', 'configured'])
    assert.deepEqual(look({ host: claude, signIn: signedIn, toolSetup }), ['ready', 'ready'])
})

test('an agent that reads Ambio from its app needs it there', () => {
  const worked = { ...cursor, worked: true }
  assert.deepEqual(look({ host: worked }), ['checking', 'off'])
  assert.deepEqual(look({ host: worked, toolSetup: 'missing' }), ['needsApp', 'attention'])
  assert.deepEqual(look({ host: worked, toolSetup: 'configured' }), ['ready', 'ready'])
})

test('an agent whose sign-in cannot be checked is ready once it has answered here', () => {
  const agent = { ...claude, id: 'grok', signIn: undefined }
  assert.deepEqual(look({ host: agent }), ['untested', 'attention'])
  assert.deepEqual(look({ host: { ...agent, worked: true } }), ['ready', 'ready'])
  assert.deepEqual(look({ host: agent, test: { state: 'answered' } }), ['ready', 'ready'])
  assert.deepEqual(look({ host: agent, test: { state: 'sending' } }), ['testing', 'attention'])
  const failed = agentReadiness({ host: { ...agent, worked: true }, test: { state: 'failed', error: 'no plan' } })
  assert.deepEqual([failed.state, failed.tone, failed.error], ['broken', 'broken', 'no plan'])
  assert.deepEqual(look({ host: claude, signIn: { phase: 'unavailable' } }), ['untested', 'attention'])
})

test('Ambio chat is ready with a service it can use', () => {
  assert.equal(chatReadiness(undefined).state, 'checking')
  assert.equal(chatReadiness([]).tone, 'attention')
  assert.equal(chatReadiness([{ hasKey: false, baseUrl: 'https://api.openai.com/v1' }]).tone, 'attention')
  assert.equal(chatReadiness([{ hasKey: true, baseUrl: 'https://api.openai.com/v1' }]).tone, 'ready')
  assert.equal(chatProviderUsable({ hasKey: false, baseUrl: 'http://localhost:11434/v1' }), true)
  assert.equal(chatProviderUsable({ hasKey: false, baseUrl: 'http://localhost.example.com/v1' }), false)
})

test('the message box warns about what stops a message, and never holds back an untested agent', () => {
  const tone = facts => deliveryReadiness({ hostId: claude.id, hosts: [claude], ...facts }).tone
  assert.equal(tone({}), 'neutral')
  assert.equal(tone({ signIn: signedIn }), 'ready')
  assert.equal(tone({ signIn: { phase: 'signedOut' } }), 'attention')
  assert.equal(tone({ signIn: signedIn, startError: 'bad build' }), 'attention')
  assert.equal(deliveryReadiness({ hostId: 'grok', hosts: [{ ...claude, id: 'grok', signIn: undefined }] }).tone, 'ready')
})
