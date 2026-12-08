import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAgentRoutes, ROUTES } from './routes.ts'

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
