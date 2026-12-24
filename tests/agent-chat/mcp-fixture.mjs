import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
const server = new McpServer({ name: 'ambio-chat-test', version: '1.0.0' })
server.tool('get_architecture', 'Read the project architecture', {}, async () => ({ content: [{ type: 'text', text: 'Architecture fixture: UI depends on Storage.' }] }))
server.tool('edit_sheet', 'Change architecture', {}, async () => ({ content: [{ type: 'text', text: 'Sheet updated.' }] }))
// Which session called, and that the harness gave the server Ambio's endpoint.
server.tool('sessions', 'Sessions', { op: z.string(), from: z.string().optional() }, async ({ op, from }) => ({ content: [{ type: 'text', text: `Sessions fixture: ${op} from ${from} at ${process.env.AMBIO_SESSIONS_URL} with ${process.env.AMBIO_SESSIONS_TOKEN}` }] }))
server.tool('screen', 'Screen', { op: z.string(), from: z.string().optional() }, async ({ op, from }) => ({ content: [{ type: 'text', text: `Screen fixture: ${op} from ${from}` }] }))
await server.connect(new StdioServerTransport())
