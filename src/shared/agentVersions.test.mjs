import assert from 'node:assert/strict'
import test from 'node:test'
import { compareVersions, modelName, versionText } from './agentVersions.ts'

test('versions compare by number, and a pre-release comes before its release', () => {
  assert.ok(compareVersions('2.1.358', '2.1.39') > 0)
  assert.ok(compareVersions('0.180.0', '0.174.0') > 0)
  assert.ok(compareVersions('1.2', '1.2.1') < 0)
  assert.ok(compareVersions('1.2.0-alpha.2', '1.2.0') < 0)
  assert.ok(compareVersions('1.2.0-alpha.10', '1.2.0-alpha.2') > 0)
  assert.equal(compareVersions('codex-cli 1.2.3', '1.2.3'), 0)
  assert.equal(compareVersions('unknown', '1.2.3'), 0)
})

test('a Claude model ID reads as its name and version; any other is its own name', () => {
  assert.equal(modelName('claude-opus-5-6'), 'Opus 5.6')
  assert.equal(modelName('claude-haiku-5-5-20261001'), 'Haiku 5.5')
  assert.equal(modelName('claude-sonnet-5-20260901'), 'Sonnet 5')
  assert.equal(modelName('claude-opus-5-6[1m]'), 'Opus 5.6')
  assert.equal(modelName('gpt-6.1-sol'), 'gpt-6.1-sol')
})

test('a version says what is installed and what is out', () => {
  const version = { hostId: 'codex', installed: '1.0.0', behind: false, updater: 'ambio' }
  assert.equal(versionText(undefined), 'Checking…')
  assert.equal(versionText(version), '1.0.0')
  assert.equal(versionText({ ...version, latest: '1.0.0' }), '1.0.0, up to date')
  assert.equal(versionText({ ...version, latest: '1.1.0', behind: true }), '1.0.0, 1.1.0 is available')
  assert.equal(versionText({ ...version, latest: '1.1.0', behind: true, updating: true }), 'Updating to 1.1.0…')
})
