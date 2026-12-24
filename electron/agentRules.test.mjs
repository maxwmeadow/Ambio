import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildHosts, buildSkillPath, inspectHostConfiguration, refreshAgentGuidance } from './agentInstallers.ts'
import { createHash } from 'node:crypto'
import { agentRuleFiles, installAgentRule, removeAgentRule, ruleInstalled } from './agentRules.ts'
import { uninstallAll, uninstallHost } from './agentUninstall.ts'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-draw-first-'))
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  fs.mkdirSync(project, { recursive: true })
  return {
    root, home, project, hosts: buildHosts(home, path.join(root, 'appdata')),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}

test('variables that move a client\'s folder apply to this person\'s home and never to another', () => {
  const f = fixture()
  const inherited = path.join(f.root, 'inherited')
  const env = { XDG_CONFIG_HOME: inherited, CLAUDE_CONFIG_DIR: path.join(inherited, 'claude'), CODEX_HOME: path.join(inherited, 'codex'), COPILOT_HOME: path.join(inherited, 'copilot'), GROK_HOME: path.join(inherited, 'grok') }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    for (const platform of ['linux', 'darwin', 'win32']) {
      for (const host of buildHosts(f.home, undefined, platform)) {
        for (const location of host.serverLocations()) assert.ok(location.path.startsWith(f.home), `${platform} ${host.id}: ${location.path}`)
      }
      const moved = Object.fromEntries(buildHosts(f.home, undefined, platform, {}, env).map(host => [host.id, host]))
      // Claude Code keeps its state file inside the folder it is pointed at.
      assert.equal(moved['claude-code'].configPath(), path.join(inherited, 'claude', '.claude.json'))
      assert.equal(moved['claude-code'].commandPath(), path.join(inherited, 'claude', 'skills', 'ambio-map', 'SKILL.md'))
      assert.equal(moved.codex.configPath(), path.join(inherited, 'codex', 'config.toml'))
      assert.equal(moved['copilot-cli'].configPath(), path.join(inherited, 'copilot', 'mcp-config.json'))
      assert.equal(moved.grok.configPath(), path.join(inherited, 'grok', 'config.toml'))
      assert.equal(moved.muse.configPath(), path.join(inherited, 'muse', 'settings.json'))
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value
    f.cleanup()
  }
})

test('every supported host receives the Ambio guide and repairs missing project rules', () => {
  const f = fixture()
  try {
    assert.equal(f.hosts.length, 11)
    for (const host of f.hosts) {
      const result = host.install('node', ['ambio.mjs'], '# Ambio mapping', f.project)
      assert.ok(result.ok, `${host.id}: ${result.detail}`)
      if (host.commandPath) {
        // The guide replaced the build skill; the mapping skill is only the mapping brief.
        assert.equal(fs.existsSync(buildSkillPath(host.commandPath(f.project))), false, `${host.id} still has the build skill`)
        assert.doesNotMatch(fs.readFileSync(host.commandPath(f.project), 'utf8'), /Keep the map matching the code/)
      }
      const rules = host.ruleFiles(f.project)
      if (host.id === 'claude-desktop') {
        assert.equal(rules.length, 0)
        assert.match(host.promptText, /Keep the map matching the code/)
        continue
      }
      assert.equal(rules.length, host.id === 'windsurf' ? 2 : 1, `${host.id} lacks project instructions`)
      assert.ok(ruleInstalled(rules[0]), host.id)
      assert.equal(inspectHostConfiguration(host, f.project).workflowInstalled, true, host.id)
      fs.rmSync(rules[0].path)
      assert.equal(inspectHostConfiguration(host, f.project).workflowInstalled, false, `${host.id} missing rule was not detected`)
      const repaired = host.install('node', ['ambio.mjs'], '# Ambio mapping', f.project)
      assert.ok(repaired.ok, `${host.id}: ${repaired.detail}`)
      assert.ok(ruleInstalled(rules[0]))
    }
    for (const host of ['cursor', 'windsurf', 'antigravity', 'jetbrains']) {
      const rule = agentRuleFiles(host, f.project)[0]
      assert.ok(fs.readFileSync(rule.path, 'utf8').startsWith(rule.prefix))
    }
  } finally { f.cleanup() }
})

test('installation is idempotent and preserves authored instructions with CRLF', () => {
  const f = fixture()
  try {
    const rule = agentRuleFiles('codex', f.project)[0]
    const authored = '# Project rules\r\n\r\nUse the existing test runner.\r\n'
    fs.writeFileSync(rule.path, authored)
    installAgentRule(rule)
    const installed = fs.readFileSync(rule.path, 'utf8')
    installAgentRule(rule)
    assert.equal(fs.readFileSync(rule.path, 'utf8'), installed)
    assert.ok(installed.startsWith(authored))
    assert.equal((installed.match(/<!-- ambio:draw-first:v1 /g) ?? []).length, 1)
    assert.ok(removeAgentRule(rule))
    assert.ok(fs.readFileSync(rule.path, 'utf8').startsWith(authored))
    assert.doesNotMatch(fs.readFileSync(rule.path, 'utf8'), /ambio:draw-first/)
  } finally { f.cleanup() }
})

test('edited rules are neither overwritten nor removed, and never leave an agent asking for repair', () => {
  const f = fixture()
  try {
    const host = f.hosts.find(host => host.id === 'cursor')
    assert.ok(host.install('node', ['ambio.mjs'], '# Ambio', f.project).ok)
    const rule = host.ruleFiles(f.project)[0]
    const edited = fs.readFileSync(rule.path, 'utf8').replace('This project uses Ambio.', 'My own policy: this project uses Ambio.')
    fs.writeFileSync(rule.path, edited)
    assert.equal(ruleInstalled(rule), false)
    assert.throws(() => installAgentRule(rule), /edited/)
    assert.equal(removeAgentRule(rule), false)
    const reinstall = host.install('node', ['ambio.mjs'], '# Ambio', f.project)
    assert.equal(reinstall.ok, true)
    assert.match(reinstall.detail, /was edited or is incomplete. Ambio kept your edits/)
    assert.equal(fs.readFileSync(rule.path, 'utf8'), edited)
    const status = inspectHostConfiguration(host, f.project)
    assert.deepEqual([status.configured, status.workflowInstalled], [true, true])
    uninstallHost(host, f.project)
    assert.equal(fs.readFileSync(rule.path, 'utf8'), edited)
  } finally { f.cleanup() }
})

test('unmanaged dedicated files and malformed managed blocks are preserved', () => {
  const f = fixture()
  try {
    const rule = agentRuleFiles('windsurf', f.project)[0]
    fs.mkdirSync(path.dirname(rule.path), { recursive: true })
    fs.writeFileSync(rule.path, 'My own rule')
    assert.throws(() => installAgentRule(rule), /authored rule/)
    assert.equal(fs.readFileSync(rule.path, 'utf8'), 'My own rule')
    const shared = agentRuleFiles('zed', f.project)[0]
    fs.writeFileSync(shared.path, '<!-- ambio:draw-first:v1 sha256=bad -->\ncustom rule')
    assert.throws(() => installAgentRule(shared), /incomplete/)
  } finally { f.cleanup() }
})

test('shared AGENTS instructions survive removing one host and clean up after the last', () => {
  const f = fixture()
  try {
    const codex = f.hosts.find(host => host.id === 'codex')
    const copilot = f.hosts.find(host => host.id === 'copilot-cli')
    for (const host of [codex, copilot]) assert.ok(host.install('node', ['ambio.mjs'], '# Ambio', f.project).ok)
    uninstallHost(codex, f.project, [copilot])
    assert.ok(ruleInstalled(copilot.ruleFiles(f.project)[0]))
    uninstallHost(copilot, f.project)
    assert.equal(fs.existsSync(path.join(f.project, 'AGENTS.md')), false)
    for (const host of f.hosts) host.install('node', ['ambio.mjs'], '# Ambio', f.project)
    assert.ok(uninstallAll(f.hosts, [f.project]).ok)
    for (const host of f.hosts) {
      for (const rule of host.ruleFiles(f.project)) assert.equal(fs.existsSync(rule.path), false, host.id)
      if (host.commandPath) assert.equal(fs.existsSync(buildSkillPath(host.commandPath(f.project))), false, host.id)
      for (const workflow of host.additionalCommandPaths?.() ?? []) assert.equal(fs.existsSync(buildSkillPath(workflow)), false, `${host.id} secondary workflow`)
    }
  } finally { f.cleanup() }
})

test('the rule an earlier Copilot setup put in its own instructions file still counts, and leaves with it', () => {
  const f = fixture()
  try {
    const copilot = f.hosts.find(host => host.id === 'copilot-cli')
    const former = { path: path.join(f.project, '.github', 'copilot-instructions.md'), prefix: '', shared: true }
    installAgentRule(former)
    assert.ok(copilot.install('node', ['ambio.mjs'], '# Ambio', f.project).ok)
    assert.equal(fs.existsSync(path.join(f.project, 'AGENTS.md')), false, 'the same client is not told twice')
    assert.equal(inspectHostConfiguration(copilot, f.project).workflowInstalled, true)
    assert.ok(uninstallHost(copilot, f.project).ok)
    assert.equal(fs.existsSync(former.path), false)
  } finally { f.cleanup() }
})

test('launch upgrades an earlier release\'s unedited rule and retired skills, and leaves edited ones', t => {
  const { project, hosts, cleanup } = fixture()
  t.after(cleanup)
  const codex = hosts.find(host => host.id === 'codex')
  const old = '## Ambio: draw structural changes before code\n\n1. Read the relevant code.\n'
  const block = payload => `<!-- ambio:draw-first:v1 sha256=${createHash('sha256').update(payload).digest('hex')} -->\r\n${payload.replaceAll('\n', '\r\n')}<!-- /ambio:draw-first -->`
  const agents = path.join(project, 'AGENTS.md')
  fs.writeFileSync(agents, `# Team rules\r\n\r\n${block(old)}\r\n\r\nKeep this line.\r\n`)
  const mapSkill = codex.commandPath()
  fs.mkdirSync(path.dirname(mapSkill), { recursive: true })
  fs.mkdirSync(path.dirname(buildSkillPath(mapSkill)), { recursive: true })
  fs.writeFileSync(mapSkill, 'map')
  fs.writeFileSync(buildSkillPath(mapSkill), 'build')
  const changed = refreshAgentGuidance(codex, [project])
  assert.deepEqual(changed.sort(), [agents, buildSkillPath(mapSkill)].sort())
  const upgraded = fs.readFileSync(agents, 'utf8')
  assert.match(upgraded, /^# Team rules\r\n\r\n<!-- ambio:draw-first:v1 sha256=[a-f0-9]{64} -->\r\nThis project uses Ambio\. [^\r\n]+\r\n<!-- \/ambio:draw-first -->\r\n\r\nKeep this line\.\r\n$/)
  assert.equal(ruleInstalled(agentRuleFiles('codex', project)[0]), true)
  assert.equal(fs.existsSync(buildSkillPath(mapSkill)), false)
  assert.deepEqual(refreshAgentGuidance(codex, [project]), [], 'nothing left to change')
  // A block someone edited keeps their edit.
  const edited = block(old).replace('Read the relevant code.', 'Read the code twice.')
  fs.writeFileSync(agents, edited)
  assert.deepEqual(refreshAgentGuidance(codex, [project]), [])
  assert.equal(fs.readFileSync(agents, 'utf8'), edited)
})
