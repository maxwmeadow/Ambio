import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parse as parseToml } from 'smol-toml'
import { ConfigFileError, editConfig, readConfig } from './configFile.ts'

const plain = value => Array.isArray(value) ? value.map(plain) : value && typeof value === 'object' && !(value instanceof Date) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : value
const parse = text => plain(parseToml(text))

function fixture(t, name, text) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-config-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, name)
  if (text !== undefined) fs.writeFileSync(file, text)
  return { root, file, text: () => fs.readFileSync(file, 'utf8') }
}
const entry = { command: 'C:\\Ambio\\archd.exe', args: ['mcp-run', 'x "quoted"', '--ambio-host=codex'] }
const TOML = ['mcp_servers', 'ambio']
const JSON_PATH = ['mcpServers', 'ambio']
const merge = current => ({ ...current, ...entry })

// Every TOML shape a Codex or Grok file can hold, with what has to survive.
const documents = {
  empty: '',
  'no trailing newline': 'model = "o3"',
  'arrays of tables after servers': 'model = "o3"\n\n[mcp_servers.github]\ncommand = "gh"\n\n[[hooks]]\nname = "one"\n\n[[hooks]]\nname = "two"\n',
  'multi-line values that look like headers': 'notes = """\n[mcp_servers.ambio]\ncommand = "not a server"\n"""\nlist = [\n  "a", # ] comment\n  "[b]",\n]\nraw = \'\'\'\n[x]\n\'\'\'\n',
  'a parent table': '[mcp_servers]\ngithub = { command = "gh" }\n\n[tui]\ntheme = "dark"\n',
  'CRLF and comments': '# mine\r\nmodel = "o3" # why\r\n\r\n[mcp_servers."git.hub"]\r\ncommand = \'gh\'\r\n',
  'inline server map': 'mcp_servers = { github = { command = "gh" } }\nmodel = "o3"\n',
  dates: 'when = 2026-01-02T03:04:05Z\nday = 2026-01-02\nbig = 1_000\n',
}
for (const [name, source] of Object.entries(documents)) {
  test(`TOML with ${name}: adding keeps everything else and removing gives the file back`, t => {
    const f = fixture(t, 'config.toml', source)
    const before = parse(source)
    assert.equal(editConfig(f.file, 'toml', TOML, () => entry), true)
    const after = parse(f.text())
    assert.deepEqual(after.mcp_servers.ambio, entry)
    for (const [key, value] of Object.entries(before)) if (key !== 'mcp_servers') assert.deepEqual(after[key], value)
    for (const [key, value] of Object.entries(before.mcp_servers ?? {})) assert.deepEqual(after.mcp_servers[key], value)
    assert.equal(editConfig(f.file, 'toml', TOML, merge), false, 'an unchanged entry is not rewritten')
    assert.equal(editConfig(f.file, 'toml', TOML, () => undefined), true)
    assert.equal(f.text(), source === 'model = "o3"' ? source + '\n' : source)
  })
}

const existing = {
  'a table followed by an array of tables': '[mcp_servers.ambio]\ncommand = "old"\nargs = ["a"]\nstartup_timeout_sec = 30 # slow disk\n[[hooks]]\nname = "mine"\n',
  'multi-line arguments and literal strings': "[mcp_servers.'ambio'] # added by hand\nargs = [\n  'old', # first\n]\ncommand = 'old'\nstartup_timeout_sec = 30\n",
  'an environment table': '[mcp_servers.ambio.env]\nKEEP = "1"\n\n[mcp_servers.ambio]\ncommand = "old"\nstartup_timeout_sec = 30\n',
  'only an environment table': '[mcp_servers.ambio.env]\nKEEP = "1"\n',
  'an inline table': 'mcp_servers.ambio = { command = "old", startup_timeout_sec = 30 }\n',
  'inline under a parent': '[mcp_servers]\nambio = { command = "old", startup_timeout_sec = 30 }\nother = { command = "x" }\n',
  'dotted keys': 'mcp_servers.ambio.command = "old"\nmcp_servers.ambio.startup_timeout_sec = 30\nmodel = "o3"\n',
}
for (const [name, source] of Object.entries(existing)) {
  test(`TOML with Ambio as ${name}: the launch changes, the person's own fields stay, removal takes all of it`, t => {
    const f = fixture(t, 'config.toml', source)
    const before = parse(source)
    assert.equal(editConfig(f.file, 'toml', TOML, merge), true)
    const after = parse(f.text())
    assert.deepEqual(after.mcp_servers.ambio, { ...before.mcp_servers.ambio, ...entry })
    assert.deepEqual(after.hooks, before.hooks)
    if (source.includes('# slow disk')) assert.match(f.text(), /startup_timeout_sec = 30 # slow disk/)
    editConfig(f.file, 'toml', TOML, () => undefined)
    const left = parse(f.text())
    assert.equal(left.mcp_servers?.ambio, undefined)
    assert.deepEqual(left.hooks, before.hooks)
    assert.deepEqual(left.mcp_servers?.other, before.mcp_servers.other)
  })
}

test('a comment above the next table is not taken with Ambio', t => {
  const f = fixture(t, 'config.toml', '[mcp_servers.ambio]\ncommand = "x"\n# about ambio\n\n# about the next one\n[tui]\ntheme = "dark"\n')
  editConfig(f.file, 'toml', TOML, () => undefined)
  assert.equal(f.text(), '# about the next one\n[tui]\ntheme = "dark"\n')
})

test('JSON keeps comments, trailing commas, indentation, line endings and the byte order mark', t => {
  const source = '\ufeff// Zed settings\r\n{\r\n\t"theme": "One", // mine\r\n\t"mcpServers": {\r\n\t\t/* theirs */\r\n\t\t"github": { "command": "gh" },\r\n\t},\r\n}\r\n'
  const f = fixture(t, 'settings.json', source)
  editConfig(f.file, 'json', JSON_PATH, () => entry)
  const text = f.text()
  assert.ok(text.startsWith('\ufeff// Zed settings\r\n{\r\n\t"theme": "One", // mine\r\n'))
  assert.ok(text.includes('/* theirs */\r\n\t\t"github": { "command": "gh" }'))
  assert.doesNotMatch(text, /[^\r]\n/)
  assert.deepEqual(readConfig(f.file).mcpServers, { github: { command: 'gh' }, ambio: entry })
  assert.ok(text.includes('\r\n\t\t"ambio": {\r\n\t\t\t"command": '))
  editConfig(f.file, 'json', JSON_PATH, () => undefined)
  assert.equal(f.text(), source, 'removing gives the file back')
})

test('JSON files of every layout come back as they were', t => {
  for (const source of ['{"a":1,"mcpServers":{"x":{"command":"y"}}}', '{\n    "mcpServers": {}\n}\n', '{\n  "mcpServers": {\n  }\n}', '{\n  "mcpServers": { "x": {} } // why\n}\n']) {
    const f = fixture(t, 'mcp.json', source)
    editConfig(f.file, 'json', JSON_PATH, () => entry)
    assert.deepEqual(readConfig(f.file).mcpServers.ambio, entry)
    assert.equal(f.text().trim().includes('\n'), source.trim().includes('\n'))
    editConfig(f.file, 'json', JSON_PATH, () => undefined)
    assert.deepEqual(f.text().replace(/\s/g, ''), source.replace(/\s/g, ''))
  }
  const f = fixture(t, 'mcp.json', '{\n  "theme": "x"\n}\n')
  editConfig(f.file, 'json', JSON_PATH, () => ({ command: 'c' }))
  assert.equal(f.text(), '{\n  "theme": "x",\n  "mcpServers": {\n    "ambio": {\n      "command": "c"\n    }\n  }\n}\n')
})

test('JSON changes only the fields that differ inside an entry', t => {
  const f = fixture(t, 'mcp.json', '{\n  "mcpServers": {\n    "ambio": {\n      // my key\n      "env": { "KEY": "1" },\n      "command": "old",\n      "args": []\n    }\n  }\n}\n')
  editConfig(f.file, 'json', JSON_PATH, merge)
  assert.match(f.text(), /\/\/ my key\n {6}"env": \{ "KEY": "1" \}/)
  assert.deepEqual(readConfig(f.file).mcpServers.ambio, { env: { KEY: '1' }, ...entry })
})

test('a file Ambio cannot understand is reported and left byte for byte', t => {
  const cases = [
    ['a.json', '{ not json', /could not be read as JSON/], ['b.json', '[]', /valid JSON.*server map/],
    ['c.json', '{"mcpServers":[]}', /valid JSON.*server map/], ['d.json', '{"mcpServers":null}', /valid JSON.*server map/],
    ['e.json', '{"mcpServers":{},"mcpServers":{"x":{}}}', /cannot change safely/],
    ['f.toml', 'a = \n[x', /could not be read as TOML/], ['g.toml', 'mcp_servers = 3\n', /valid TOML.*server map/],
  ]
  for (const [name, source, message] of cases) {
    const f = fixture(t, name, source)
    const toml = name.endsWith('.toml')
    assert.throws(() => editConfig(f.file, toml ? 'toml' : 'json', toml ? TOML : JSON_PATH, () => entry), error => error instanceof ConfigFileError && message.test(error.message), name)
    assert.equal(f.text(), source)
    assert.deepEqual(fs.readdirSync(f.root), [name], 'no temporary file is left')
  }
  const utf16 = fixture(t, 'u.json')
  const bytes = Buffer.from('\ufeff{}', 'utf16le')
  fs.writeFileSync(utf16.file, bytes)
  assert.throws(() => editConfig(utf16.file, 'json', JSON_PATH, () => entry), /not UTF-8/)
  assert.deepEqual(fs.readFileSync(utf16.file), bytes)
})

test('a change the client makes at the same moment is kept', t => {
  const f = fixture(t, 'claude.json', '{"sessions":1}')
  let calls = 0
  editConfig(f.file, 'json', JSON_PATH, () => {
    if (++calls === 1) fs.writeFileSync(f.file, '{"sessions":2}')
    return entry
  })
  assert.equal(calls, 2)
  assert.deepEqual(readConfig(f.file), { sessions: 2, mcpServers: { ambio: entry } })
  assert.throws(() => editConfig(f.file, 'json', ['mcpServers', 'other'], () => {
    fs.writeFileSync(f.file, JSON.stringify({ sessions: Math.random() }))
    return entry
  }), /kept changing/)
})

test('a linked file stays a link, keeps its permissions, and a read-only one is refused', { skip: process.platform === 'win32' }, t => {
  const f = fixture(t, 'real.json', '{}')
  fs.chmodSync(f.file, 0o600)
  const link = path.join(f.root, 'link.json')
  fs.symlinkSync(f.file, link)
  editConfig(link, 'json', JSON_PATH, () => entry)
  assert.ok(fs.lstatSync(link).isSymbolicLink())
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600)
  assert.deepEqual(readConfig(f.file).mcpServers.ambio, entry)
  if (process.getuid() === 0) return
  fs.chmodSync(f.file, 0o400)
  assert.throws(() => editConfig(link, 'json', JSON_PATH, () => undefined), /read-only/)
})
