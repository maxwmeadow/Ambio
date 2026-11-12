import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import { join } from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { ToolListChangedNotificationSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'
import {
  allServers, toolListLimit, expandEnv, exposedToolName, gatewayInstructions, isRemote, normalizeToolsFile,
  placeholders, scopeKey, serversFor, withServer, withoutServer,
  type ConnectionState, type ScopedToolServer, type ToolServerConfig, type ToolServerScope, type ToolServerStatus, type ToolsFile,
} from '../src/shared/toolServers.ts'

/**
 * Ambio tools' gateway. Ambio holds one connection to each MCP server the
 * person added (~/.ambio/tools.json) and serves their combined tools on a
 * loopback port. Every agent reaches it through the small `ambio-tools` stdio
 * server Ambio installs (mcp/ambio-tools.ts), which finds the port and token
 * in ~/.ambio/tools-gateway.json. So a server is set up once, starts once and
 * is shared by Claude Code, Codex, Antigravity and the rest.
 */

export type { ConnectionState, ToolServerStatus } from '../src/shared/toolServers.ts'

export interface ExposedTool extends Omit<Tool, 'name'> { name: string }

export interface GatewayEndpoint { url: string; token: string; pid: number }

const CONNECT_TIMEOUT_MS = 120_000
const CALL_TIMEOUT_MS = 600_000
const STDERR_LINES = 20
const MAX_BODY = 32 * 1024 * 1024

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref?.())

function plainError(error: unknown, stderr: string[]): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/\b401\b|unauthori[sz]ed/i.test(message) || (error as { name?: string })?.name === 'UnauthorizedError') {
    return 'The server asked to sign in. Ambio can’t sign in to servers for you yet; if the server accepts an API token, add it as an Authorization header.'
  }
  if (/ENOENT/.test(message)) return `Couldn’t find the command. Check that it is installed and on your PATH.${stderr.length ? `\n${stderr.join('\n')}` : ''}`
  const tail = stderr.length ? `\n${stderr.slice(-8).join('\n')}` : ''
  return `${message}${tail}`
}

class Connection {
  state: ConnectionState = 'idle'
  error?: string
  tools: Tool[] = []
  instructions?: string
  private client?: Client
  private stderr: string[] = []
  private starting?: Promise<void>
  private closing = false

  readonly server: ScopedToolServer
  private readonly env: NodeJS.ProcessEnv
  private readonly changed: () => void

  constructor(server: ScopedToolServer, env: NodeJS.ProcessEnv, changed: () => void) {
    this.server = server
    this.env = env
    this.changed = changed
  }

  get fingerprint() { return JSON.stringify(this.server.config) }

  start(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve()
    if (this.starting) return this.starting
    this.closing = false
    this.state = 'starting'
    this.error = undefined
    this.changed()
    this.starting = this.connect().then(
      () => { this.state = 'ready'; this.changed() },
      error => { this.state = 'failed'; this.error = plainError(error, this.stderr); void this.dispose(); this.changed() },
    ).finally(() => { this.starting = undefined })
    return this.starting
  }

  private async connect(): Promise<void> {
    const config = this.server.config
    const vars = this.env as Record<string, string | undefined>
    const expand = (value: string) => expandEnv(value, vars)
    const expandMap = (map?: Record<string, string>) => map ? Object.fromEntries(Object.entries(map).map(([key, value]) => [key, expand(value)])) : undefined
    const open = async (transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport) => {
      const client = new Client({ name: 'ambio-tools', version: '1.0.0' }, { capabilities: {} })
      transport.onclose = () => this.closed(client)
      try {
        await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS })
      } catch (error) {
        // Stop a process that started but never answered.
        await client.close().catch(() => {})
        throw error
      }
      return client
    }
    if (isRemote(config)) {
      const url = new URL(expand(config.url))
      const requestInit = { headers: expandMap(config.headers) ?? {} }
      if (config.transport === 'sse') this.client = await open(new SSEClientTransport(url, { requestInit }))
      else {
        try { this.client = await open(new StreamableHTTPClientTransport(url, { requestInit })) } catch (error) {
          // Older servers speak only SSE; the MCP spec has clients try it next.
          if (/\b401\b|unauthori[sz]ed/i.test(String(error))) throw error
          this.client = await open(new SSEClientTransport(url, { requestInit }))
        }
      }
    } else {
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(this.env)) if (value !== undefined && !key.startsWith('ELECTRON_')) env[key] = value
      Object.assign(env, expandMap(config.env))
      const transport = new StdioClientTransport({
        command: expand(config.command),
        args: (config.args ?? []).map(expand),
        env,
        cwd: config.cwd ? expand(config.cwd) : this.server.scope.kind === 'project' ? this.server.scope.root : os.homedir(),
        stderr: 'pipe',
      })
      transport.stderr?.on('data', (chunk: Buffer) => {
        this.stderr.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean))
        this.stderr.splice(0, Math.max(0, this.stderr.length - STDERR_LINES))
      })
      this.client = await open(transport)
    }
    this.instructions = this.client.getInstructions()
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      await this.refreshTools().catch(() => {})
      this.changed()
    })
    await this.refreshTools()
  }

  private async refreshTools(): Promise<void> {
    if (!this.client) return
    if (!this.client.getServerCapabilities()?.tools) { this.tools = []; return }
    const tools: Tool[] = []
    let cursor: string | undefined
    do {
      const page = await this.client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS })
      tools.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor)
    this.tools = tools
  }

  private closed(client: Client) {
    if (this.closing || this.client !== client) return
    this.client = undefined
    this.state = 'failed'
    this.error = `The server stopped.${this.stderr.length ? `\n${this.stderr.slice(-8).join('\n')}` : ''}`
    this.changed()
  }

  async call(tool: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {
    if (this.state !== 'ready') await this.start()
    if (!this.client) throw new Error(this.error ?? 'The server is not running.')
    return await this.client.callTool({ name: tool, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS, resetTimeoutOnProgress: true }) as CallToolResult
  }

  private async dispose(): Promise<void> {
    const client = this.client
    this.client = undefined
    await client?.close().catch(() => {})
  }

  async stop(): Promise<void> {
    this.closing = true
    this.state = 'idle'
    await this.starting?.catch(() => {})
    await this.dispose()
  }
}

export interface ToolsGatewayOptions {
  configDir: string
  /** The environment servers start with; defaults to Ambio's own. */
  env?: () => NodeJS.ProcessEnv
  /** Called whenever a server's state, tools or the list changes. */
  onChange?: () => void
}

export class ToolsGateway {
  private file: ToolsFile = { mcpServers: {}, projects: {} }
  private fileText = ''
  private connections = new Map<string, Connection>()
  // Starts from the clock so a restarted Ambio never repeats a version a bridge already saw.
  private version = Date.now()
  private waiters = new Set<() => void>()
  private server?: http.Server
  private token = randomBytes(32).toString('hex')
  private notifyTimer?: NodeJS.Timeout

  private readonly options: ToolsGatewayOptions

  constructor(options: ToolsGatewayOptions) { this.options = options }

  get filePath() { return join(this.options.configDir, 'tools.json') }
  get endpointPath() { return join(this.options.configDir, 'tools-gateway.json') }

  async start(): Promise<GatewayEndpoint> {
    this.reload()
    fs.watchFile(this.filePath, { interval: 2000 }, () => this.reload())
    this.server = http.createServer((request, response) => { void this.handle(request, response) })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address() as { port: number }
    const endpoint = { url: `http://127.0.0.1:${address.port}`, token: this.token, pid: process.pid }
    fs.mkdirSync(this.options.configDir, { recursive: true })
    const temp = `${this.endpointPath}.tmp`
    fs.writeFileSync(temp, JSON.stringify(endpoint, null, 2), { mode: 0o600 })
    fs.renameSync(temp, this.endpointPath)
    return endpoint
  }

  async stop(): Promise<void> {
    fs.unwatchFile(this.filePath)
    try {
      const current = JSON.parse(fs.readFileSync(this.endpointPath, 'utf8')) as GatewayEndpoint
      if (current.token === this.token) fs.rmSync(this.endpointPath, { force: true })
    } catch { /* already gone */ }
    for (const waiter of this.waiters) waiter()
    this.server?.closeAllConnections?.()
    this.server?.close()
    await Promise.all([...this.connections.values()].map(connection => connection.stop()))
    this.connections.clear()
  }

  // ─── The list ──────────────────────────────────────────────────────────────

  /** Re-read tools.json, which the person or an agent may also edit by hand. */
  reload(): void {
    let text = ''
    try { text = fs.readFileSync(this.filePath, 'utf8') } catch { /* no servers yet */ }
    if (text === this.fileText && this.fileText !== '') return
    let raw: unknown = {}
    try { raw = text.trim() ? JSON.parse(text) : {} } catch { return /* mid-edit; keep the last good list */ }
    this.fileText = text
    this.file = normalizeToolsFile(raw)
    this.reconcile()
  }

  private write(next: ToolsFile): void {
    let existing: Record<string, unknown> = {}
    try { existing = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) } catch { /* new file */ }
    const text = JSON.stringify({ ...existing, mcpServers: next.mcpServers, projects: next.projects }, null, 2)
    fs.mkdirSync(this.options.configDir, { recursive: true })
    const temp = `${this.filePath}.tmp`
    fs.writeFileSync(temp, text, { mode: 0o600 })
    fs.renameSync(temp, this.filePath)
    this.fileText = text
    this.file = normalizeToolsFile(JSON.parse(text))
    this.reconcile()
  }

  /** Stop what was removed, changed or turned off; start every global server. */
  private reconcile(): void {
    const wanted = new Map(allServers(this.file).filter(server => !server.config.disabled)
      .map(server => [this.key(server), server]))
    for (const [key, connection] of this.connections) {
      const next = wanted.get(key)
      if (!next || JSON.stringify(next.config) !== connection.fingerprint) {
        this.connections.delete(key)
        void connection.stop()
      }
    }
    for (const server of wanted.values()) if (server.scope.kind === 'global') void this.connection(server).start()
    this.changed()
  }

  private key(server: Pick<ScopedToolServer, 'name' | 'scope'>) { return `${scopeKey(server.scope)}/${server.name}` }

  private connection(server: ScopedToolServer): Connection {
    const key = this.key(server)
    let connection = this.connections.get(key)
    if (!connection) {
      connection = new Connection(server, this.options.env?.() ?? process.env, () => this.changed())
      this.connections.set(key, connection)
    }
    return connection
  }

  private changed(): void {
    this.version++
    for (const waiter of this.waiters) waiter()
    this.waiters.clear()
    // Several servers starting at once land as one update.
    clearTimeout(this.notifyTimer)
    this.notifyTimer = setTimeout(() => this.options.onChange?.(), 100)
    this.notifyTimer.unref?.()
  }

  statuses(): ToolServerStatus[] {
    return allServers(this.file).map(server => {
      const connection = this.connections.get(this.key(server))
      return {
        name: server.name,
        scope: server.scope,
        config: server.config,
        state: server.config.disabled ? 'off' : connection?.state ?? 'idle',
        ...(connection?.error ? { error: connection.error } : {}),
        tools: (connection?.tools ?? []).map(tool => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}) })),
        placeholders: placeholders(server.config),
      }
    })
  }

  /** Save a server in one place, replacing `previous` (its old name). */
  async save(scope: ToolServerScope, name: string, config: ToolServerConfig, previous?: { scope: ToolServerScope; name: string }): Promise<ToolServerStatus> {
    return (await this.saveAcross([scope], name, config, previous ? { scopes: [previous.scope], name: previous.name } : undefined))[0]
  }

  /**
   * Save a server everywhere it applies (all projects, or each chosen project),
   * replacing where it was before, and start it so the person sees whether it
   * works. Other projects start theirs when an agent first works there.
   */
  async saveAcross(scopes: ToolServerScope[], name: string, config: ToolServerConfig, previous?: { scopes: ToolServerScope[]; name: string }): Promise<ToolServerStatus[]> {
    let next = this.file
    for (const scope of previous?.scopes ?? []) next = withoutServer(next, scope, previous!.name)
    for (const scope of scopes) next = withServer(next, scope, name, config)
    this.write(next)
    const keys = new Set(scopes.map(scopeKey))
    const saved = allServers(this.file).filter(candidate => candidate.name === name && keys.has(scopeKey(candidate.scope)))
    if (!config.disabled && saved[0]) await this.connection(saved[0]).start()
    return this.statuses().filter(status => status.name === name && keys.has(scopeKey(status.scope)))
  }

  remove(scope: ToolServerScope, name: string): void {
    this.removeAcross([scope], name)
  }

  removeAcross(scopes: ToolServerScope[], name: string): void {
    let next = this.file
    for (const scope of scopes) next = withoutServer(next, scope, name)
    this.write(next)
  }

  async restart(scope: ToolServerScope, name: string): Promise<void> {
    const server = allServers(this.file).find(candidate => candidate.name === name && scopeKey(candidate.scope) === scopeKey(scope))
    if (!server || server.config.disabled) return
    const key = this.key(server)
    await this.connections.get(key)?.stop()
    this.connections.delete(key)
    await this.connection(server).start()
  }

  // ─── What agents get ───────────────────────────────────────────────────────

  private active(cwd: string | undefined): Connection[] {
    return serversFor(this.file, cwd).filter(server => !server.config.disabled).map(server => this.connection(server))
  }

  /** The tools and instructions for an agent working in `cwd`, waiting up to `waitMs` for servers still starting. */
  async toolsFor(cwd: string | undefined, waitMs = 0, host?: string): Promise<{ version: number; instructions: string; tools: ExposedTool[] }> {
    const connections = this.active(cwd)
    const starting = connections.map(connection => connection.state === 'failed' ? Promise.resolve() : connection.start())
    if (waitMs > 0) await Promise.race([Promise.allSettled(starting), delay(waitMs)])
    const instructions = gatewayInstructions(connections.map(connection => ({
      name: connection.server.name,
      description: connection.server.config.description,
      instructions: connection.instructions,
      ready: connection.state === 'ready',
    })), true)
    const tools = this.exposed(connections).map(entry => entry.tool)
    if (tools.length <= toolListLimit(host)) return { version: this.version, instructions, tools }
    return { version: this.version, instructions, tools: indexTools(connections.map(connection => connection.server.name)) }
  }

  private exposed(connections: Connection[]): Array<{ tool: ExposedTool; connection: Connection; original: string }> {
    return connections.filter(connection => connection.state === 'ready').flatMap(connection => connection.tools.map(tool => ({
      connection,
      original: tool.name,
      tool: { ...tool, name: exposedToolName(connection.server.name, tool.name), description: `[${connection.server.name}] ${tool.description ?? tool.title ?? tool.name}` },
    })))
  }

  async call(cwd: string | undefined, name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {
    const connections = this.active(cwd)
    if (name === LIST_TOOL) {
      const server = typeof args?.server === 'string' ? args.server : undefined
      const entries = this.exposed(connections).filter(entry => !server || entry.connection.server.name === server)
      return { content: [{ type: 'text', text: entries.length
        ? entries.map(({ tool }) => `${tool.name}: ${tool.description}\ninput: ${JSON.stringify(tool.inputSchema)}`).join('\n\n')
        : 'No tools match. Leave out "server" to list every tool.' }] }
    }
    if (name === CALL_TOOL && typeof args?.name === 'string') {
      return this.call(cwd, args.name, args.arguments && typeof args.arguments === 'object' ? args.arguments as Record<string, unknown> : {})
    }
    let match = this.exposed(connections).find(entry => entry.tool.name === name)
    if (!match) {
      // A server that stopped since the agent listed its tools: start it again once.
      const owner = connections.find(connection => name.startsWith(`${connection.server.name}__`))
      if (owner && owner.state !== 'ready') {
        await owner.start()
        match = this.exposed([owner]).find(entry => entry.tool.name === name)
      }
    }
    if (!match) {
      return { isError: true, content: [{ type: 'text', text: `Ambio tools has no tool named ${name} for this project. The server may have been removed or turned off in Ambio.` }] }
    }
    try {
      return await match.connection.call(match.original, args)
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: `${match.connection.server.name}: ${error instanceof Error ? error.message : String(error)}` }] }
    }
  }

  // ─── Loopback endpoint ─────────────────────────────────────────────────────

  private authorized(request: http.IncomingMessage): boolean {
    const header = request.headers.authorization ?? ''
    const given = Buffer.from(header.replace(/^Bearer\s+/i, ''))
    const expected = Buffer.from(this.token)
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      if (response.headersSent) return
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    // Browsers send Origin; agents' stdio bridge does not. Refusing it keeps web pages out.
    if (request.method !== 'POST' || request.headers.origin || !this.authorized(request)) return send(403, { error: 'forbidden' })
    let size = 0
    const chunks: Buffer[] = []
    try {
      for await (const chunk of request) {
        size += (chunk as Buffer).length
        if (size > MAX_BODY) return send(413, { error: 'too large' })
        chunks.push(chunk as Buffer)
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any> : {}
      const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
      switch (request.url) {
        case '/tools': return send(200, await this.toolsFor(cwd, Math.min(Number(body.waitMs) || 0, 30_000), typeof body.host === 'string' ? body.host : undefined))
        case '/call': return send(200, await this.call(cwd, String(body.name ?? ''), body.arguments ?? {}))
        case '/wait': {
          // Long poll: answers as soon as anything changes, or after 25 s.
          if (body.version === this.version) {
            await new Promise<void>(resolve => {
              const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve() }
              const timer = setTimeout(done, 25_000)
              this.waiters.add(done)
              request.once('close', done)
            })
          }
          return send(200, { version: this.version })
        }
        default: return send(404, { error: 'not found' })
      }
    } catch (error) {
      return send(500, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

export const LIST_TOOL = 'list_tools'
export const CALL_TOOL = 'call_tool'

/** The two tools offered in place of a list too long for agents to take. */
function indexTools(servers: string[]): ExposedTool[] {
  return [
    {
      name: LIST_TOOL,
      description: `Lists the tools of the MCP servers the person added in Ambio (${servers.join(', ')}), with what each takes. Call this first, then call_tool.`,
      inputSchema: { type: 'object', properties: { server: { type: 'string', description: 'Only this server’s tools.' } } },
    },
    {
      name: CALL_TOOL,
      description: 'Calls one tool from list_tools by its full name (server__tool) with its arguments.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, arguments: { type: 'object' } }, required: ['name'] },
    },
  ]
}
