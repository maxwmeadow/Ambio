import assert from 'node:assert/strict'
import test from 'node:test'
import { CHAT_DELIVERY, CLI_CLIENTS } from '../agentDelivery.ts'
import { effectiveCapability, parseAgentRoutes, route, ROUTES, startsRemotely } from './routes.ts'

const claude = {
  client: 'claude-code', label: 'Claude Code CLI', canSteer: true,
  models: [{ id: 'opus', label: 'Opus', thinkingLevels: [{ id: 'high', label: 'High' }], defaultThinking: 'high' }],
  access: [{ id: 'confirm', label: 'Ask me', effective: 'read-only' }, { id: 'edits', label: 'Allow edits', effective: 'edits' }],
}

test('the agents a computer offers are read as they were sent', () => {
  assert.deepEqual(parseAgentRoutes([claude]), [claude])
})

test('a computer on an older Ambio answers in another shape, which reads as no answer', () => {
  // Before routes.list carried models and levels it answered with the routes table itself.
  assert.equal(parseAgentRoutes(ROUTES), undefined)
  assert.equal(parseAgentRoutes({ routes: [] }), undefined)
  assert.equal(parseAgentRoutes(undefined), undefined)
})

test('what a client cannot read is left out, and an agent with no level it may choose is dropped', () => {
  const [view] = parseAgentRoutes([{ ...claude, models: [...claude.models, { id: 7 }, { id: 'x', label: 'X', thinkingLevels: 'high', defaultThinking: 'max' }], access: [...claude.access, { id: 'root', label: 'Root', effective: 'everything' }] }])
  assert.deepEqual(view.models.map(model => model.id), ['opus', 'x'])
  assert.deepEqual(view.models[1], { id: 'x', label: 'X' })
  assert.deepEqual(view.access.map(level => level.id), ['confirm', 'edits'])
  assert.deepEqual(parseAgentRoutes([{ ...claude, access: [] }]), [])
})

test('an agent that offers no levels is kept when it says what it does without one', () => {
  const copilot = { client: 'copilot-cli', label: 'Copilot', models: [], access: [], unset: 'full', canSteer: false }
  assert.deepEqual(parseAgentRoutes([copilot]), [copilot])
  assert.deepEqual(parseAgentRoutes([{ ...copilot, unset: 'everything' }]), [])
})

test('every route Ambio runs declares its capabilities', () => {
  for (const client of [...CLI_CLIENTS.map(item => item.id), CHAT_DELIVERY]) assert.ok(route(client), `${client} has no capability object`)
  assert.equal(new Set(ROUTES.map(item => item.client)).size, ROUTES.length)
})

test('routes that cannot hold an agent to a lower level count as full access (plan §4.2)', () => {
  for (const client of ['cursor-cli', 'grok', 'devin-cli', 'muse']) {
    assert.equal(effectiveCapability(client), 'full', client)
    assert.equal(effectiveCapability(client, 'confirm'), 'full', client)
  }
  // Antigravity edits the project without asking even at Ask me, as installed.
  assert.deepEqual(['confirm', 'edits', 'auto', 'full', undefined].map(level => effectiveCapability('antigravity-cli', level)), ['edits', 'edits', 'commands', 'full', 'full'])
  assert.deepEqual(['confirm', 'edits', 'auto', 'full', undefined].map(level => effectiveCapability('copilot-cli', level)), ['read-only', 'edits', 'commands', 'full', 'full'])
  // Codex's Ask me runs commands inside its sandbox; Auto's reviewer may leave it.
  assert.equal(effectiveCapability('codex', 'confirm'), 'commands')
  assert.equal(effectiveCapability('codex', 'auto'), 'full')
  assert.equal(effectiveCapability('codex', 'edits'), 'full', 'a level the route does not offer counts as full')
  assert.equal(effectiveCapability(CHAT_DELIVERY), 'read-only')
})

test('a device may start Ambio chat conversations as well as agents', () => {
  assert.equal(startsRemotely(route(CHAT_DELIVERY)), true)
  assert.equal(startsRemotely(route('claude-code')), true)
})
