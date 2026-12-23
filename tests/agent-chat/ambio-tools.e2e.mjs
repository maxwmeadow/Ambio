import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import test from 'node:test'
import { AgentChat } from '../../electron/agentChat.ts'
import { ChatProviders } from '../../electron/chatProviders.ts'
import { ChatProviderProxy } from '../../electron/chatProviderProxy.ts'
import { ToolsGateway } from '../../electron/toolsGateway.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const binary = path.join(ROOT, 'out', 'agent', process.platform === 'win32' ? 'opencode.exe' : 'opencode')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(manager, id, predicate) {
  let snapshot
  for (let i = 0; i < 200; i++) { snapshot = await manager.snapshot(id); if (predicate(snapshot)) return snapshot; if (snapshot.conversation.state === 'failed') assert.fail(JSON.stringify(snapshot)); await sleep(100) }
  assert.fail(`Timed out: ${JSON.stringify(snapshot)}`)
}

test('Ambio chat offers the MCP servers added in Ambio, in a /plan turn and any other, and asks before each call; its own sessions and screen tools ask nothing', { timeout: 120000 }, async t => {
  assert.ok(fs.existsSync(binary), 'Build the pinned harness with npm run build:agent')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-tools-')))
  const root = path.join(directory, 'project'); fs.mkdirSync(root)

  // A gateway with the echo fixture, which the bridge Ambio chat starts finds through this endpoint file.
  const gateway = new ToolsGateway({ configDir: path.join(directory, 'ambio') })
  await gateway.start()
  await gateway.save({ kind: 'global' }, 'echo', { command: process.execPath, args: [path.join(ROOT, 'tests', 'e2e', 'fixtures', 'echo-mcp-server.mjs')] })
  const previousEndpoint = process.env.AMBIO_TOOLS_ENDPOINT
  process.env.AMBIO_TOOLS_ENDPOINT = path.join(directory, 'ambio', 'tools-gateway.json')

  const requests = []
  const model = createServer(async (req, res) => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); return }
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body)
    const done = body.messages?.some(message => message.role === 'tool')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    const own = JSON.stringify(body.messages).match(/(sessions|screen)-tool-turn/)?.[1]
    if (!done && own) {
      // As a model does: the id its instructions give.
      const from = JSON.stringify(body.messages).match(/Your session id is (chat:[^;]+);/)?.[1]
      emit({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_sessions', type: 'function', function: { name: `ambio_${own}`, arguments: JSON.stringify({ op: own === 'screen' ? 'look' : 'list', from }) } }] })
      emit({}, 'tool_calls')
    } else if (!done) {
      emit({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_echo', type: 'function', function: { name: 'ambio-tools_echo__say', arguments: JSON.stringify({ text: 'from Ambio chat' }) } }] })
      emit({}, 'tool_calls')
    } else { emit({ role: 'assistant', content: 'Done.' }); emit({}, 'stop') }
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const providers = new ChatProviders(path.join(directory, 'chat'), { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' })
  const profile = providers.save({ kind: 'compatible', name: 'Fixture service', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: 'fixture-model', apiKey: 'fixture-provider-key' })
  const manager = new AgentChat({
    directory: path.join(directory, 'chat'), binary, providers, proxy: new ChatProviderProxy(providers),
    project: id => ({ id, rootPath: root, name: 'Fixture' }),
    mcp: () => ({ command: process.execPath, args: [path.join(ROOT, 'tests', 'agent-chat', 'mcp-fixture.mjs')] }),
    tools: () => ({ command: process.execPath, args: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', path.join(ROOT, 'mcp', 'ambio-tools.ts')] }),
    sessionsEndpoint: () => ({ url: 'http://sessions.test', token: 'sessions-token' }),
    assertExternalIdle: () => {},
    // A Build's prompt is its request, which carries what the person wrote.
  })
  t.after(async () => {
    await manager.close(); await gateway.stop(); model.closeAllConnections(); model.close()
    if (previousEndpoint === undefined) delete process.env.AMBIO_TOOLS_ENDPOINT; else process.env.AMBIO_TOOLS_ENDPOINT = previousEndpoint
    await sleep(100); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  })

  for (const [mode, extra] of [['propose', {}], ['build', {}]]) {
    const conversation = await manager.create('fixture', profile.id)
    await manager.send({ conversationId: conversation.id, text: `echo-tool-turn ${mode}`, mode, ...extra })
    // The model is offered the server's tools, and the call waits for the person.
    const asked = await until(manager, conversation.id, value => value.approvals.length)
    const offered = (requests.find(request => JSON.stringify(request.messages).includes(`echo-tool-turn ${mode}`)).tools ?? []).map(tool => tool.function.name)
    assert.ok(offered.includes('ambio-tools_echo__say'), `${mode}: ${offered.join(', ')}`)
    await manager.approve(conversation.id, asked.approvals[0].id, true)
    const result = await until(manager, conversation.id, value => value.conversation.state === 'idle' && value.messages.some(message => message.role === 'assistant' && JSON.stringify(message).includes('Done.')))
    assert.match(JSON.stringify(result.messages), /echo: from Ambio chat/, mode)
  }

  // The person's other sessions: each chat names itself, on a /plan turn too, and the call asks nothing.
  for (const plan of [false, true]) {
    const conversation = await manager.create('fixture', profile.id)
    await manager.send({ conversationId: conversation.id, text: 'sessions-tool-turn', plan })
    const result = await until(manager, conversation.id, value => value.conversation.state === 'idle' && JSON.stringify(value.messages).includes('Done.'))
    assert.ok(JSON.stringify(result.messages).includes(`Sessions fixture: list from chat:${conversation.id} at http://sessions.test with sessions-token`), JSON.stringify(result.messages))
    // So does what the person has open.
    const looking = await manager.create('fixture', profile.id)
    await manager.send({ conversationId: looking.id, text: 'screen-tool-turn', plan })
    const seen = await until(manager, looking.id, value => value.conversation.state === 'idle' && JSON.stringify(value.messages).includes('Done.'))
    assert.ok(JSON.stringify(seen.messages).includes(`Screen fixture: look from chat:${looking.id}`), JSON.stringify(seen.messages))
  }
})
