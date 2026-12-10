import assert from 'node:assert/strict'
import test from 'node:test'
import { accessNote, choiceFor, fixedAccess, rememberedPatch, startingAgent } from './turnChoice.ts'

const claude = {
  client: 'claude-code', label: 'Claude Code CLI', canSteer: true,
  models: [{ id: 'opus', label: 'Opus', thinkingLevels: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }], defaultThinking: 'medium' }, { id: 'sonnet', label: 'Sonnet' }],
  access: [{ id: 'confirm', label: 'Ask me', effective: 'read-only' }, { id: 'edits', label: 'Allow edits', effective: 'edits' }],
}
const codex = { ...claude, client: 'codex', label: 'Codex' }
const none = { access: {}, models: {}, thinking: {} }

test('an agent starts from what the person chose on any device, and no level is chosen for them', () => {
  assert.deepEqual(choiceFor(claude, none), { client: 'claude-code', plan: false })
  const chosen = { access: { 'claude-code': 'edits' }, models: { 'claude-code': 'opus' }, thinking: { 'claude-code#opus': 'high' } }
  assert.deepEqual(choiceFor(claude, chosen), { client: 'claude-code', plan: false, model: 'opus', thinking: 'high', access: 'edits' })
  // What this conversation last used wins; an effort the model lacks falls back to the remembered one.
  assert.deepEqual(choiceFor(claude, chosen, { model: 'opus', thinking: 'max', access: 'confirm' }), { client: 'claude-code', plan: false, model: 'opus', thinking: 'high', access: 'confirm' })
})

test('a level above this phone\'s limit is not used, and the phone says why', () => {
  const desktop = { ...none, access: { 'claude-code': 'full' } }
  assert.equal(choiceFor(claude, desktop).access, undefined)
  assert.match(accessNote(claude, desktop), /more than this phone may allow/)
  assert.equal(accessNote(claude, { ...none, access: { 'claude-code': 'edits' } }), undefined)
})

test('the agent last started comes first, and a change is remembered for the desktop', () => {
  assert.equal(startingAgent([claude, codex], { ...none, lastClient: 'codex' }).client, 'codex')
  assert.equal(startingAgent([claude, codex], none, 'claude-code').client, 'claude-code')
  const choice = { client: 'claude-code', model: 'opus', plan: false }
  assert.deepEqual(rememberedPatch(choice, { thinking: 'high' }), { thinking: { 'claude-code#opus': 'high' } })
  assert.deepEqual(rememberedPatch(choice, { model: undefined }), { models: { 'claude-code': null } })
  assert.deepEqual(rememberedPatch(choice, { plan: true }), {})
})

test('an agent with no levels says what it always does; one with levels says nothing', () => {
  const copilot = { client: 'copilot-cli', label: 'Copilot CLI', models: [], access: [], unset: 'full', canSteer: false }
  assert.deepEqual(fixedAccess(copilot).label, 'Full access')
  assert.equal(fixedAccess(copilot).warn, true)
  assert.match(fixedAccess(copilot).detail, /^Copilot CLI always runs with full access/)
  assert.equal(fixedAccess({ ...copilot, unset: 'read-only' }).warn, false)
  assert.equal(fixedAccess({ ...copilot, access: [{ id: 'edits', label: 'Edits', effective: 'edits' }] }), undefined)
})
