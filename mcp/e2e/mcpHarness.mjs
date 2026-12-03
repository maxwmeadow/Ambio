import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Drives the real MCP server, over real stdio, against a real archd.
 *
 * Unit tests prove the routing TABLE is right. They cannot prove a routed call
 * actually works: if a consolidated tool hands a legacy handler an argument
 * under the wrong name, the table still looks correct and the tool is broken.
 * That is the failure this harness exists to catch.
 *
 * Everything is isolated. archd runs on spare ports against a throwaway data
 * directory, and the MCP is pointed at a temporary active-project file, so a
 * developer's real workspace is never opened, written to, or read.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const ARCHD_EXE = join(ROOT, 'archd-go', `archd${process.platform === 'win32' ? '.exe' : ''}`)
const MCP_ENTRY = join(ROOT, 'mcp', 'ambio-mcp.ts')

// Deliberately not archd's defaults: a running Ambio must not be disturbed,
// and must not silently serve these requests either.
// archd requires its local API token on every request (api/auth.go). The
// harness sets its own, so it never reads a developer's real token.
const API_TOKEN = 'ambio-isolated-test-token-for-mcp-harness'
export function harnessFetch(input, init = {}) {
  return globalThis.fetch(input, { ...init, headers: { ...init.headers, Authorization: `Bearer ${API_TOKEN}` } })
}
const fetch = harnessFetch

/** Asks the OS for an unused port, so parallel harnesses cannot collide. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** A small fixture with real imports inside two source folders. */
function writeFixture(dir) {
  mkdirSync(join(dir, 'storage'), { recursive: true })
  mkdirSync(join(dir, 'api'), { recursive: true })
  writeFileSync(join(dir, 'storage', 'record.py'),
    'class Record:\n    def __init__(self, id):\n        self.id = id\n')
  writeFileSync(join(dir, 'storage', 'task_store.py'),
    'from record import Record\n\nclass TaskStore:\n    def add(self, record):\n        return Record(record)\n\n    def get(self, id):\n        return id\n')
  writeFileSync(join(dir, 'storage', 'index.py'),
    'from task_store import TaskStore\n\ndef build_index(store):\n    return store.get(1)\n')
  writeFileSync(join(dir, 'api', 'serializers.py'),
    'def to_json(obj):\n    return str(obj)\n')
  writeFileSync(join(dir, 'api', 'handlers.py'),
    'from serializers import to_json\n\ndef handle_get(request):\n    return to_json(request)\n')
  writeFileSync(join(dir, 'api', 'routes.py'),
    'from handlers import handle_get\n\ndef register(app):\n    return handle_get(app)\n')
}

async function waitForApi(apiBase, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      // Any routed response proves the listener is up; 404 is fine.
      await fetch(`${apiBase}/api/registry/services`)
      return
    } catch {
      await sleep(150)
    }
  }
  throw new Error(`archd did not start on ${apiBase} within ${timeoutMs}ms`)
}

/** One JSON-RPC conversation with the MCP server over stdio. */
class McpClient {
  constructor(child) {
    this.child = child
    this.nextId = 1
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      this.buffer += chunk
      let index
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, index).trim()
        this.buffer = this.buffer.slice(index + 1)
        if (!line) continue
        let message
        try { message = JSON.parse(line) } catch { continue }
        const resolver = this.pending.get(message.id)
        if (resolver) {
          this.pending.delete(message.id)
          resolver(message)
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { this.stderr += chunk })
  }

  request(method, params, timeoutMs = 25000) {
    const id = this.nextId++
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${method} timed out after ${timeoutMs}ms\nstderr:\n${this.stderr}`)),
        timeoutMs,
      )
      this.pending.set(id, message => { clearTimeout(timer); resolve(message) })
    })
  }

  /** Calls a tool and returns its parsed payload plus whether it errored. */
  async callTool(name, args = {}, timeoutMs = 25000) {
    const response = await this.request('tools/call', { name, arguments: args }, timeoutMs)
    const text = response?.result?.content?.[0]?.text ?? ''
    let payload = text
    try { payload = JSON.parse(text) } catch { /* some tools return prose */ }
    return { isError: !!response?.result?.isError, text, payload }
  }

  close() {
    try { this.child.stdin.end() } catch { /* already gone */ }
    try { this.child.kill() } catch { /* already gone */ }
  }
}

/**
 * Boots archd + MCP against a throwaway workspace and hands back a client.
 * Always pair with the returned `stop()`.
 */
export async function startHarness(options = {}) {
  const apiPort = await freePort()
  const wsPort = await freePort()
  const runtimePort = await freePort()
  const apiBase = `http://127.0.0.1:${apiPort}`

  const dataDir = mkdtempSync(join(tmpdir(), 'ambio-mcp-data-'))
  // A caller may point the harness at an existing project (a debugging lab)
  // instead of the generated fixture. It is never deleted in that case.
  const ownsProject = !options.projectDir
  const projectDir = options.projectDir ?? mkdtempSync(join(tmpdir(), 'ambio-mcp-project-'))
  if (ownsProject) writeFixture(projectDir)
  const minFiles = options.minFiles ?? 6

  const archd = spawn(ARCHD_EXE, [
    '-data', dataDir,
    '-api-port', String(apiPort),
    '-ws-port', String(wsPort),
    '-runtime-port', String(runtimePort),
  ], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, AMBIO_API_TOKEN: API_TOKEN } })

  let archdLog = ''
  archd.stdout.setEncoding('utf8')
  archd.stderr.setEncoding('utf8')
  archd.stdout.on('data', chunk => { archdLog += chunk })
  archd.stderr.on('data', chunk => { archdLog += chunk })

  // archd holds its folders until it has exited (Windows refuses to remove
  // them before), so cleanup waits for the exit, briefly.
  const exited = new Promise(resolve => {
    if (archd.exitCode !== null || archd.signalCode !== null) resolve()
    else archd.once('exit', () => resolve())
  })
  const cleanup = async () => {
    try { archd.kill() } catch { /* already gone */ }
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))])
    for (const dir of ownsProject ? [dataDir, projectDir] : [dataDir]) {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* windows lock */ }
    }
  }

  try {
    await waitForApi(apiBase)

    const workspaceId = options.workspaceId ?? 'harness-' + Date.now().toString(36)
    const created = await fetch(`${apiBase}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId, name: options.projectName ?? 'harness', rootPath: projectDir,
        ignoredPaths: [join(projectDir, 'node_modules', '**'), join(projectDir, '.git', '**')],
      }),
    })
    if (!created.ok) throw new Error(`workspace registration failed: ${await created.text()}`)

    // Indexing is asynchronous; wait for the graph rather than guessing.
    const deadline = Date.now() + 25000
    let snapshot = null
    while (Date.now() < deadline) {
      const res = await fetch(`${apiBase}/api/snapshot/${workspaceId}`)
      if (res.ok) {
        snapshot = await res.json()
        if ((snapshot.files?.length ?? 0) >= minFiles) break
      }
      await sleep(250)
    }
    if (!snapshot || (snapshot.files?.length ?? 0) < minFiles) {
      throw new Error(`fixture never finished indexing.\narchd log:\n${archdLog}`)
    }

    if (options.daemonOnly) return { snapshot, workspaceId, projectDir, apiBase, archdLog: () => archdLog, stop: cleanup }

    const activeProjectPath = join(dataDir, 'active_project.json')
    writeFileSync(activeProjectPath, JSON.stringify({
      workspaceId, rootPath: projectDir, name: options.projectName ?? 'harness',
    }))

    // Installer tests can launch the exact command/args written for a client.
    const launcher = options.mcpLauncher?.({ command: process.execPath, args: [MCP_ENTRY], projectDir })
      ?? { command: process.execPath, args: [MCP_ENTRY, '--ambio-host=ambio-harness'] }
    const mcp = spawn(launcher.command, launcher.args, {
      cwd: projectDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AMBIO_API_URL: apiBase,
        AMBIO_API_TOKEN: API_TOKEN,
        AMBIO_ACTIVE_PROJECT: activeProjectPath,
        ...(options.env ?? {}),
      },
    })
    const client = new McpClient(mcp)

    const initialization = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'ambio-harness', version: '1.0.0' },
    })

    return {
      client,
      // cwd: the folder the agent works in, such as a worktree of the project.
      async createClient(environment, cwd = projectDir) {
        const child = spawn(process.execPath, [MCP_ENTRY, '--ambio-host=ambio-harness'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, AMBIO_API_URL: apiBase, AMBIO_API_TOKEN: API_TOKEN, AMBIO_ACTIVE_PROJECT: activeProjectPath, ...environment } })
        const connected = new McpClient(child)
        await connected.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ambio-mapping-harness', version: '1.0.0' } })
        return connected
      },
      initialization: initialization.result,
      snapshot,
      workspaceId,
      projectDir,
      activeProjectPath,
      apiBase,
      wsUrl: `ws://127.0.0.1:${wsPort}/ws`,
      archdLog: () => archdLog,
      /** Resolves once archd has exited and its folders are removed. */
      stop: () => { client.close(); return cleanup() },
    }
  } catch (err) {
    cleanup()
    throw err
  }
}
