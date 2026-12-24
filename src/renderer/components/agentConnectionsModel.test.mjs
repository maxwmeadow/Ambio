import assert from 'node:assert/strict'
import test from 'node:test'
import { agentConnectionState, appPresentation, connectionCheckPrompt, repairReason, runIntegrationHost } from './agentConnectionsModel.ts'
import { toolSetupOf } from '../../shared/agentDelivery.ts'

const host = (id, facts = {}) => ({ id, detected: true, configured: false, unreadablePaths: [], workflowInstalled: false, ...facts })

test('an agent talking to Ambio is connected whatever its files say', () => {
  assert.equal(agentConnectionState(host('a'), [{ hostId: 'a' }]), 'live')
  assert.equal(agentConnectionState(host('a', { unreadablePaths: ['x'] }), [{ hostId: 'a' }]), 'live')
})

test('files decide the state of an agent that is not connected', () => {
  assert.equal(agentConnectionState(host('a', { configured: true, workflowInstalled: true }), []), 'installed')
  assert.equal(agentConnectionState(host('a', { configured: true }), []), 'repair')
  assert.equal(agentConnectionState(host('a', { unreadablePaths: ['mcp.json'] }), []), 'repair')
  assert.equal(agentConnectionState(host('a'), []), 'available')
  assert.equal(agentConnectionState(host('a', { detected: false }), []), 'missing')
})

test('an entry that will not start Ambio is never green, and says why', () => {
  const off = host('a', { configured: true, workflowInstalled: true, problems: [{ detail: 'Ambio is turned off in its settings' }] })
  assert.deepEqual([appPresentation(off, []).tone, appPresentation(off, []).detail], ['attention', 'Ambio is turned off in its settings'])
  assert.equal(appPresentation(off, [{ hostId: 'a' }]).state, 'live')
  assert.equal(repairReason(host('a', { unreadablePaths: ['x'], problems: off.problems })), 'Ambio could not read its settings file')
  assert.equal(toolSetupOf(off), 'missing')
  assert.equal(toolSetupOf(host('a', { configured: true })), 'configured')
  assert.equal(toolSetupOf(host('a', { unreadablePaths: ['x'] })), 'unavailable')
  assert.equal(toolSetupOf(undefined), 'unavailable')
})

test('an app that shares a CLI’s identity is never said to be connected', () => {
  const shared = host('codex-ide', { connectionHostId: 'codex', configured: true, workflowInstalled: true })
  assert.equal(agentConnectionState(shared, [{ hostId: 'codex' }]), 'installed')
})

test('an app is green once Ambio is in it, and grey when it is not there', () => {
  const tone = (facts, presence = []) => appPresentation(host('a', facts), presence).tone
  assert.equal(tone({}, [{ hostId: 'a' }]), 'ready')
  assert.equal(tone({ configured: true, workflowInstalled: true }), 'ready')
  assert.equal(tone({ configured: true }), 'attention')
  assert.equal(tone({}), 'attention')
  assert.equal(tone({ detected: false }), 'off')
  assert.equal(tone({ detected: false, configured: true, workflowInstalled: true }), 'off')
  assert.equal(tone({ detected: false, detectionError: 'denied' }), 'attention')
})

test('a CLI reads its Ambio setup from its app when it can only reach Ambio there', () => {
  const hosts = [host('codex', { modality: 'cli' }), host('cursor', { modality: 'editor' }), host('cursor-cli', { modality: 'cli' })]
  assert.equal(runIntegrationHost('codex', hosts).id, 'codex')
  assert.equal(runIntegrationHost('cursor-cli', hosts).id, 'cursor')
  assert.equal(runIntegrationHost('unknown', hosts), undefined)
})

test('connection check names the exact project and changes nothing', () => {
  const prompt = connectionCheckPrompt({ name: 'Draft', rootPath: '/tmp/draft' })
  assert.match(prompt, /get_architecture with scope "overview"/)
  assert.match(prompt, /"Draft"/)
  assert.match(prompt, /Do not change anything/)
  assert.match(prompt, /\/tmp\/draft/)
})
