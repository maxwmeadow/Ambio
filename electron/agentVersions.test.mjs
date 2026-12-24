import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentVersions, claudeUpdateSettings, failureLine, findNpm, installMethod } from './agentVersions.ts'

const same = file => file
const at = (...parts) => ({ command: path.join(path.sep, ...parts), args: [] })

test('an update goes through whatever installed the CLI', () => {
  const npm = (root, manager = []) => at(root, ...manager, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  assert.deepEqual(installMethod('codex', npm('npm'), same), { kind: 'npm', package: '@openai/codex', prefix: path.join(path.sep, 'npm') })
  assert.deepEqual(installMethod('codex', npm('usr', ['lib']), same), { kind: 'npm', package: '@openai/codex', prefix: path.join(path.sep, 'usr') })
  assert.equal(installMethod('codex', npm('home', ['pnpm', 'global', '5']), same).command, 'pnpm add -g @openai/codex@latest')
  assert.equal(installMethod('codex', npm('home', ['.volta', 'tools']), same).command, 'volta install @openai/codex')
  assert.equal(installMethod('claude-code', at('opt', 'homebrew', 'Caskroom', 'claude-code', '2.1', 'claude'), same).command, 'brew upgrade --cask claude-code')
  assert.equal(installMethod('codex', at('opt', 'homebrew', 'Cellar', 'codex', '1', 'bin', 'codex'), same).command, 'brew upgrade codex')
  assert.equal(installMethod('codex', at('WinGet', 'Packages', 'OpenAI.Codex_Microsoft.Winget.Source_x', 'codex.exe'), same).command, 'winget upgrade OpenAI.Codex')
  assert.deepEqual(installMethod('claude-code', at('home', '.local', 'bin', 'claude'), same), { kind: 'own' })
})

test('a failure is told in its own words, without npm’s log path', () => {
  assert.equal(failureLine('\u001b[31mnpm error code EACCES\nnpm error permission denied\nnpm error A complete log of this run can be found in: x\n'), 'npm error permission denied')
  assert.equal(failureLine('one\ntwo\n'), 'two')
})

test('Claude Code’s own update choices are kept', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-claude-updates-'))
  try {
    assert.deepEqual(claudeUpdateSettings(home, {}), { channel: 'latest', off: false })
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ autoUpdatesChannel: 'stable', env: { DISABLE_AUTOUPDATER: '1' } }))
    assert.deepEqual(claudeUpdateSettings(home, {}), { channel: 'stable', off: true })
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

/** A Codex installed with npm in a folder of its own, whose program prints what `installed` says. */
function fixture(t, overrides = {}) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-versions-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const program = path.join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  fs.mkdirSync(path.dirname(program), { recursive: true }); fs.writeFileSync(program, '')
  const state = { installed: '1.0.0', latest: '1.1.0', active: false, auto: true, now: 1_000_000, runs: [], fetched: [], updated: [], installs: () => { state.installed = state.latest; return { code: 0, stdout: '', stderr: '' } } }
  const versions = new AgentVersions({
    directory: path.join(directory, 'state'), home: directory, now: () => state.now,
    targets: () => [{ id: 'codex', label: 'Codex', available: true, launcher: { command: program, args: [] } }],
    hasActiveRun: () => state.active, autoUpdate: () => state.auto, inUse: () => false,
    npm: () => ({ command: 'npm', args: [] }), onChanged: () => {}, onUpdated: id => state.updated.push(id),
    fetch: async url => { state.fetched.push(url); return { ok: !!state.latest, text: async () => JSON.stringify({ version: state.latest }) } },
    run: async (launcher, args) => {
      if (args[0] === '--version') return state.installed ? { code: 0, stdout: `codex-cli ${state.installed}`, stderr: '' } : { code: 1, stdout: '', stderr: 'Error: broken build' }
      state.runs.push(args); return state.installs()
    },
    ...overrides,
  })
  return { state, versions, prefix: directory }
}

test('an idle agent that is behind is updated the way it was installed', async t => {
  const { state, versions, prefix } = fixture(t)
  const [before] = await versions.check()
  assert.deepEqual([before.installed, before.latest, before.behind], ['1.0.0', '1.1.0', true])
  assert.deepEqual(state.fetched, ['https://registry.npmjs.org/@openai%2Fcodex/latest'])
  await versions.sweep()
  assert.deepEqual(state.runs, [['install', '-g', '--prefix', prefix, '--no-fund', '--no-audit', '@openai/codex@1.1.0']])
  assert.deepEqual(state.updated, ['codex'])
  assert.equal(versions.list()[0].behind, false)
  await versions.sweep()
  assert.equal(state.runs.length, 1)
})

test('a script Node runs is updated while Node itself is busy', async t => {
  // This test's own Node is running, which Windows reports as in use.
  const { state, versions, prefix } = fixture(t, {
    inUse: undefined,
    targets: () => [{ id: 'codex', label: 'Codex', available: true, launcher: { command: process.execPath, args: [path.join(prefix, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')], bundledNode: true } }],
  })
  await versions.sweep()
  assert.equal(state.runs.length, 1)
  assert.equal(versions.list()[0].installed, '1.1.0')
})

test('a working agent, a switched-off setting and an unknown release are left alone', async t => {
  const { state, versions } = fixture(t)
  state.active = true; await versions.sweep()
  state.active = false; state.auto = false; await versions.sweep()
  state.auto = true; state.latest = undefined; state.now += 2 * 3_600_000
  const quiet = fixture(t); quiet.state.latest = undefined; await quiet.versions.sweep()
  assert.deepEqual([...state.runs, ...quiet.state.runs], [])
  state.latest = '1.1.0'; state.active = true
  assert.match((await versions.update('codex')).updateError, /working right now/)
})

test('a failed update says why and is not repeated until the next day or release', async t => {
  const { state, versions } = fixture(t)
  state.installs = () => ({ code: 1, stdout: '', stderr: 'npm error permission denied' })
  await versions.sweep()
  assert.equal(versions.list()[0].updateError, 'npm error permission denied')
  state.now += 5 * 3_600_000; await versions.sweep()
  assert.equal(state.runs.length, 1)
  state.latest = '1.2.0'; await versions.sweep()
  assert.equal(state.runs.length, 2)
  state.now += 25 * 3_600_000; await versions.sweep()
  assert.equal(state.runs.length, 3)
})

test('an update that reports success but changes nothing has failed', async t => {
  const { state, versions } = fixture(t)
  state.installs = () => ({ code: 0, stdout: 'done', stderr: '' })
  assert.ok((await versions.update('codex')).updateError)
})

test('a turn that starts during an update waits for it, and two requests share one', async t => {
  const { state, versions } = fixture(t)
  await versions.check()
  let finish
  state.installs = () => new Promise(resolve => { finish = () => { state.installed = '1.1.0'; resolve({ code: 0, stdout: '', stderr: '' }) } })
  const first = versions.update('codex'), second = versions.update('codex')
  let started = false
  const turn = versions.settled('codex').then(() => { started = true })
  while (!finish) await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, false)
  assert.equal(versions.list()[0].updating, true)
  finish(); await Promise.all([first, second, turn])
  assert.equal(state.runs.length, 1)
  assert.equal(started, true)
})

test('a program that stops with an error says so; a slow one does not count as broken', async t => {
  const { state, versions } = fixture(t)
  state.installed = undefined
  assert.equal((await versions.check())[0].startError, 'Error: broken build')
  const slow = fixture(t, { run: async () => ({ code: null, stdout: '', stderr: '', timedOut: true }) })
  assert.equal((await slow.versions.check())[0].startError, undefined)
})

test('npm is found beside the packages it installed, else beside Node', t => {
  const { prefix } = fixture(t)
  assert.equal(findNpm(prefix, path.join(prefix, 'elsewhere', 'node')), undefined)
  const script = path.join(prefix, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, '')
  assert.deepEqual(findNpm(prefix, 'node').args, [script])
})

test('an update finishes even when Ambio closes during it', async t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-update-quit-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const program = path.join(directory, 'agent.cjs'), started = path.join(directory, 'started'), finished = path.join(directory, 'finished')
  // Prints after its parent is gone, as an updater reporting progress does.
  fs.writeFileSync(program, `
    const fs = require('node:fs')
    if (process.argv[2] === '--version') console.log('1.0.0')
    else { fs.writeFileSync(${JSON.stringify(started)}, String(process.pid)); setTimeout(() => { console.log('installing'); setTimeout(() => fs.writeFileSync(${JSON.stringify(finished)}, ''), 200) }, 1000) }`)
  const app = `
    import fs from 'node:fs'
    import { AgentVersions } from ${JSON.stringify(new URL('./agentVersions.ts', import.meta.url).href)}
    const versions = new AgentVersions({
      directory: ${JSON.stringify(directory)}, home: ${JSON.stringify(directory)},
      targets: () => [{ id: 'devin-cli', label: 'Devin', available: true, launcher: { command: process.execPath, args: [${JSON.stringify(program)}] } }],
      hasActiveRun: () => false, autoUpdate: () => true, npm: () => undefined, onChanged() {}, onUpdated() {}, fetch: async () => ({ ok: false, text: async () => '' }),
    })
    void versions.update('devin-cli')
    setInterval(() => { if (fs.existsSync(${JSON.stringify(started)})) process.exit(0) }, 20)`
  const { status, stderr } = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-e', app], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, TEMP: directory, TMP: directory, TMPDIR: directory } })
  assert.equal(status, 0, stderr)
  assert.equal(fs.existsSync(finished), false)
  for (let tries = 0; tries < 100 && !fs.existsSync(finished); tries++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(fs.existsSync(finished), true)
  // It holds its log in this folder until it has exited.
  const updater = Number(fs.readFileSync(started, 'utf8'))
  const running = () => { try { process.kill(updater, 0); return true } catch { return false } }
  for (let tries = 0; tries < 100 && running(); tries++) await new Promise(resolve => setTimeout(resolve, 20))
})
