import assert from 'node:assert/strict'
import test from 'node:test'
import { CHAT_DELIVERY, CLI_CLIENTS } from '../agentDelivery.ts'
import { effectiveCapability, route, ROUTES, startsRemotely } from './routes.ts'

test('every route Ambio runs declares its capabilities', () => {
  for (const client of [...CLI_CLIENTS.map(item => item.id), CHAT_DELIVERY]) assert.ok(route(client), `${client} has no capability object`)
  assert.equal(new Set(ROUTES.map(item => item.client)).size, ROUTES.length)
})

test('routes that cannot hold an agent to a lower level count as full access (plan §4.2)', () => {
  for (const client of ['copilot-cli', 'cursor-cli', 'grok', 'devin-cli', 'muse']) {
    assert.equal(effectiveCapability(client), 'full', client)
    assert.equal(effectiveCapability(client, 'confirm'), 'full', client)
  }
  // Antigravity print takes only Full access; Ask me is its ACP route, which asks for everything.
  assert.equal(effectiveCapability('antigravity-cli'), 'full')
  assert.equal(effectiveCapability('antigravity-cli', 'confirm'), 'read-only')
  // Codex's Ask me runs commands inside its sandbox; Auto's reviewer may leave it.
  assert.equal(effectiveCapability('codex', 'confirm'), 'commands')
  assert.equal(effectiveCapability('codex', 'auto'), 'full')
  assert.equal(effectiveCapability('codex', 'edits'), 'full', 'a level the route does not offer counts as full')
  assert.equal(effectiveCapability(CHAT_DELIVERY), 'read-only')
})

test('Ambio chat conversations start on the computer for now', () => {
  assert.equal(startsRemotely(route(CHAT_DELIVERY)), false)
  assert.equal(startsRemotely(route('claude-code')), true)
})
