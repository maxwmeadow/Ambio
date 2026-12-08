import assert from 'node:assert/strict'
import test from 'node:test'

// A window with storage and the host's preferences bridge.
const items = new Map()
globalThis.localStorage = {
  get length() { return items.size },
  key: index => [...items.keys()][index] ?? null,
  getItem: key => (items.has(key) ? items.get(key) : null),
  setItem: (key, value) => { items.set(key, String(value)) },
  removeItem: key => { items.delete(key) },
}
const events = []
const sent = []
let onChanged
let hostAnswer = null
globalThis.window = {
  dispatchEvent: event => events.push(event.type),
  ambio: { agentPreferences: { get: async () => hostAnswer, set: async patch => { sent.push(patch); return null }, onChanged: callback => { onChanged = callback; return () => {} } } },
}
globalThis.Event = class { constructor(type) { this.type = type } }

const { startAgentPreferences } = await import('./agentPreferences.ts')

test('the first time the host has nothing, it takes what this desktop remembered, then this window follows the host', async () => {
  items.set('ambio:access:claude-code', 'auto')
  items.set('ambio:model:chat:openai', 'gpt-5')
  items.set('ambio:model:claude-code:thinking:opus', 'high')
  items.set('ambio:model:codex', '')
  items.set('unrelated', 'kept')
  hostAnswer = { access: {}, models: {}, thinking: {} }
  startAgentPreferences()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(sent, [{ access: { 'claude-code': 'auto' }, models: { 'chat:openai': 'gpt-5' }, thinking: { 'claude-code#opus': 'high' } }])

  // The phone chose another level and forgot the chat model.
  onChanged({ access: { 'claude-code': 'edits', codex: 'full' }, models: {}, thinking: { 'claude-code#opus': 'high' } })
  assert.equal(items.get('ambio:access:claude-code'), 'edits')
  assert.equal(items.get('ambio:access:codex'), 'full')
  assert.equal(items.has('ambio:model:chat:openai'), false)
  assert.equal(items.get('ambio:model:claude-code:thinking:opus'), 'high')
  assert.equal(items.get('unrelated'), 'kept')
  assert.ok(events.includes('ambio:access-changed') && events.includes('ambio:preferences-changed'))
  assert.equal(sent.length, 1)
})
