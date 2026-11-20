import fs from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { licenseAllowed, npmPackageExcluded } from './third-party-notices.mjs'

test('license policy accepts AGPL-compatible licenses and expressions', () => {
  assert.ok(licenseAllowed('MIT'))
  assert.ok(licenseAllowed('(MIT OR WTFPL)'))
  assert.ok(licenseAllowed('(BSD-2-Clause OR MIT OR Apache-2.0)'))
  assert.ok(licenseAllowed('MIT AND Apache-2.0'))
})

test('license policy stops incompatible or unknown licenses', () => {
  assert.equal(licenseAllowed('EPL-2.0'), false)
  assert.equal(licenseAllowed('GPL-2.0-only'), false)
  assert.equal(licenseAllowed('MIT AND EPL-2.0'), false)
  assert.equal(licenseAllowed(undefined), false)
  assert.equal(licenseAllowed('SEE LICENSE IN LICENSE.txt'), false)
})

test('notices exclude only packages omitted by the Electron Builder file list', () => {
  const { build } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const binary = '@anthropic-ai/claude-agent-sdk-win32-x64'
  assert.ok(npmPackageExcluded(binary, build.files))
  assert.ok(npmPackageExcluded('@anthropic-ai/claude-agent-sdk-darwin-arm64', build.files))
  assert.equal(npmPackageExcluded('@anthropic-ai/claude-agent-sdk', build.files), false)
  assert.equal(npmPackageExcluded(binary, [`!node_modules/${binary}/vendor/**`]), false)
  assert.equal(npmPackageExcluded(binary, [`!node_modules/${binary}/claude.exe`]), false)
})
