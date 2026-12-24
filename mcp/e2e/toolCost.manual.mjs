// Measures what Ambio's tools cost each installed agent at the start of a
// session, as the client's own service counts it (docs/MCP_SURFACE.md, "What
// each client pays"). Each setup is one real message ("reply ok") in an empty
// folder, so it uses a little of your plan. Run by hand, after adding a tool:
//   node mcp/e2e/toolCost.manual.mjs [claude-code codex antigravity-cli copilot-cli]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findDeliveryCli } from '../../electron/agentDelivery.ts'

const PROMPT = 'Reply with only: ok. Use no tools.'
const SETTLE_MS = 6000 // for MCP servers to connect before the message
const LIMIT_MS = 90_000
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-tool-cost-'))
const home = path.join(work, 'home'), cwd = path.join(work, 'project')
fs.mkdirSync(home); fs.mkdirSync(cwd)

// About 7,000 tokens of tools: a client that defers them hardly notices.
const big = path.join(work, 'big.cjs')
fs.writeFileSync(big, `const words = 'alpha river stone window market garden signal copper planet harbor velvet timber '.repeat(45)
const tools = Array.from({ length: 12 }, (_, i) => ({ name: 'probe_' + i, description: 'Probe tool ' + i + '. ' + words, inputSchema: { type: 'object', properties: { value: { type: 'string' } } } }))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'big', version: '1' } } : m.method === 'tools/list' ? { tools } : {}
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
})`)

// The real server, away from the real ~/.ambio, listing what a session Ambio runs is offered.
const ambio = client => ({
  command: process.execPath,
  args: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', fileURLToPath(new URL('../ambio-mcp.ts', import.meta.url)), `--ambio-host=${client}`],
  env: { AMBIO_WORKSPACE_ID: 'demo', AMBIO_SESSIONS_URL: 'http://127.0.0.1:9', AMBIO_SESSIONS_TOKEN: 'x', HOME: home, USERPROFILE: home },
})
const setups = client => [['alone', {}], ['with Ambio', { ambio: ambio(client) }], ['with a big server', { big: { command: process.execPath, args: [big], env: {} } }]]

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^CLAUDE(CODE|_CODE)|^ELECTRON_RUN_AS_NODE$/.test(key)))
function start(client, args) {
  const cli = findDeliveryCli(client)
  if (!cli) throw new Error('not installed')
  return spawn(cli.command, [...cli.args, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
}

/** A JSON-RPC client on stdio: `on` answers each message and calls `done` with the count. */
function converse(client, args, first, on) {
  return new Promise((resolve, reject) => {
    const child = start(client, args)
    const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    // Settled once it has gone, so its folder can be removed.
    const end = (settle, value) => { clearTimeout(timer); child.once('close', () => settle(value)); child.stdin.end(); child.kill() }
    const timer = setTimeout(() => end(reject, new Error('no answer in time')), LIMIT_MS)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    let pending = ''
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split('\n'); pending = lines.pop()
      for (const line of lines) {
        let message; try { message = JSON.parse(line) } catch { continue }
        if (message.error) return end(reject, new Error(message.error.message))
        on(message, send, tokens => end(resolve, tokens))
      }
    })
    send({ id: 1, method: 'initialize', params: first })
  })
}

async function claude(servers) {
  const child = start('claude-code', ['-p', PROMPT, '--model', 'haiku', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: servers })])
  child.stdin.end()
  let out = ''; for await (const chunk of child.stdout) out += chunk
  const result = [JSON.parse(out)].flat().at(-1).usage
  return result.input_tokens + result.cache_creation_input_tokens + result.cache_read_input_tokens
}

function codex(servers) {
  const set = (key, value) => ['-c', `${key}=${JSON.stringify(value)}`]
  // The person's own Ambio entries would be on both sides.
  const off = ['ambio', 'ambio-tools'].filter(name => !servers[name]).flatMap(name => [...set(`mcp_servers.${name}.command`, process.execPath), ...set(`mcp_servers.${name}.enabled`, false)])
  const on = Object.entries(servers).flatMap(([name, server]) => [
    ...set(`mcp_servers.${name}.command`, server.command), ...set(`mcp_servers.${name}.args`, server.args),
    ...Object.entries(server.env).flatMap(([key, value]) => set(`mcp_servers.${name}.env.${key}`, value)), ...set(`mcp_servers.${name}.enabled`, true),
  ])
  let tokens
  return converse('codex', ['app-server', ...set('features.apps', false), ...set('features.plugins', false), ...off, ...on], { clientInfo: { name: 'ambio', title: 'Ambio', version: '0.1.0' }, capabilities: {} }, (message, send, done) => {
    if (message.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'thread/start', params: { cwd, ephemeral: true } }) }
    else if (message.id === 2) setTimeout(() => send({ id: 3, method: 'turn/start', params: { threadId: message.result.thread.id, input: [{ type: 'text', text: PROMPT }] } }), SETTLE_MS)
    else if (message.method === 'thread/tokenUsage/updated') tokens = message.params.tokenUsage.last.inputTokens
    else if (message.method === 'turn/completed') done(tokens)
  })
}

/** Antigravity takes servers with the session, Copilot on its command line, as Ambio gives them. */
const acp = client => servers => {
  const copilot = client === 'copilot-cli'
  const mcpServers = copilot ? [] : Object.entries(servers).map(([name, server]) => ({ name, command: server.command, args: server.args, env: Object.entries(server.env).map(([name, value]) => ({ name, value })) }))
  const args = copilot ? ['--acp', '--additional-mcp-config', JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(servers).map(([name, server]) => [name, { ...server, tools: ['*'] }])) })] : ['acp']
  let tokens
  return converse(client, args, { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ambio', version: '0.1.0' } }, (message, send, done) => {
    if (message.id === 1) send({ id: 2, method: 'session/new', params: { cwd, mcpServers } })
    else if (message.id === 2) setTimeout(() => send({ id: 3, method: 'session/prompt', params: { sessionId: message.result.sessionId, prompt: [{ type: 'text', text: PROMPT }] } }), SETTLE_MS)
    else if (message.params?.update?.sessionUpdate === 'usage_update') tokens = message.params.update.used
    else if (message.id === 3) setTimeout(() => done(tokens), 1000) // the count may follow the answer
  })
}

const CLIENTS = { 'claude-code': claude, codex, 'antigravity-cli': acp('antigravity-cli'), 'copilot-cli': acp('copilot-cli') }
/** Settings that would put Ambio in every setup, hiding its cost. */
const OWN = { 'antigravity-cli': '.gemini/config/mcp_config.json', 'copilot-cli': '.copilot/mcp-config.json' }
const hasOwn = client => { try { return !!JSON.parse(fs.readFileSync(path.join(os.homedir(), OWN[client]), 'utf8')).mcpServers?.ambio } catch { return false } }

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CLIENTS)
try {
  await Promise.all(wanted.map(async client => {
    try {
      if (!CLIENTS[client]) throw new Error(`not one of ${Object.keys(CLIENTS).join(', ')}`)
      const counts = []
      for (const [, servers] of setups(client)) counts.push(await CLIENTS[client](servers))
      if (!counts.every(Number.isFinite)) throw new Error('it gave no token count')
      const [alone, withAmbio, withBig] = counts
      console.log(`${client}: ${alone.toLocaleString('en-US')} tokens alone, Ambio adds ${withAmbio - alone}, a big server ${withBig - alone} (${withBig - alone < 1000 ? 'defers tools' : 'loads every tool'})${hasOwn(client) ? '. Its own settings already have Ambio, so Ambio’s cost is not shown.' : ''}`)
    } catch (error) { console.log(`${client}: ${error.message}`) }
  }))
} finally {
  // A helper a client started may hold the folder a moment longer.
  for (let tries = 0; ; tries++) {
    try { fs.rmSync(work, { recursive: true, force: true }); break } catch (error) { if (tries === 20) { console.log(`Left ${work}: ${error.message}`); break } }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}
