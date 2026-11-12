import assert from 'node:assert/strict'
import test from 'node:test'
import {
  describeServer, exposedToolName, expandEnv, serversToJson, toolListLimit, gatewayInstructions, normalizeToolsFile, parseServerInput, placeholders,
  projectRootFor, serversFor, suggestName, withServer, withoutServer,
} from './toolServers.ts'

test('reads the mcpServers block server READMEs publish', () => {
  const { servers } = parseServerInput(`{
    "mcpServers": {
      "github": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-github"],
        "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "<YOUR_TOKEN>" }
      }
    }
  }`)
  assert.deepEqual(servers, { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '<YOUR_TOKEN>' } } })
  assert.deepEqual(placeholders(servers.github), ['env.GITHUB_PERSONAL_ACCESS_TOKEN'])
})

test('reads a bare entry, VS Code servers with comments, and remote shapes', () => {
  assert.deepEqual(parseServerInput('"playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] }').servers,
    { playwright: { command: 'npx', args: ['@playwright/mcp@latest'] } })
  assert.deepEqual(parseServerInput(`{
    // VS Code's mcp.json
    "servers": { "Context7": { "type": "http", "url": "https://mcp.context7.com/mcp", }, },
  }`).servers, { context7: { url: 'https://mcp.context7.com/mcp' } })
  assert.deepEqual(parseServerInput('{"mcpServers":{"linear":{"serverUrl":"https://mcp.linear.app/sse","type":"sse"}}}').servers,
    { linear: { url: 'https://mcp.linear.app/sse', transport: 'sse' } })
  assert.deepEqual(parseServerInput('```json\n{"command":"uvx","args":["mcp-server-fetch"]}\n```').servers,
    { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } })
})

test('reads the add commands clients document', () => {
  assert.deepEqual(parseServerInput('claude mcp add --transport http notion https://mcp.notion.com/mcp').servers,
    { notion: { url: 'https://mcp.notion.com/mcp' } })
  assert.deepEqual(parseServerInput('claude mcp add airtable --env AIRTABLE_API_KEY=abc -- npx -y airtable-mcp-server').servers,
    { airtable: { command: 'npx', args: ['-y', 'airtable-mcp-server'], env: { AIRTABLE_API_KEY: 'abc' } } })
  assert.deepEqual(parseServerInput('codex mcp add context7 -- npx -y @upstash/context7-mcp').servers,
    { context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] } })
  assert.deepEqual(parseServerInput('codex mcp add docs --url https://example.com/mcp --bearer-token-env-var DOCS_TOKEN').servers,
    { docs: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' } } })
  assert.deepEqual(parseServerInput('gemini mcp add sentry npx -y @sentry/mcp-server').servers,
    { sentry: { command: 'npx', args: ['-y', '@sentry/mcp-server'] } })
  assert.deepEqual(parseServerInput(`claude mcp add-json weather '{"type":"stdio","command":"/path/weather","args":["--api-key","k"]}'`).servers,
    { weather: { command: '/path/weather', args: ['--api-key', 'k'] } })
  assert.deepEqual(parseServerInput(`code --add-mcp '{"name":"my-server","command":"uvx","args":["mcp-server-fetch"]}'`).servers,
    { 'my-server': { command: 'uvx', args: ['mcp-server-fetch'] } })
})

test('explains what it could not read', () => {
  assert.throws(() => parseServerInput(''), /Paste/)
  assert.throws(() => parseServerInput('not a config'), /mcpServers/)
  assert.throws(() => parseServerInput('{"mcpServers":{"x":{"args":[]}}}'), /"x" needs a "command" .* or a "url"/)
  assert.throws(() => parseServerInput('{\n  "mcpServers": {\n    "x": { "command": "npx" "args": [] }\n  }\n}'), /^Error: Line 3: /)
  assert.throws(() => parseServerInput('{ "mcpServer": { "x": { "command": "npx" } } }'), /Servers go inside "mcpServers"; these are under "mcpServer"/)
  assert.throws(() => parseServerInput('{ "mcpServers": { "x": { "command": "npx", "env": "TOKEN=1" } } }'), /"env" in "x" should be an object/)
  assert.throws(() => parseServerInput('{ "mcpServers": { "ok": { "command": "npx" }, "bad": { "args": [] } } }'), /"bad" needs/, 'one bad entry is not dropped silently')
  assert.deepEqual(parseServerInput('{ "mcpServers": { "x": { "command": "npx", "args": "-y pkg" } } }').servers, { x: { command: 'npx', args: ['-y', 'pkg'] } })
})

test('anything readable comes back as the standard pretty mcpServers block', () => {
  const { servers } = parseServerInput('claude mcp add --transport sse linear https://mcp.linear.app/sse')
  assert.equal(serversToJson({ ...servers, ...parseServerInput('codex mcp add context7 --env K=v -- npx -y @upstash/context7-mcp').servers }), [
    '{',
    '  "mcpServers": {',
    '    "linear": {',
    '      "type": "sse",',
    '      "url": "https://mcp.linear.app/sse"',
    '    },',
    '    "context7": {',
    '      "command": "npx",',
    '      "args": ["-y", "@upstash/context7-mcp"],',
    '      "env": {',
    '        "K": "v"',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n'))
  assert.deepEqual(parseServerInput(serversToJson(servers)).servers, servers, 'the block reads back the same')
  assert.equal(describeServer({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything'] }), 'runs npx -y @modelcontextprotocol/server-everything')
  assert.equal(describeServer({ url: 'https://x.dev/mcp', headers: { A: 'b' } }), 'connects to https://x.dev/mcp')
  assert.equal(describeServer({ command: 'C:\\Program Files\\node.exe', env: { TOKEN: 'x' } }), 'runs "C:\\Program Files\\node.exe" with TOKEN')
})

test('names servers from their package or host', () => {
  assert.equal(suggestName({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] }), 'github')
  assert.equal(suggestName({ command: 'npx', args: ['@playwright/mcp@latest'] }), 'playwright')
  assert.equal(suggestName({ command: 'uvx', args: ['mcp-server-fetch'] }), 'fetch')
  assert.equal(suggestName({ url: 'https://mcp.sentry.dev/mcp' }), 'sentry')
})

test('expands environment references and leaves unknown ones', () => {
  assert.equal(expandEnv('Bearer ${TOKEN}', { TOKEN: 'abc' }), 'Bearer abc')
  assert.equal(expandEnv('${env:HOME}/x ${MISSING:-none} ${NOPE}', { HOME: '/h' }), '/h/x none ${NOPE}')
})

test('a project server wins over a global one in that project only', () => {
  let file = normalizeToolsFile({})
  file = withServer(file, { kind: 'global' }, 'docs', { command: 'global-docs' })
  file = withServer(file, { kind: 'global' }, 'github', { command: 'gh' })
  file = withServer(file, { kind: 'project', root: 'C:\\Code\\Game' }, 'docs', { command: 'game-docs' })
  assert.equal(projectRootFor(file, 'c:/code/game/Assets'), 'C:\\Code\\Game')
  assert.equal(projectRootFor(file, 'C:\\Code\\Gamer'), undefined)
  assert.deepEqual(serversFor(file, 'C:\\Code\\Game\\src').map(server => [server.name, server.config.command]), [['docs', 'game-docs'], ['github', 'gh']])
  assert.deepEqual(serversFor(file, 'C:\\Elsewhere').map(server => [server.name, server.config.command]), [['docs', 'global-docs'], ['github', 'gh']])
  file = withoutServer(file, { kind: 'project', root: 'C:\\Code\\Game' }, 'docs')
  assert.deepEqual(file.projects, {})
})

test('tool names stay within what model APIs accept', () => {
  assert.equal(exposedToolName('github', 'create_issue'), 'github__create_issue')
  assert.equal(exposedToolName('a.b', 'do it'), 'a_b__do_it')
  const long = exposedToolName('server', 'x'.repeat(80))
  assert.equal(long.length, 46)
  assert.notEqual(long, exposedToolName('server', 'x'.repeat(81)))
})

test('instructions say the tools are not Ambio’s and what each server is for', () => {
  const text = gatewayInstructions([{ name: 'unity', description: 'Controls the Unity Editor.', instructions: 'Open a scene first.', ready: true }], true)
  assert.match(text, /not Ambio’s own tools/)
  assert.match(text, /- unity: Controls the Unity Editor\.\n {2}Open a scene first\./)
  assert.match(gatewayInstructions([], false), /Ambio is not running/)
})

test('clients that send fewer tools to the model get the short list sooner', () => {
  assert.equal(toolListLimit(), 100)
  assert.equal(toolListLimit('claude-code'), 100)
  assert.equal(toolListLimit('cursor'), 25)
  assert.equal(toolListLimit('cursor-cli'), 25)
  assert.equal(toolListLimit('windsurf'), 80)
})
