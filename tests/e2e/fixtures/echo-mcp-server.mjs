// A small MCP server for Ambio tools' tests: one tool that echoes its input,
// one that reports the folder and an environment variable it started with.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'echo', version: '1.0.0' },
  { capabilities: { tools: {} }, instructions: 'Echo repeats what it is given.' },
)
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'say', description: 'Repeats the text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    { name: 'where', description: 'Where the server runs.', inputSchema: { type: 'object', properties: {} } },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (request.params.name === 'say') return { content: [{ type: 'text', text: `echo: ${request.params.arguments?.text}` }] }
  if (request.params.name === 'where') return { content: [{ type: 'text', text: JSON.stringify({ cwd: process.cwd(), token: process.env.ECHO_TOKEN ?? null }) }] }
  return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] }
})
await server.connect(new StdioServerTransport())
