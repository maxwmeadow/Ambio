import fs from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { licenseAllowed, npmPackageExcluded, packageAllowed } from './third-party-notices.mjs'

test('license policy accepts permitted licenses and expressions', () => {
  assert.ok(licenseAllowed('MIT'))
  assert.ok(licenseAllowed('(MIT OR WTFPL)'))
  assert.ok(licenseAllowed('(BSD-2-Clause OR MIT OR Apache-2.0)'))
  assert.ok(licenseAllowed('MIT AND Apache-2.0'))
  // elkjs, taken under EPL-2.0 rather than its GPL alternative.
  assert.ok(licenseAllowed('EPL-2.0 OR GPL-3.0-or-later'))
})

test('license policy stops incompatible or unknown licenses', () => {
  assert.equal(licenseAllowed('SSPL-1.0'), false)
  assert.equal(licenseAllowed('GPL-2.0-only'), false)
  assert.equal(licenseAllowed('MIT AND GPL-2.0-only'), false)
  assert.equal(licenseAllowed(undefined), false)
  assert.equal(licenseAllowed('SEE LICENSE IN LICENSE.txt'), false)
})

test('license policy keeps GPL and AGPL code out of the MPL app', () => {
  assert.equal(licenseAllowed('GPL-3.0-or-later'), false)
  assert.equal(licenseAllowed('AGPL-3.0-only'), false)
  assert.ok(licenseAllowed('MPL-2.0'))
  assert.ok(licenseAllowed('LGPL-3.0-or-later'))
})

test('a package under other terms ships only when approved by name', () => {
  assert.ok(packageAllowed({ name: '@anthropic-ai/claude-agent-sdk', license: 'SEE LICENSE IN README.md' }))
  assert.equal(packageAllowed({ name: '@anthropic-ai/claude-agent-sdk-win32-x64', license: 'SEE LICENSE IN README.md' }), false)
  assert.equal(packageAllowed({ name: 'something-else', license: 'SEE LICENSE IN README.md' }), false)
})

test('notices exclude only packages omitted by the Electron Builder file list', () => {
  const { build } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const binary = '@anthropic-ai/claude-agent-sdk-win32-x64'
  assert.ok(npmPackageExcluded(binary, build.files))
  assert.ok(npmPackageExcluded('@anthropic-ai/claude-agent-sdk-darwin-arm64', build.files))
  assert.ok(npmPackageExcluded('opencode-windows-x64-baseline', build.files))
  assert.equal(npmPackageExcluded('@anthropic-ai/claude-agent-sdk', build.files), false)
  assert.equal(npmPackageExcluded(binary, [`!node_modules/${binary}/vendor/**`]), false)
  assert.equal(npmPackageExcluded(binary, [`!node_modules/${binary}/claude.exe`]), false)
})
