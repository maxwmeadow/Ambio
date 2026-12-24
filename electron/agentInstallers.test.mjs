import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  allowAmbioInAntigravityCli,
  buildHosts,
  configuredLaunch,
  detectHosts,
  inspectHostConfiguration,
  needsMigration,
  refreshAmbioEntry,
} from './agentInstallers.ts'
import { readConfig } from './configFile.ts'
import { getPlatformPaths } from './platformPaths.ts'

function hostWith(locations) {
  return { serverLocations: () => locations, triggerKind: 'slash command' }
}

test('detects Ambio in JSON server maps without mistaking another server for it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-json-'))
  try {
    const configured = path.join(root, 'configured.json')
    const unrelated = path.join(root, 'unrelated.json')
    fs.writeFileSync(configured, JSON.stringify({ mcpServers: { ambio: { command: 'node' } } }))
    fs.writeFileSync(unrelated, JSON.stringify({ mcpServers: { github: { command: 'node' } } }))

    const status = inspectHostConfiguration(hostWith([
      { format: 'json', path: configured, keyPath: ['mcpServers'] },
      { format: 'json', path: unrelated, keyPath: ['mcpServers'] },
    ]))

    assert.equal(status.configured, true)
    assert.deepEqual(status.configuredPaths, [configured])
    assert.deepEqual(status.unreadablePaths, [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('checks nested project configuration and deduplicates a shared file path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-project-'))
  try {
    const configPath = path.join(root, 'config.json')
    fs.writeFileSync(configPath, JSON.stringify({
      projects: { [root]: { mcpServers: { ambio: { command: 'node' } } } },
    }))

    const status = inspectHostConfiguration(hostWith([
      { format: 'json', path: configPath, keyPath: ['mcpServers'] },
      { format: 'json', path: configPath, keyPath: ['projects', root, 'mcpServers'] },
    ]))

    assert.equal(status.configured, true)
    assert.deepEqual(status.configuredPaths, [configPath])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('detects exact Codex TOML tables but ignores comments and text that only looks like one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-toml-'))
  try {
    const configured = path.join(root, 'configured.toml')
    const unrelated = path.join(root, 'unrelated.toml')
    fs.writeFileSync(configured, '[mcp_servers."ambio"]\ncommand = "node"\n')
    fs.writeFileSync(unrelated, '# [mcp_servers.ambio]\nnotes = """\n[mcp_servers.ambio]\n"""\n')

    assert.equal(inspectHostConfiguration(hostWith([
      { format: 'toml', path: configured, keyPath: ['mcp_servers'] },
    ])).configured, true)
    assert.equal(inspectHostConfiguration(hostWith([
      { format: 'toml', path: unrelated, keyPath: ['mcp_servers'] },
    ])).configured, false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('reports malformed existing JSON as unreadable instead of unconfigured', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agent-broken-'))
  try {
    const configPath = path.join(root, 'broken.json')
    fs.writeFileSync(configPath, '{ not valid json')

    const status = inspectHostConfiguration(hostWith([
      { format: 'json', path: configPath, keyPath: ['mcpServers'] },
    ]))

    assert.equal(status.configured, false)
    assert.deepEqual(status.unreadablePaths, [configPath])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Codex install and reinstall preserve TOML, write a skill, and tag the harness', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-codex-install-'))
  try {
    const codex = buildHosts(home).find(host => host.id === 'codex')
    assert.ok(codex)

    const configPath = path.join(home, '.codex', 'config.toml')
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, [
      'model = "gpt-5.6"',
      '',
      '[mcp_servers."ambio"]',
      'command = "old-node"',
      'args = ["old-script", "--old-option"]',
      '',
      '[mcp_servers.github]',
      'command = "github-server"',
      '',
    ].join('\n'))

    const result = codex.install('node', ['C:/Ambio/mcp/ambio-mcp.js'], '# Map this codebase')
    assert.equal(result.ok, true)
    assert.equal(codex.command, '$ambio-map')

    const reinstall = codex.install('node', ['C:/Ambio/mcp/ambio-mcp.js'], '# Map this codebase')
    assert.equal(reinstall.ok, true)

    const config = fs.readFileSync(configPath, 'utf8')
    assert.match(config, /--ambio-host=codex/)
    assert.equal((config.match(/^\[mcp_servers\."?ambio"?\]$/gm) ?? []).length, 1)
    assert.doesNotMatch(config, /old-script|--old-option/)
    assert.match(config, /model = "gpt-5\.6"/)
    assert.match(config, /\[mcp_servers\.github\]\ncommand = "github-server"/)

    const skillPath = path.join(home, '.agents', 'skills', 'ambio-map', 'SKILL.md')
    const inboxSkillPath = path.join(home, '.agents', 'skills', 'ambio-inbox', 'SKILL.md')
    const skill = fs.readFileSync(skillPath, 'utf8')
    assert.match(skill, /^---\nname: ambio-map\ndescription:/)
    assert.match(skill, /# Map this codebase/)
    // The inbox is retired (DECISIONS 2026-11-16): its skill is not written, and an old one is removed.
    assert.ok(!result.paths.includes(inboxSkillPath))
    assert.equal(fs.existsSync(inboxSkillPath), false)

    const status = inspectHostConfiguration(codex)
    assert.equal(status.configured, true)
    assert.equal(status.workflowInstalled, true)
    assert.equal(status.workflowPath, skillPath)
    fs.mkdirSync(path.dirname(inboxSkillPath), { recursive: true })
    fs.writeFileSync(inboxSkillPath, 'old inbox skill')
    codex.install('node', ['C:/Ambio/mcp/ambio-mcp.js'], '# Map this codebase')
    assert.equal(fs.existsSync(inboxSkillPath), false, 'reinstalling removes the retired inbox skill')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('every harness installs its workflow and MCP in current supported locations', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-modern-installers-'))
  const home = path.join(root, 'home')
  const appData = path.join(root, 'appdata')
  const project = path.join(root, 'project')
  const brief = '# Map this codebase'
  fs.mkdirSync(project, { recursive: true })

  try {
    const legacyCopilotPrompt = path.join(project, '.github', 'prompts', 'ambio-map.prompt.md')
    fs.mkdirSync(path.dirname(legacyCopilotPrompt), { recursive: true })
    fs.writeFileSync(legacyCopilotPrompt, brief)
    const legacyAntigravityConfig = path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json')
    fs.mkdirSync(path.dirname(legacyAntigravityConfig), { recursive: true })
    fs.writeFileSync(legacyAntigravityConfig, JSON.stringify({ mcpServers: { ambio: { command: 'old', args: ['/old/ambio-mcp.mjs'] } } }))

    const expectations = {
      'claude-code': {
        command: '/ambio-map',
        skill: path.join(home, '.claude', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.claude.json'),
      },
      'claude-desktop': {
        command: 'Ask Claude in chat to map this project',
        config: path.join(appData, 'Claude', 'claude_desktop_config.json'),
      },
      codex: {
        command: '$ambio-map',
        skill: path.join(home, '.agents', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.codex', 'config.toml'),
      },
      grok: {
        command: '/ambio-map',
        skill: path.join(home, '.grok', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.grok', 'config.toml'),
      },
      muse: {
        command: '/ambio-map',
        skill: path.join(home, '.config', 'muse', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.config', 'muse', 'settings.json'),
      },
      cursor: {
        command: '/ambio-map',
        skill: path.join(home, '.cursor', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.cursor', 'mcp.json'),
      },
      'copilot-cli': {
        command: '/ambio-map',
        skill: path.join(home, '.copilot', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.copilot', 'mcp-config.json'),
      },
      windsurf: {
        command: '/ambio-map',
        skill: path.join(home, '.codeium', 'windsurf', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      },
      antigravity: {
        command: 'Use the ambio-map skill',
        skill: path.join(home, '.gemini', 'config', 'skills', 'ambio-map', 'SKILL.md'),
        config: path.join(home, '.gemini', 'config', 'mcp_config.json'),
      },
      jetbrains: {
        command: 'Prompt AI Assistant in chat to map this project',
        config: path.join(home, '.ai', 'mcp', 'mcp.json'),
      },
      zed: {
        command: 'Ask Zed AI Assistant to map this project',
        // Zed reads ~/.config/zed on macOS and Linux alike, and only on
        // Windows does it sit under the application-data root.
        config: process.platform === 'win32'
          ? path.join(appData, 'Zed', 'settings.json')
          : path.join(home, '.config', 'zed', 'settings.json'),
      },
    }

    for (const host of buildHosts(home, appData)) {
      const expected = expectations[host.id]
      assert.ok(expected, `missing expectation for ${host.id}`)

      const result = host.install('node', ['C:/Ambio/mcp/ambio-mcp.js'], brief, project)
      assert.equal(result.ok, true, `${host.id}: ${result.detail}`)
      assert.equal(host.command, expected.command)
      if (expected.skill) {
        assert.equal(host.commandPath?.(project), expected.skill)
        assert.equal(fs.existsSync(expected.skill), true, `${host.id} skill missing`)
        assert.match(fs.readFileSync(expected.skill, 'utf8'), /^---\nname: ambio-map\ndescription:/)
        assert.equal(fs.existsSync(path.join(expected.skill, '..', '..', 'ambio-inbox', 'SKILL.md')), false, `${host.id} still gets the retired inbox skill`)
      }
      assert.equal(fs.existsSync(expected.config), true, `${host.id} current MCP config missing`)

      const status = inspectHostConfiguration(host, project)
      assert.equal(status.configured, true, `${host.id} was not detected as configured`)
      assert.equal(status.workflowInstalled, true, `${host.id} workflow was not detected`)
    }

    assert.equal(
      fs.existsSync(path.join(home, '.codeium', 'windsurf', 'mcp_config.json')),
      true,
      'legacy Cascade remains configured alongside current Devin Local',
    )
    assert.equal(fs.existsSync(legacyCopilotPrompt), false, 'generated Copilot prompt was migrated to a skill')
    assert.match(fs.readFileSync(legacyAntigravityConfig, 'utf8'), /--ambio-host=antigravity/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('platformPaths resolves correct directories for macOS, Windows, and Linux', () => {
  // Expectations are built with path.join, never as literals: this runs on all
  // three hosts, and join emits backslashes on Windows.
  const home = path.join(path.sep, 'Users', 'testuser')
  const mac = getPlatformPaths(home, 'darwin')
  assert.equal(mac.appDataDir, path.join(home, 'Library', 'Application Support'))
  assert.equal(mac.isMac, true)

  const win = getPlatformPaths('C:\\Users\\testuser', 'win32')
  assert.equal(win.isWin, true)

  // configDir reads XDG_CONFIG_HOME when it is set, so clear it to assert the
  // fallback against the home passed in.
  const previousXdgConfigHome = process.env.XDG_CONFIG_HOME
  delete process.env.XDG_CONFIG_HOME
  try {
    const linuxHome = path.join(path.sep, 'home', 'testuser')
    const linux = getPlatformPaths(linuxHome, 'linux')
    assert.equal(linux.configDir, path.join(linuxHome, '.config'))
    assert.equal(linux.isLinux, true)

    process.env.XDG_CONFIG_HOME = path.join(path.sep, 'custom', 'xdg')
    assert.equal(
      getPlatformPaths(linuxHome, 'linux').configDir,
      path.join(path.sep, 'custom', 'xdg'),
      'an explicit XDG_CONFIG_HOME must win over the default',
    )
  } finally {
    if (previousXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdgConfigHome
  }
})

test('the running Ambio takes over every ambio entry another build wrote, and nothing else', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-refresh-'))
  try {
    const hosts = buildHosts(home)
    const antigravity = hosts.find(host => host.id === 'antigravity')
    const codex = hosts.find(host => host.id === 'codex')
    const jsonPath = path.join(home, '.gemini', 'config', 'mcp_config.json')
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true })
    fs.writeFileSync(jsonPath, JSON.stringify({ mcpServers: {
      ambio: { command: 'node', args: [String.raw`C:\old\Axiom\mcp\ambio-mcp.ts`, '--ambio-host=antigravity'], env: { KEEP: '1' } },
      other: { command: 'node', args: ['other.js'] },
    } }))
    const launch = [String.raw`C:\new\Axiom-claude\mcp\ambio-mcp.ts`]
    assert.deepEqual(refreshAmbioEntry(antigravity, 'node', launch), [jsonPath])
    const servers = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).mcpServers
    assert.deepEqual(servers.ambio, { command: 'node', args: [...launch, '--ambio-host=antigravity'], env: { KEEP: '1' } })
    assert.deepEqual(servers.other, { command: 'node', args: ['other.js'] })
    assert.deepEqual(refreshAmbioEntry(antigravity, 'node', launch), [], 'an entry already current is not rewritten')

    // A packaged Ambio launches through archd; the host flag stays.
    const tomlPath = path.join(home, '.codex', 'config.toml')
    fs.mkdirSync(path.dirname(tomlPath), { recursive: true })
    fs.writeFileSync(tomlPath, ['model = "x"', '', '[mcp_servers.ambio]', 'command = "node"', 'args = ["/old/mcp/ambio-mcp.ts", "--ambio-host=codex"]', 'startup_timeout_sec = 30', '', '[mcp_servers.github]', 'command = "gh"', ''].join('\n'))
    assert.deepEqual(refreshAmbioEntry(codex, '/app/archd', ['mcp-run', '/app/Ambio', '/app/resources/mcp/ambio-mcp.mjs']), [tomlPath])
    assert.equal(fs.readFileSync(tomlPath, 'utf8'), ['model = "x"', '', '[mcp_servers.ambio]', 'command = "/app/archd"', 'args = ["mcp-run", "/app/Ambio", "/app/resources/mcp/ambio-mcp.mjs", "--ambio-host=codex"]', 'startup_timeout_sec = 30', '', '[mcp_servers.github]', 'command = "gh"', ''].join('\n'))

    // Someone pointed Ambio's entry at their own wrapper: leave it.
    fs.writeFileSync(jsonPath, JSON.stringify({ mcpServers: { ambio: { command: 'my-wrapper', args: ['--debug'] } } }))
    assert.deepEqual(refreshAmbioEntry(antigravity, 'node', launch), [])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

const old = (host, folder = '/old') => ({ command: `${folder}/archd`, args: ['mcp-run', `${folder}/Ambio`, `${folder}/mcp/ambio-mcp.mjs`, `--ambio-host=${host}`] })
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file }
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-external-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const appData = path.join(home, 'appdata')
  return { home, appData, host: (id, platform = 'linux', overrides = {}) => buildHosts(home, appData, platform, overrides).find(host => host.id === id) }
}

test('an entry that will not start Ambio is a problem, and adding Ambio again fixes it', t => {
  const f = fixture(t)
  const program = write(path.join(f.home, 'archd'), '')
  const script = write(path.join(f.home, 'ambio-mcp.mjs'), '')
  const args = ['mcp-run', program, script]
  for (const id of ['claude-desktop', 'codex', 'cursor', 'muse', 'zed']) {
    const host = f.host(id)
    const problems = () => inspectHostConfiguration(host).problems.map(problem => problem.kind)
    assert.ok(host.install(program, args, '# Ambio').ok)
    assert.deepEqual(problems(), [], id)
    const { format, path: file, keyPath } = host.serverLocations()[0]
    const good = fs.readFileSync(file, 'utf8')
    const spoil = [
      ['disabled', entry => ({ ...entry, disabled: true })], ['disabled', entry => ({ ...entry, enabled: false })],
      ['missing', () => old(id)], ['missing', entry => ({ ...entry, args: ['mcp-run', '/gone/Ambio', script] })],
      ['malformed', () => ({ args: [] })], ['malformed', entry => ({ ...entry, args: 'one string' })],
    ]
    for (const [kind, change] of spoil) {
      if (format === 'json') {
        const document = JSON.parse(good)
        document[keyPath[0]].ambio = change(document[keyPath[0]].ambio)
        fs.writeFileSync(file, JSON.stringify(document))
      } else {
        const entry = change({ command: program, args })
        fs.writeFileSync(file, '[mcp_servers.ambio]\n' + Object.entries(entry).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n') + '\n')
      }
      assert.deepEqual(problems(), [kind], `${id} ${kind}`)
      assert.equal(configuredLaunch(host), undefined, 'a broken entry is not a launch to test')
      const repaired = host.install(program, args, '# Ambio')
      assert.ok(repaired.ok, repaired.detail)
      assert.deepEqual(problems(), [], `${id} ${kind} repaired`)
    }
    assert.deepEqual(configuredLaunch(host), { path: file, command: program, args: [...args, `--ambio-host=${id}`], env: {} })
  }
})

test('adding Ambio again keeps what the person set on its entry', t => {
  const f = fixture(t)
  const cursor = f.host('cursor')
  write(cursor.configPath(), { mcpServers: { ambio: { ...old('cursor'), env: { KEEP: '1' }, timeout: 60, disabled: true } } })
  assert.ok(cursor.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(readConfig(cursor.configPath()).mcpServers.ambio, { command: 'node', args: ['/new/ambio-mcp.mjs', '--ambio-host=cursor'], env: { KEEP: '1' }, timeout: 60 })
  // A remote server under Ambio's name shares nothing with a local one.
  write(cursor.configPath(), { mcpServers: { ambio: { type: 'http', url: 'https://example.test', headers: { A: 'b' } } } })
  assert.ok(cursor.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(readConfig(cursor.configPath()).mcpServers.ambio, { command: 'node', args: ['/new/ambio-mcp.mjs', '--ambio-host=cursor'] })
  // A person's choice of tools outlives the default.
  const copilot = f.host('copilot-cli')
  write(copilot.configPath(), { mcpServers: { ambio: { ...old('copilot-cli'), tools: ['get_architecture'] } } })
  assert.ok(copilot.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(readConfig(copilot.configPath()).mcpServers.ambio.tools, ['get_architecture'])
})

test('a file Ambio cannot change is a failure that says so, with nothing else set up', t => {
  const f = fixture(t)
  const project = path.join(f.home, 'project')
  fs.mkdirSync(project)
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const host of buildHosts(f.home, f.appData, platform)) {
      const files = host.serverLocations().filter(location => location.role === 'setup')
      for (const location of files) write(location.path, '{ broken = [')
      const result = host.install('node', ['/new/ambio-mcp.mjs'], '# Ambio', project)
      assert.equal(result.ok, false, host.id)
      assert.match(result.detail, /could not be read as (JSON|TOML)/, host.id)
      assert.doesNotMatch(result.detail, /Added Ambio/)
      assert.equal(!!host.commandPath && fs.existsSync(host.commandPath()), false, `${host.id} has no skill without its server`)
      for (const location of files) assert.equal(fs.readFileSync(location.path, 'utf8'), '{ broken = [')
      assert.equal(inspectHostConfiguration(host).unreadablePaths.length, files.length)
      for (const location of files) fs.rmSync(location.path)
    }
  }
  assert.deepEqual(fs.readdirSync(project), [])
})

test('an app that reads two files is only set up when both have Ambio', t => {
  const f = fixture(t)
  const windsurf = f.host('windsurf')
  const script = write(path.join(f.home, 'ambio-mcp.mjs'), '')
  const [cascade, devin] = windsurf.serverLocations().map(location => location.path)
  write(devin, '{ broken')
  const result = windsurf.install('node', [script], '# Ambio')
  assert.equal(result.ok, false)
  assert.match(result.detail, /part of the setup needs repair.*could not be read as JSON/)
  assert.ok(readConfig(cascade).mcpServers.ambio)
  fs.writeFileSync(devin, '{}')
  assert.deepEqual(inspectHostConfiguration(windsurf).problems.map(problem => [problem.kind, problem.path]), [['absent', devin]])
  assert.ok(windsurf.install('node', [script], '# Ambio').ok)
  assert.deepEqual(inspectHostConfiguration(windsurf).problems, [])
})

test('Windsurf on macOS moves out of the folder it never read', t => {
  const f = fixture(t)
  const windsurf = f.host('windsurf', 'darwin')
  const current = path.join(f.home, '.config', 'devin', 'mcp_config.json')
  assert.ok(windsurf.serverLocations().some(location => location.path === current))
  const former = write(path.join(f.appData, 'devin', 'mcp_config.json'), { mcpServers: { ambio: old('windsurf'), theirs: { command: 'x' } } })
  const formerSkill = write(path.join(f.appData, 'devin', 'skills', 'ambio-map', 'SKILL.md'), 'ambio')
  assert.equal(needsMigration(windsurf), true)
  assert.ok(windsurf.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.ok(readConfig(current).mcpServers.ambio)
  assert.deepEqual(readConfig(former).mcpServers, { theirs: { command: 'x' } })
  assert.equal(fs.existsSync(formerSkill), false)
  assert.equal(needsMigration(windsurf), false)
  assert.equal(needsMigration(f.host('windsurf', 'win32')), false, 'on Windows that folder is the right one')
})

test('Copilot in VS Code moves once to the file its harness reads', t => {
  const f = fixture(t)
  const copilot = f.host('copilot-cli')
  const profile = write(path.join(f.appData, 'Code', 'User', 'mcp.json'), { servers: { ambio: old('copilot'), theirs: { command: 'x' } } })
  assert.equal(needsMigration(copilot), true)
  assert.ok(copilot.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(readConfig(copilot.configPath()).mcpServers.ambio, { type: 'local', tools: ['*'], command: 'node', args: ['/new/ambio-mcp.mjs', '--ambio-host=copilot-cli'] })
  assert.deepEqual(readConfig(profile).servers.theirs, { command: 'x' })
  // Taking Ambio out of the new file by hand is the person's decision.
  fs.writeFileSync(copilot.configPath(), '{}')
  assert.equal(needsMigration(copilot), false)
  // Nor does Ambio come back on for someone who turned it off.
  fs.writeFileSync(profile, JSON.stringify({ servers: { ambio: { ...old('copilot'), disabled: true } } }))
  assert.equal(needsMigration(copilot), false)
  fs.writeFileSync(profile, JSON.stringify({ servers: { ambio: old('copilot') } }))
  assert.equal(needsMigration(copilot), true)
  fs.writeFileSync(copilot.configPath(), JSON.stringify({ mcpServers: { ambio: { ...old('copilot-cli'), disabled: true } } }))
  assert.equal(needsMigration(copilot), false)
  // A profile without Ambio is never given it.
  fs.writeFileSync(profile, '{"servers":{}}')
  assert.ok(copilot.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(readConfig(profile), { servers: {} })
})

test('JetBrains gets the file its IDEs read, and the one Ambio made up goes', t => {
  const f = fixture(t)
  const ide = path.join(f.appData, 'JetBrains', 'IntelliJIdea2025.3')
  const invented = '<application>\n  <component name="LlmMcpServers">\n    <option name="servers">\n      <map>\n        <entry key="ambio">\n          <value>\n            <McpServerConfiguration name="ambio" command="node"><args /></McpServerConfiguration>\n          </value>\n        </entry>\n      </map>\n    </option>\n  </component>\n</application>'
  const former = write(path.join(ide, 'options', 'llm.mcpServers.xml'), invented)
  const mixed = write(path.join(f.appData, 'JetBrains', 'PyCharm2024.1', 'options', 'llm.mcpServers.xml'), invented.replace('</component>', '</component>\n  <component name="Theirs" />'))
  // A file located for that version is not where servers go now.
  const jetbrains = f.host('jetbrains', 'linux', { jetbrains: former })
  assert.equal(needsMigration(jetbrains), true)
  assert.ok(jetbrains.install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.deepEqual(jetbrains.serverLocations().map(location => location.path), [path.join(f.home, '.ai', 'mcp', 'mcp.json'), path.join(f.home, '.jetbrains', 'mcp', 'mcp.json')])
  for (const location of jetbrains.serverLocations()) assert.equal(readConfig(location.path).mcpServers.ambio.command, 'node')
  assert.equal(fs.existsSync(former), false, 'nothing of anyone else was in it')
  assert.match(fs.readFileSync(mixed, 'utf8'), /Theirs/)
  assert.doesNotMatch(fs.readFileSync(mixed, 'utf8'), /ambio/)
  assert.equal(needsMigration(jetbrains), false)
})

test('JetBrains is found by its IDEs, and an old one is told what it can read', t => {
  const f = fixture(t)
  assert.ok(f.host('jetbrains').install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  for (const folder of ['Toolbox', 'consentOptions', 'options']) fs.mkdirSync(path.join(f.appData, 'JetBrains', folder), { recursive: true })
  assert.equal(detectHosts(f.home, f.appData, 'linux').jetbrains, false, 'its own files are no evidence of an IDE')
  fs.mkdirSync(path.join(f.appData, 'JetBrains', 'WebStorm2025.2'))
  assert.equal(detectHosts(f.home, f.appData, 'linux').jetbrains, true)
  assert.match(f.host('jetbrains').restartDetail, /from version 2025\.3 on/)
  fs.mkdirSync(path.join(f.appData, 'JetBrains', 'WebStorm2026.1'))
  assert.match(f.host('jetbrains').restartDetail, /turn on Ambio/)
})

test('Antigravity CLI settings Ambio cannot read do not stop the setup', t => {
  const f = fixture(t)
  const settings = write(path.join(f.home, '.gemini', 'antigravity-cli', 'settings.json'), '{ broken')
  assert.equal(allowAmbioInAntigravityCli(f.home), null)
  assert.ok(f.host('antigravity').install('node', ['/new/ambio-mcp.mjs'], '# Ambio').ok)
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ broken')
  fs.writeFileSync(settings, '// mine\n{ "permissions": { "allow": ["a"] } }\n')
  assert.equal(allowAmbioInAntigravityCli(f.home), settings)
  assert.match(fs.readFileSync(settings, 'utf8'), /^\/\/ mine/)
  assert.deepEqual(readConfig(settings).permissions.allow, ['a', 'mcp(ambio/*)'])
})
