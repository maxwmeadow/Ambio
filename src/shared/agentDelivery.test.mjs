import assert from 'node:assert/strict'
import test from 'node:test'
import { NO_DELIVERY, chooseDeliveryHost } from './agentDelivery.ts'
import { APP_CLIENTS, CLI_CLIENTS, accessAtMost } from './agentDelivery.ts'
import { agentDriver } from '../../electron/agentDrivers.ts'

const host = (id, available = true, route = 'run') => ({ id, label: id, route, available, detail: '' })
const hosts = [host('claude-code'), host('cursor-cli'), host('codex', false), host('cursor', true, 'open')]

test('a new request starts where the last one in this project went', () => {
  assert.equal(chooseDeliveryHost({ hosts, remembered: 'cursor-cli', liveIds: ['claude-code'], installedIds: ['claude-code'] }), 'cursor-cli')
  assert.equal(chooseDeliveryHost({ hosts, remembered: '@chat:openai', liveIds: ['claude-code'], installedIds: [] }), '@chat')
  assert.equal(chooseDeliveryHost({ hosts, remembered: '@chat', liveIds: ['claude-code'], installedIds: [] }), '@chat')
  // A team stays chosen; the message box starts it on a lead that can run.
  assert.equal(chooseDeliveryHost({ hosts, remembered: 'team:opus-lead', liveIds: ['claude-code'], installedIds: [] }), 'team:opus-lead')
})

test('a remembered agent that can no longer receive falls back to a connected one', () => {
  assert.equal(chooseDeliveryHost({ hosts, remembered: 'codex', liveIds: [], installedIds: ['cursor-cli'] }), 'cursor-cli')
  assert.equal(chooseDeliveryHost({ hosts, remembered: 'gone', liveIds: ['cursor-cli'], installedIds: [] }), 'cursor-cli')
})

test('with no history, an agent connected now beats one that is only installed', () => {
  assert.equal(chooseDeliveryHost({ hosts, remembered: null, liveIds: ['cursor-cli'], installedIds: ['claude-code', 'cursor-cli'] }), 'cursor-cli')
  assert.equal(chooseDeliveryHost({ hosts, remembered: null, liveIds: ['unknown'], installedIds: ['claude-code', 'cursor-cli'] }), 'claude-code')
})

test('an agent in another app is never where a message goes (DECISIONS 2026-11-16)', () => {
  assert.equal(chooseDeliveryHost({ hosts, remembered: 'cursor', liveIds: ['cursor'], installedIds: ['cursor'] }), 'claude-code')
  assert.equal(chooseDeliveryHost({ hosts: [host('cursor', true, 'open')], remembered: 'cursor', liveIds: ['cursor'], installedIds: ['cursor'] }), NO_DELIVERY)
})

test('with nothing set up, the first agent Ambio can run is chosen, else none', () => {
  assert.equal(chooseDeliveryHost({ hosts, remembered: null, liveIds: [], installedIds: [] }), 'claude-code')
  assert.equal(chooseDeliveryHost({ hosts: [], remembered: 'cursor-cli', liveIds: [], installedIds: [] }), NO_DELIVERY)
})

test('an agent that only reaches Ambio through its app is blocked until Ambio is added there', async () => {
  const { deliveryReadiness, RUN_NEEDS_INSTALL } = await import('./agentDelivery.ts')
  const hosts = [
    { id: 'antigravity-cli', label: 'Antigravity CLI', route: 'run', available: true },
    { id: 'claude-code', label: 'Claude Code CLI', route: 'run', available: true },
  ]
  const readiness = installedIds => deliveryReadiness({ hostId: 'antigravity-cli', hosts, installedIds })
  assert.equal(RUN_NEEDS_INSTALL['antigravity-cli'].installer, 'antigravity')
  assert.equal(readiness([]).tone, 'blocked')
  assert.match(readiness([]).text, /Add Ambio to Antigravity/)
  assert.equal(readiness([]).fixLabel, 'Set up Antigravity')
  assert.equal(readiness(['antigravity']).tone, 'ready')
  // Ambio in Antigravity's settings is enough, before this project has its
  // rule file or the app its skills (a new project, 2026-11-10).
  assert.equal(deliveryReadiness({ hostId: 'antigravity-cli', hosts, installedIds: [], configuredIds: ['antigravity'] }).tone, 'ready')
  // Claude Code is handed Ambio's server on its command line: nothing to install.
  assert.equal(deliveryReadiness({ hostId: 'claude-code', hosts, installedIds: [] }).tone, 'ready')
  // No agent chosen: nothing can be sent until one is.
  assert.equal(deliveryReadiness({ hostId: '', hosts, installedIds: [] }).tone, 'blocked')
})
test('setup and Settings classify launch support without depending on successful CLI discovery', () => {
  for (const { id } of CLI_CLIENTS) assert.ok(agentDriver(id), `shared launch capability lacks a driver: ${id}`)
  for (const id of ['grok', 'muse']) assert.ok(CLI_CLIENTS.some(client => client.id === id), id)
  for (const id of ['cursor', 'claude-desktop']) {
    assert.equal(CLI_CLIENTS.some(client => client.id === id), false)
    assert.ok(APP_CLIENTS.some(client => client.id === id), id)
  }
})

test('a team task steps down to the most its agent offers, never above the lead', () => {
  // Antigravity's Gemini connection offers Ask me and Full access; under an Auto lead it asks.
  assert.equal(accessAtMost('auto', agentDriver('antigravity-cli', 'acp').access), 'ask')
  assert.equal(accessAtMost('full', agentDriver('antigravity-cli', 'acp').access), 'full')
  assert.equal(accessAtMost('auto', ['full']), undefined)
  assert.equal(accessAtMost('edits', ['ask', 'auto', 'full']), 'ask')
})
