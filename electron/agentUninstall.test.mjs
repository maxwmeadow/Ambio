import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildHosts, inspectHostConfiguration } from './agentInstallers.ts'
import { removeLegacyServer, removeTomlAmbioTable, removeXmlAmbioEntry, uninstallAll, uninstallHost } from './agentUninstall.ts'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-uninstall-'))
  const appData = path.join(home, 'AppData')
  const project = path.join(home, 'project')
  fs.mkdirSync(project, { recursive: true })
  // Linux Zed reads XDG_CONFIG_HOME rather than the injected appData root.
  // Keep installs/removals inside this fixture instead of racing other workers.
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(home, 'xdg-config')
  // Other tools' configuration that must survive.
  fs.mkdirSync(path.join(home, '.cursor'), { recursive: true })
  fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh' } } }))
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "o3"\n\n[mcp_servers.github]\ncommand = "gh"\n')
  return {
    home, appData, project,
    cleanup: () => {
      try { fs.rmSync(home, { recursive: true, force: true }) } finally {
        if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
        else process.env.XDG_CONFIG_HOME = previousXdg
      }
    },
  }
}

test('uninstalling every agent removes only what Ambio wrote', () => {
  const { home, appData, project, cleanup } = fixture()
  try {
    const hosts = buildHosts(home, appData, 'linux')
    for (const host of hosts) {
      const result = host.install('/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/mcp.mjs'], '# Ambio - map', project)
      assert.ok(result.ok, `${host.id}: ${result.detail}`)
      assert.ok(inspectHostConfiguration(host, project).configured, `${host.id} not configured after install`)
    }

    const result = uninstallAll(hosts, project)
    assert.ok(result.ok, result.detail)
    for (const host of hosts) {
      const status = inspectHostConfiguration(host, project)
      assert.equal(status.configured, false, `${host.id} still configured: ${status.configuredPaths}`)
      if (host.commandPath) assert.ok(!fs.existsSync(host.commandPath(project)), `${host.id} workflow left behind`)
    }

    const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    assert.deepEqual(cursor.mcpServers, { github: { command: 'gh' } })
    const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
    assert.match(codex, /model = "o3"/)
    assert.match(codex, /\[mcp_servers\.github\]/)
    assert.doesNotMatch(codex, /ambio/)
  } finally {
    cleanup()
  }
})

test('an agent set up under the old name loses only its axiom entries', () => {
  const { home, appData, project, cleanup } = fixture()
  try {
    // Install as before the rename: every file the installers write, renamed.
    const hosts = buildHosts(home, appData, 'linux')
    const written = new Set()
    for (const host of hosts) {
      for (const file of host.install('node', ['/mcp.mjs'], '# Ambio - map', project).paths) written.add(file)
    }
    const legacyFiles = []
    for (const file of written) {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue
      const legacy = file.replace(/ambio-(map|inbox)/g, 'axiom-$1')
      const text = fs.readFileSync(file, 'utf8').replace(/ambio/g, 'axiom').replace(/Ambio/g, 'Axiom')
      if (legacy !== file) fs.rmSync(file)
      fs.mkdirSync(path.dirname(legacy), { recursive: true })
      fs.writeFileSync(legacy, text)
      legacyFiles.push(legacy)
    }

    for (const host of hosts) removeLegacyServer(host, project)
    const skillFolders = new Set(hosts.flatMap(host => host.commandPath ? [path.dirname(path.dirname(host.commandPath(project)))] : []))
    for (const file of legacyFiles) {
      if (/axiom-(map|inbox)/.test(file)) {
        // Only the skills uninstall knows about (WORK Inbox: Devin's copy).
        if (!skillFolders.has(path.dirname(path.dirname(file)))) continue
        assert.ok(!fs.existsSync(file), `${file} left behind`)
        continue
      }
      const text = fs.readFileSync(file, 'utf8')
      assert.doesNotMatch(text, /"axiom"\s*:|\[mcp_servers\.axiom\]|key="axiom"/, `${file} still lists axiom`)
    }
    const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    assert.deepEqual(cursor.mcpServers, { github: { command: 'gh' } })
    assert.match(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.github\]/)
  } finally {
    cleanup()
  }
})

test('a workflow folder shared with a still-configured agent is kept', () => {
  const { home, appData, project, cleanup } = fixture()
  try {
    const hosts = buildHosts(home, appData, 'linux')
    const copilot = hosts.find(host => host.id === 'copilot')
    const copilotCli = hosts.find(host => host.id === 'copilot-cli')
    copilot.install('node', ['/mcp.mjs'], '# Ambio', project)
    copilotCli.install('node', ['/mcp.mjs'], '# Ambio', project)
    uninstallHost(copilot, project, hosts)
    // VS Code's own files lose the entry...
    const vscodeFiles = copilot.serverLocations(project)
      .map(location => location.path)
      .filter(file => !copilotCli.serverLocations(project).some(location => location.path === file))
    for (const file of vscodeFiles) {
      if (!fs.existsSync(file)) continue
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /"ambio"/, `${file} still has Ambio`)
    }
    // ...while the CLI keeps its entry and the skill folder it shares.
    assert.ok(inspectHostConfiguration(copilotCli, project).configured, 'the CLI lost its configuration')
    assert.ok(fs.existsSync(copilotCli.commandPath(project)), 'the CLI lost the skill it still uses')
  } finally {
    cleanup()
  }
})

test('unparseable configuration is reported, never rewritten', () => {
  const { home, appData, project, cleanup } = fixture()
  try {
    const broken = path.join(home, '.cursor', 'mcp.json')
    fs.writeFileSync(broken, '{ not json')
    const cursor = buildHosts(home, appData, 'linux').find(host => host.id === 'cursor')
    const result = uninstallHost(cursor, project)
    assert.equal(result.ok, false)
    assert.equal(fs.readFileSync(broken, 'utf8'), '{ not json')
  } finally {
    cleanup()
  }
})

test('TOML and XML removal touch only the ambio entry', () => {
  assert.equal(
    removeTomlAmbioTable('a = 1\n\n[mcp_servers.ambio]\ncommand = "x"\n\n[mcp_servers.ambio.env]\nK = "v"\n\n[other]\nb = 2\n'),
    'a = 1\n\n[other]\nb = 2\n',
  )
  const xml = '<map>\n        <entry key="github"><value/></entry>\n        <entry key="ambio">\n          <value/>\n        </entry>\n      </map>'
  assert.equal(removeXmlAmbioEntry(xml), '<map>\n        <entry key="github"><value/></entry>\n      </map>')
})

test('Ambio tools sits beside every Ambio entry and leaves with it', async () => {
  const { installToolsEntry } = await import('./agentInstallers.ts')
  const { home, appData, project, cleanup } = fixture()
  try {
    const hosts = buildHosts(home, appData, 'linux')
    const ids = ['claude-code', 'codex', 'cursor', 'muse']
    for (const host of hosts.filter(candidate => ids.includes(candidate.id))) {
      assert.equal(host.install('/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/mcp.mjs'], '# Ambio - map', project).ok, true)
      const changed = installToolsEntry(host, '/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/ambio-tools.mjs'], project)
      assert.ok(changed.length > 0, `${host.id} got Ambio tools`)
      assert.deepEqual(installToolsEntry(host, '/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/ambio-tools.mjs'], project), [], `${host.id} is not rewritten`)
    }

    const claude = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'))
    assert.deepEqual(claude.mcpServers['ambio-tools'], { command: '/opt/ambio/archd', args: ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/ambio-tools.mjs', '--ambio-host=claude-code'] })
    const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
    assert.match(codex, /\[mcp_servers\.ambio-tools\]\ncommand = "\/opt\/ambio\/archd"\nargs = \[.*"--ambio-host=codex"\]/)
    assert.match(codex, /\[mcp_servers\.github\]/)
    const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    assert.deepEqual(Object.keys(cursor.mcpServers).sort(), ['ambio', 'ambio-tools', 'github'])
    // Muse needs its transport fields on every entry; they come along.
    const muse = hosts.find(host => host.id === 'muse').serverLocations(project)[0]
    const museServers = JSON.parse(fs.readFileSync(muse.path, 'utf8')).mcp_servers
    assert.equal(museServers['ambio-tools'].transport, museServers.ambio.transport)

    for (const host of hosts.filter(candidate => ids.includes(candidate.id))) uninstallHost(host, project, [])
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers['ambio-tools'], undefined)
    assert.doesNotMatch(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), /ambio/)
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers), ['github'])
  } finally {
    cleanup()
  }
})

test('Ambio tools is not added where Ambio is not installed', async () => {
  const { installToolsEntry } = await import('./agentInstallers.ts')
  const { home, appData, project, cleanup } = fixture()
  try {
    for (const host of buildHosts(home, appData, 'linux')) {
      assert.deepEqual(installToolsEntry(host, '/opt/ambio/archd', ['tools.mjs'], project), [], host.id)
    }
  } finally {
    cleanup()
  }
})

test('every host Ambio installs into gets Ambio tools beside Ambio, in its own format, and loses it on uninstall', async () => {
  const { installToolsEntry, readJson } = await import('./agentInstallers.ts')
  const { home, appData, project, cleanup } = fixture()
  // Where a host keeps servers, whether it names this server there.
  const has = (location, name) => {
    if (!fs.existsSync(location.path)) return false
    if (location.format === 'json') {
      let node = readJson(location.path)
      for (const key of location.keyPath) node = node?.[key]
      return !!node && Object.hasOwn(node, name)
    }
    const text = fs.readFileSync(location.path, 'utf8')
    return location.format === 'toml'
      ? text.split(/\r?\n/).some(line => [`[mcp_servers.${name}]`, `[mcp_servers."${name}"]`].includes(line.trim()))
      : text.includes(`<entry key="${name}">`)
  }
  try {
    const hosts = buildHosts(home, appData, 'linux')
    const covered = []
    for (const host of hosts) {
      assert.equal(host.install('/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/mcp.mjs'], '# Ambio - map', project).ok, true, host.id)
      installToolsEntry(host, '/opt/ambio/archd', ['mcp-run', '/opt/ambio/Ambio', '/opt/ambio/ambio-tools.mjs'], project)
      const withAmbio = host.serverLocations(project).filter(location => has(location, 'ambio'))
      assert.ok(withAmbio.length > 0, `${host.id} has Ambio somewhere`)
      for (const location of withAmbio) assert.ok(has(location, 'ambio-tools'), `${host.id}: ${location.path} has Ambio tools`)
      covered.push(host.id)
    }
    assert.deepEqual(covered, hosts.map(host => host.id), 'no host is skipped')
    const xml = hosts.find(host => host.id === 'jetbrains').serverLocations(project).find(location => has(location, 'ambio-tools'))
    assert.match(fs.readFileSync(xml.path, 'utf8'), /<McpServerConfiguration name="ambio-tools" command="\/opt\/ambio\/archd">[\s\S]*?--ambio-host=jetbrains/)

    uninstallAll(hosts, project)
    for (const host of hosts) for (const location of host.serverLocations(project)) {
      if (has(location, 'ambio-tools')) assert.fail(`${host.id}: ${location.path} still has Ambio tools:
${fs.readFileSync(location.path, 'utf8')}`)
    }
  } finally {
    cleanup()
  }
})
