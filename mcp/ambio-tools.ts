#!/usr/bin/env node
// Ambio tools: the MCP entry Ambio installs beside its own. Each agent starts
// this over stdio; it passes the agent's requests to the gateway inside the
// Ambio app (electron/toolsGateway.ts), which holds one connection to each MCP
// server the person added there. The gateway's port and token are in
// ~/.ambio/tools-gateway.json, written while Ambio runs.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import fs from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { gatewayInstructions } from '../src/shared/toolServers.ts'

const ENDPOINT_PATH = process.env.AMBIO_TOOLS_ENDPOINT ?? join(homedir(), '.ambio', 'tools-gateway.json')
// An agent Ambio runs passes its project folder; an installed entry starts in the agent's own folder.
const CWD = process.env.AMBIO_TOOLS_CWD || process.cwd()
// Which client started this bridge (installers and runs pass --ambio-host); some list fewer tools.
const HOST = process.argv.find(arg => arg.startsWith('--ambio-host='))?.slice('--ambio-host='.length)

class NotRunning extends Error {}

function endpoint(): { url: string; token: string } {
  try {
    const parsed = JSON.parse(fs.readFileSync(ENDPOINT_PATH, 'utf8'))
    if (typeof parsed.url === 'string' && typeof parsed.token === 'string') return parsed
  } catch { /* Ambio is not running */ }
  throw new NotRunning('Ambio is not running.')
}

async function gateway<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const { url, token } = endpoint()
  let response: Response
  try {
    response = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ cwd: CWD, host: HOST, ...body }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new NotRunning('Ambio is not running.')
  }
  if (!response.ok) throw new Error(`Ambio tools (${response.status}): ${await response.text()}`)
  return await response.json() as T
}

interface ToolsReply { version: number; instructions: string; tools: Array<Record<string, unknown> & { name: string }> }

let instructions = gatewayInstructions([], false)
let version = 0
try {
  const first = await gateway<ToolsReply>('/tools', { waitMs: 3000 })
  instructions = first.instructions
  version = first.version
} catch { /* not running yet: say so, and pick it up when it starts */ }

const server = new Server(
  { name: 'ambio-tools', version: '1.0.0' },
  { capabilities: { tools: { listChanged: true } }, instructions },
)

server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    const reply = await gateway<ToolsReply>('/tools', { waitMs: 10_000 })
    version = reply.version
    return { tools: reply.tools as any }
  } catch (error) {
    if (error instanceof NotRunning) return { tools: [] }
    throw error
  }
})

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  try {
    return await gateway('/call', { name: request.params.name, arguments: request.params.arguments ?? {} }, extra.signal) as any
  } catch (error) {
    const text = error instanceof NotRunning
      ? 'Ambio is not running, so its tools are unavailable. Ask the person to open Ambio, then try again.'
      : error instanceof Error ? error.message : String(error)
    return { isError: true, content: [{ type: 'text', text }] }
  }
})

server.onclose = () => process.exit(0)
process.stdin.once('end', () => process.exit(0))
await server.connect(new StdioServerTransport())

// Tell the agent when the list changes: a server added, removed, started, or Ambio opening.
void (async () => {
  for (;;) {
    try {
      const reply = await gateway<{ version: number }>('/wait', { version })
      if (reply.version !== version) {
        version = reply.version
        await server.sendToolListChanged().catch(() => {})
      }
    } catch {
      await new Promise(resolve => setTimeout(resolve, 5000))
    }
  }
})()
