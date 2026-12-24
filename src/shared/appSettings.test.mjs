import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_SETTINGS, normalizeSettings, patchSettings } from './appSettings.ts'

test('missing or malformed settings fall back to defaults', () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS)
  assert.deepEqual(normalizeSettings({ reopenLastProject: 'yes', uiZoom: 'big', reduceMotion: 'sometimes' }), DEFAULT_SETTINGS)
})

test('patches are validated and zoom is clamped', () => {
  const next = patchSettings(DEFAULT_SETTINGS, { uiZoom: 9, reduceMotion: 'always', checkForUpdates: false })
  assert.equal(next.uiZoom, 1.5)
  assert.equal(next.reduceMotion, 'always')
  assert.equal(next.checkForUpdates, false)
  assert.equal(patchSettings(DEFAULT_SETTINGS, { uiZoom: 0.1 }).uiZoom, 0.8)
  assert.equal(patchSettings(DEFAULT_SETTINGS, { uiZoom: 1.1000000001 }).uiZoom, 1.1)
})

test('agents get a browser profile of their own unless the person chooses otherwise', () => {
  assert.equal(DEFAULT_SETTINGS.agentBrowser, 'own')
  assert.equal(normalizeSettings({ agentBrowser: 'shared' }).agentBrowser, 'shared')
  assert.equal(normalizeSettings({ agentBrowser: 'off' }).agentBrowser, 'off')
  assert.equal(normalizeSettings({ agentBrowser: 'everyone' }).agentBrowser, 'own')
})

test('agents are kept up to date unless the person says no, and the default agent is an id', () => {
  assert.equal(DEFAULT_SETTINGS.updateAgents, true)
  assert.equal(normalizeSettings({ updateAgents: false }).updateAgents, false)
  assert.equal(normalizeSettings({ defaultAgent: 'claude-code' }).defaultAgent, 'claude-code')
  assert.equal(normalizeSettings({ defaultAgent: '../x' }).defaultAgent, '')
})

test('theme preferences normalize and survive other settings updates', () => {
  for (const theme of ['system', 'light', 'dark']) {
    assert.equal(normalizeSettings({ theme }).theme, theme)
    assert.equal(patchSettings({ ...DEFAULT_SETTINGS, theme }, { uiZoom: 1.2 }).theme, theme)
  }
  assert.equal(normalizeSettings({ theme: 'sepia' }).theme, 'system')
  assert.equal(normalizeSettings({ theme: true }).theme, 'system')
})

test('Codex remembers unless the person or its own config says otherwise', () => {
  assert.equal(DEFAULT_SETTINGS.codexMemory, 'auto')
  assert.equal(normalizeSettings({ codexMemory: 'off' }).codexMemory, 'off')
  assert.equal(normalizeSettings({ grokMemory: 'off' }).grokMemory, 'off')
  assert.equal(normalizeSettings({ grokMemory: 1 }).grokMemory, 'auto')
  assert.equal(normalizeSettings({ codexMemory: true }).codexMemory, 'auto')
})
