import assert from 'node:assert/strict'
import test from 'node:test'

import { agentPillTone, commandKind, connectionCheckPrompt, presentAgentHost, runAgentState, runIntegrationHost } from './connectAgentPresentation.ts'

const host = overrides => ({
  id: 'codex',
  label: 'Codex',
  detected: true,
  configured: false,
  configuredPaths: [],
  unreadablePaths: [],
  workflowInstalled: false,
  workflowPath: null,
  configPath: 'config.toml',
  command: '$ambio-map',
  ...overrides,
})

test('agent host signal has one unambiguous state and action', () => {
  assert.deepEqual(presentAgentHost(host({ detected: false }), undefined, false), {
    state: 'missing',
    detail: 'Codex was not found on this machine. Install it before adding Ambio.',
    action: 'none',
  })
  assert.equal(presentAgentHost(host({}), undefined, false).state, 'available')
  assert.equal(presentAgentHost(host({ configured: true }), undefined, false).state, 'repair')
  assert.equal(presentAgentHost(host({ configured: true, workflowInstalled: true }), undefined, false).state, 'installed')
  assert.equal(presentAgentHost(host({ configured: true, workflowInstalled: true }), undefined, true).state, 'live')
})

test('a successful install immediately reads as installed while host inspection refreshes', () => {
  assert.equal(presentAgentHost(host({}), { ok: true, detail: 'done', paths: [] }, false).state, 'installed')
})

test('each harness invocation is described by its actual syntax', () => {
  assert.equal(commandKind('/ambio-map'), 'slash command')
  assert.equal(commandKind('$ambio-map'), 'skill command')
  assert.equal(commandKind('Use the ambio-map skill'), 'instruction')
})

test('connection check names the exact project and changes nothing', () => {
  const prompt = connectionCheckPrompt({ id: 'workspace-42', name: 'Draft', rootPath: '/tmp/draft' })
  assert.match(prompt, /get_architecture with scope "overview"/)
  assert.match(prompt, /"Draft"/)
  assert.match(prompt, /Do not change anything/)
  assert.match(prompt, /\/tmp\/draft/)
  assert.doesNotMatch(prompt, /get_inbox/)
})

test('agents are listed installed first, then found on this computer, then the rest', async () => {
  const { orderAgentFamilies, familySummary } = await import('./connectAgentPresentation.ts')
  const host = (id, facts = {}) => ({
    id, label: id, modalityLabel: id, detected: false, configured: false, workflowInstalled: false,
    unreadablePaths: [], configuredPaths: [], command: null, ...facts,
  })
  const family = (id, ...modalities) => ({ id, label: id, modalities })
  const families = [
    family('missing-a', host('m1')),
    family('available-a', host('a1', { detected: true })),
    family('installed', host('i1', { detected: true, configured: true, workflowInstalled: true }), host('i2', { detected: true })),
    family('missing-b', host('m2')),
    family('broken', host('b1', { detected: true, configured: true })),
    family('available-b', host('a2', { detected: true })),
    family('live', host('l1', { detected: true, configured: true, workflowInstalled: true })),
  ]
  const ordered = orderAgentFamilies(families, {}, new Set(['l1']))
  assert.deepEqual(ordered.map(item => item.family.id),
    ['live', 'broken', 'installed', 'available-a', 'available-b', 'missing-a', 'missing-b'])
  const summary = id => familySummary(ordered.find(item => item.family.id === id).presentation, id === 'installed' ? 1 : 0)
  assert.equal(summary('live'), 'Connected now')
  assert.equal(summary('installed'), 'Installed, 1 more available')
  assert.equal(summary('broken'), 'Needs repair')
  assert.equal(summary('available-a'), 'Not installed')
  assert.equal(summary('missing-a'), 'Not found')
})

test('an install says it worked and what to do next; a failure keeps the reason the installer gave', async () => {
  const { installOutcomeNote } = await import('./connectAgentPresentation.ts')
  const host = { label: 'Claude', modalityLabel: 'Claude Code CLI', restartDetail: 'Close the existing terminal session and run claude in a new one.' }
  assert.deepEqual(installOutcomeNote(host, 'install', { ok: true, detail: 'Added Ambio and installed the /ambio-map skill.' }),
    { ok: true, text: 'Installed. Next: close the existing terminal session and run claude in a new one.' })
  assert.deepEqual(installOutcomeNote(host, 'remove', { ok: true, detail: 'whatever' }), { ok: true, text: 'Removed from Claude Code CLI.' })
  assert.deepEqual(installOutcomeNote(host, 'install', { ok: false, detail: 'C:/x/.claude.json could not be read as JSON.' }),
    { ok: false, text: 'C:/x/.claude.json could not be read as JSON.' })
})

test('every agent pill uses one color rule: grey absent, yellow found without Ambio, green with Ambio', () => {
  assert.equal(agentPillTone('missing'), 'off')
  assert.equal(agentPillTone('available'), 'attention')
  assert.equal(agentPillTone('repair'), 'attention')
  assert.equal(agentPillTone('installed'), 'ready')
  assert.equal(agentPillTone('live'), 'ready')
})

test('a CLI Ambio runs is green only once Ambio is in place for it', () => {
  // Found is not installed: a CLI on this computer without Ambio is yellow.
  assert.equal(runAgentState(true, 'available'), 'available')
  assert.equal(runAgentState(true, 'repair'), 'repair')
  assert.equal(runAgentState(true, 'installed'), 'installed')
  assert.equal(runAgentState(true, 'live'), 'live')
  // A CLI whose app is not found still needs Ambio added, not "not found".
  assert.equal(runAgentState(true, 'missing'), 'available')
  // Not found stays grey whatever its app says.
  assert.equal(runAgentState(false, 'installed'), 'missing')
  // Nothing to install: ready as soon as it is found.
  assert.equal(runAgentState(true), 'installed')
  assert.equal(runAgentState(false), 'missing')
})

test('a CLI reads its Ambio setup from its app when it can only reach Ambio there', () => {
  const hosts = [
    { id: 'codex', modality: 'cli' },
    { id: 'antigravity', modality: 'desktop' },
    { id: 'cursor', modality: 'editor' },
  ]
  assert.equal(runIntegrationHost('codex', hosts)?.id, 'codex')
  // Antigravity is given Ambio with each run.
  assert.equal(runIntegrationHost('antigravity-cli', hosts), undefined)
  assert.equal(runIntegrationHost('cursor-cli', hosts)?.id, 'cursor')
  assert.equal(runIntegrationHost('devin-cli', hosts), undefined)
  // An app host never stands in for a CLI of the same id.
  assert.equal(runIntegrationHost('codex', [{ id: 'codex', modality: 'vscode' }]), undefined)
})
