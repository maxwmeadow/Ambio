import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { configurationChecks, probeMcpServer } from './agentConnectionTest.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

test('configuration checks say what is wrong and what fixes it', () => {
  const own = { command: '/app/archd', args: ['mcp-run', '/app/Ambio', '/app/mcp/ambio-mcp.mjs'] }
  const launch = (command, script) => ({ path: 'mcp.json', command, args: ['mcp-run', '/app/Ambio', script, '--ambio-host=cursor'] })
  const base = { configured: false, configuredPaths: [], unreadablePaths: [], problems: [], workflowInstalled: false, workflowPath: null, inheritedPaths: [] }
  const states = checks => checks.map(check => [check.id, check.state])

  const missing = configurationChecks('Cursor', base, undefined, own)
  assert.deepEqual(states(missing), [['configured', 'fail']])
  assert.match(missing[0].detail, /Install it first/)

  const unreadable = configurationChecks('Cursor', { ...base, unreadablePaths: ['mcp.json'] }, undefined, own)
  assert.match(unreadable[0].detail, /Could not read mcp\.json/)

  const there = { ...base, configured: true, configuredPaths: ['mcp.json'], workflowInstalled: true }
  assert.deepEqual(states(configurationChecks('Cursor', there, launch('/app/archd', '/app/mcp/ambio-mcp.mjs'), own)), [['configured', 'pass'], ['current', 'pass'], ['workflow', 'pass']])
  assert.deepEqual(states(configurationChecks('Cursor', there, { path: 'mcp.json', command: 'my-wrapper', args: [] }, own)), [['configured', 'pass'], ['current', 'pass'], ['workflow', 'pass']], 'a wrapper of their own is theirs')

  const stale = configurationChecks('Cursor', { ...there, workflowInstalled: false }, launch('/old/archd', '/old/mcp/ambio-mcp.mjs'), own)
  assert.deepEqual(states(stale), [['configured', 'pass'], ['current', 'fail'], ['workflow', 'fail']])
  assert.match(stale[1].detail, /Repair rewrites it/)

  const off = configurationChecks('Cursor', { ...there, problems: [{ path: 'mcp.json', kind: 'disabled', detail: 'Ambio is turned off in its settings' }] }, undefined, own)
  assert.deepEqual(states(off), [['configured', 'fail'], ['workflow', 'pass']])
  assert.match(off[0].detail, /turned off in its settings \(mcp\.json\)\. Repair fixes it/)
})

test('the probe reports a server that lists tools, one that does not start, and one that never answers', { timeout: 30000 }, async () => {
  const fake = path.join(here, 'testdata', 'fakeMcpServer.mjs')
  const working = await probeMcpServer(process.execPath, [fake, 'ok'], 10000)
  assert.deepEqual([working.ok, working.tools], [true, 2])

  const empty = await probeMcpServer(process.execPath, [fake, 'empty'], 10000)
  assert.equal(empty.ok, false)
  assert.match(empty.detail, /listed no tools/)

  const crashed = await probeMcpServer(process.execPath, [fake, 'crash'], 10000)
  assert.equal(crashed.ok, false)
  assert.match(crashed.detail, /stopped before answering.*boom/)

  const silent = await probeMcpServer(process.execPath, [fake, 'silent'], 500)
  assert.equal(silent.ok, false)
  assert.match(silent.detail, /did not answer/)

  const absent = await probeMcpServer(path.join(here, 'no-such-binary'), [], 5000)
  assert.equal(absent.ok, false)
})
