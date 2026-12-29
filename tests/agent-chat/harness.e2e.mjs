import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chatContextWindow } from '../../src/shared/agentChat.ts'
import { AgentChat } from '../../electron/agentChat.ts'
import { ChatProviders } from '../../electron/chatProviders.ts'
import { ChatProviderProxy } from '../../electron/chatProviderProxy.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const binary = path.join(ROOT, 'out', 'agent', process.platform === 'win32' ? 'opencode.exe' : 'opencode')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(manager, id, predicate) {
  let snapshot
  for (let i = 0; i < 150; i++) { snapshot = await manager.snapshot(id); if (predicate(snapshot)) return snapshot; if (snapshot.conversation.state === 'failed') assert.fail(JSON.stringify(snapshot)); await sleep(100) }
  assert.fail(`Timed out: ${JSON.stringify(snapshot)}`)
}

test('real OpenCode: configured service, MCP, multi-turn history, approvals, read-only tools, cancellation and restart', { timeout: 90000 }, async t => {
  assert.ok(fs.existsSync(binary), 'Build the pinned harness with npm run build:agent')
  // Real path: macOS's /var is a link to /private/var, and the chat's tools
  // treat a path through the link as outside the project.
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-harness-')))
  const root = path.join(directory, 'project'); fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'hello.txt'), 'original')
  // The project's instructions reach the model; its own OpenCode config does not.
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Project rule: fixture-agents-marker')
  fs.writeFileSync(path.join(root, 'opencode-rule.md'), 'Project config rule: fixture-opencode-config-marker')
  fs.writeFileSync(path.join(root, 'opencode.json'), JSON.stringify({ instructions: ['opencode-rule.md'] }))
  const requests = []
  // What it did, and apart from that when it said something: both go to its pointer on the map.
  const fileSteps = [], saidSteps = []
  const model = createServer(async (req, res) => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); return }
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body)
    assert.equal(req.headers.authorization, 'Bearer fixture-provider-key')
    const last = body.messages?.filter(message => message.role === 'user').at(-1)
    const user = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content)
    const completedTool = body.messages?.some(message => message.role === 'tool')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'fixture-completion', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    if (user?.includes('slow-turn')) { emit({ role: 'assistant', content: 'Starting a long response…' }); const timer = setTimeout(() => { emit({}, 'stop'); res.end('data: [DONE]\n\n') }, 20000); res.on('close', () => clearTimeout(timer)); return }
    if ((user?.includes('approval-turn') || user?.includes('architecture-tool-turn') || user?.includes('file-read-turn') || user?.includes('question-turn')) && !completedTool) {
      const name = user.includes('architecture-tool-turn') ? 'ambio_get_architecture' : user.includes('file-read-turn') ? 'read' : user.includes('question-turn') ? 'question' : 'write'
      const args = name === 'write' ? { filePath: path.join(root, 'hello.txt'), content: 'modified' } : name === 'read' ? { filePath: path.join(root, 'hello.txt') } : name === 'question' ? { questions: [{ header: 'Approach', question: 'Which approach?', options: [{ label: 'Small', description: 'Small change' }, { label: 'Large', description: 'Large change' }] }] } : {}
      emit({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_fixture', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      emit({}, 'tool_calls')
    } else { emit({ role: 'assistant', content: completedTool ? 'The requested action was handled.' : 'Hello from the configured model service.' }); emit({}, 'stop') }
    res.write(`data: ${JSON.stringify({ id: 'fixture-completion', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 600 } } })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${model.address().port}/v1`
  const providers = new ChatProviders(path.join(directory, 'chat'), { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' })
  const profile = providers.save({ kind: 'compatible', name: 'Fixture service', baseUrl, model: 'fixture-model', apiKey: 'fixture-provider-key' })
  assert.deepEqual((await providers.test({ ...profile, apiKey: '' })).models, ['fixture-model'])
  let manager
  const makeManager = () => new AgentChat({ directory: path.join(directory, 'chat'), binary, providers, proxy: new ChatProviderProxy(providers), project: id => ({ id, rootPath: root, name: 'Fixture' }), mcp: () => ({ command: process.execPath, args: [path.join(ROOT, 'tests', 'agent-chat', 'mcp-fixture.mjs')] }), assertExternalIdle: () => {},
    // Each turn goes to the chat as written, and its end is reported (DECISIONS 2026-11-23).
    turnEnded: (conversation, outcome, answer) => { ended.push({ conversationId: conversation.id, outcome, answer }) },
    onFileStep: step => (step.thinking ? saidSteps : fileSteps).push(step) })
  const ended = []
  manager = makeManager()
  t.after(async () => { await manager.close(); model.closeAllConnections(); model.close(); await sleep(100); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) })
  const conversation = await manager.create('fixture', profile.id)
  // A /plan turn may read and draw on the map, never write or run commands.
  await manager.send({ conversationId: conversation.id, text: 'hello-turn', plan: true })
  let result = await until(manager, conversation.id, value => value.conversation.state === 'idle' && value.messages.some(message => message.role === 'assistant'))
  assert.match(JSON.stringify(result.messages), /Hello from the configured model service/)
  assert.deepEqual(result.conversation.context, { used: 1200, window: chatContextWindow(profile), last: { input: 1000, cached: 600, output: 200 } })
  const firstRequest = requests.find(request => JSON.stringify(request.messages).includes('hello-turn'))
  assert.ok(firstRequest)
  const system = JSON.stringify(firstRequest.messages.filter(message => message.role === 'system'))
  assert.match(system, /You are (?:OpenCode|opencode)/, 'OpenCode keeps its own coding prompt')
  assert.match(system, /fixture-agents-marker/, 'the project AGENTS.md is read')
  assert.match(system, /They asked for a plan first/, 'the /plan rule goes with the message')
  assert.doesNotMatch(system, /fixture-opencode-config-marker/, 'the project opencode.json is ignored')
  const planTools = (firstRequest.tools ?? []).map(tool => tool.function.name)
  assert.equal(planTools.includes('write'), false); assert.equal(planTools.includes('bash'), false); assert.equal(planTools.includes('task'), false)
  assert.ok(planTools.includes('ambio_get_architecture'), 'Read-only MCP tool is available')
  assert.ok(planTools.includes('ambio_edit_sheet'), 'A plan can be drawn on a sheet')
  await manager.send({ conversationId: conversation.id, text: 'follow-up-turn' })
  result = await until(manager, conversation.id, value => value.conversation.state === 'idle' && value.messages.filter(message => message.role === 'assistant').length >= 2)
  assert.equal(result.messages.filter(message => message.role === 'user').length, 2)
  assert.ok((await manager.commands('fixture')).some(command => command.name === 'init'))
  const nativeCall = { conversationId: conversation.id, text: '/init fixture-command-marker', command: 'init' }
  await assert.rejects(manager.send({ ...nativeCall, plan: true }), /command or its arguments are unavailable/)
  await manager.send(nativeCall)
  await until(manager, conversation.id, value => value.conversation.state === 'idle' && value.messages.filter(message => message.role === 'assistant').length >= 3)
  const nativeRequest = requests.find(request => JSON.stringify(request.messages).includes('fixture-command-marker'))
  assert.match(JSON.stringify(nativeRequest.messages), /Create or update.*AGENTS\.md/)
  assert.doesNotMatch(JSON.stringify(nativeRequest.messages), /\/init fixture-command-marker/)
  const acknowledged = await manager.create('fixture', profile.id)
  const originalCall = manager.call.bind(manager)
  manager.call = async (...args) => {
    const result = await originalCall(...args)
    if (args[1].endsWith('/prompt_async')) throw new Error('Fixture lost acknowledgement')
    return result
  }
  const uncertain = { conversationId: acknowledged.id, text: 'acknowledgement-turn', requestId: '00000000-0000-4000-8000-000000000001' }
  await assert.rejects(manager.send(uncertain), /acknowledgement was lost/)
  manager.call = originalCall
  await assert.rejects(manager.send(uncertain), /may already have been sent/)
  await assert.rejects(manager.send({ conversationId: acknowledged.id, text: 'duplicate-turn' }), /Wait for this turn/)
  await until(manager, acknowledged.id, value => value.conversation.state === 'idle')
  assert.equal(manager.cached(acknowledged.id).messages.filter(message => message.role === 'user').length, 1)
  const architecture = await manager.create('fixture', profile.id)
  await manager.send({ conversationId: architecture.id, text: 'architecture-tool-turn' })
  const architectureResult = await until(manager, architecture.id, value => value.conversation.state === 'idle')
  assert.match(JSON.stringify(architectureResult.messages), /UI depends on Storage/)
  const read = await manager.create('fixture', profile.id)
  await manager.send({ conversationId: read.id, text: 'file-read-turn' })
  const readResult = await until(manager, read.id, value => value.conversation.state === 'idle' && fileSteps.some(step => step.threadId === read.id) && saidSteps.some(step => step.threadId === read.id))
  const readPart = readResult.messages.flatMap(message => message.parts).find(part => part.tool === 'read')
  const readTargets = [{ path: path.join(root, 'hello.txt'), operation: 'read' }]
  assert.deepEqual(readPart.fileTargets, readTargets)
  assert.deepEqual(fileSteps.filter(step => step.threadId === read.id).map(({ itemId, targets, phase }) => ({ itemId, targets, phase })), [
    { itemId: readPart.id, targets: readTargets, phase: 'running' },
    { itemId: readPart.id, targets: readTargets, phase: undefined },
  ])
  const reply = readResult.messages.at(-1).parts.find(part => part.kind === 'text')
  assert.deepEqual(saidSteps.filter(step => step.threadId === read.id).map(({ itemId, targets, said }) => ({ itemId, targets, said })), [{ itemId: reply.id, targets: [], said: true }], 'its reply is told once')
  const question = await manager.create('fixture', profile.id)
  await manager.send({ conversationId: question.id, text: 'question-turn' })
  const questionRequest = await until(manager, question.id, value => value.questions.length)
  await manager.answer(question.id, questionRequest.questions[0].id, [['Small']])
  await until(manager, question.id, value => value.conversation.state === 'idle')
  const build = await manager.create('fixture', profile.id)
  await manager.send({ conversationId: build.id, text: 'approval-turn' })
  const approval = await until(manager, build.id, value => value.approvals.length)
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'original')
  // Conversations work side by side: another one runs while this one waits for approval.
  await manager.send({ conversationId: conversation.id, text: 'overlapping-turn' })
  await until(manager, conversation.id, value => value.conversation.state === 'idle')
  await assert.rejects(manager.approve(conversation.id, approval.approvals[0].id, true), /no longer pending/)
  await manager.approve(build.id, approval.approvals[0].id, false)
  await until(manager, build.id, value => value.conversation.state === 'idle')
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'original')
  assert.ok(ended.some(item => item.conversationId === build.id), 'the ended turn is reported')
  const allowed = await manager.create('fixture', profile.id)
  const queuedBuild = { conversationId: allowed.id, text: 'approval-turn', requestId: '00000000-0000-4000-8000-000000000002' }
  await manager.send(queuedBuild)
  await manager.send(queuedBuild)
  const allowedRequest = await until(manager, allowed.id, value => value.approvals.length)
  await manager.approve(allowed.id, allowedRequest.approvals[0].id, true)
  await until(manager, allowed.id, value => value.conversation.state === 'idle')
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'modified')
  assert.equal(fileSteps.some(step => step.threadId === build.id && step.phase === undefined), false, 'A denied write never completes')
  assert.deepEqual(fileSteps.find(step => step.threadId === allowed.id && step.phase === undefined)?.targets, [{ path: path.join(root, 'hello.txt'), operation: 'write' }])
  const answered = ended.find(item => item.conversationId === allowed.id)
  assert.ok(answered?.answer, `the completed turn is answered with what the agent wrote: ${JSON.stringify(ended)}`)
  await manager.send({ conversationId: conversation.id, text: 'slow-turn' })
  await until(manager, conversation.id, value => JSON.stringify(value.messages).includes('Starting a long response'))
  await manager.stop(conversation.id)
  assert.equal(manager.cached(conversation.id).conversation.state, 'interrupted')
  const count = requests.length; await manager.close(); manager = makeManager()
  await manager.send(queuedBuild)
  const restored = await manager.snapshot(conversation.id)
  assert.ok(restored.messages.length >= 5); assert.equal(restored.conversation.state, 'interrupted')
  assert.ok(restored.messages.some(message => message.stopped))
  assert.match(JSON.stringify(restored.messages), /Starting a long response/)
  await sleep(200); assert.equal(requests.length, count, 'Restart does not resend a turn')
  const recovery = makeManager()
  await assert.rejects(recovery.snapshot(conversation.id), /previous integrated agent is still running/)
  assert.throws(() => recovery.assertRootAvailable(root), /previous integrated agent/)
  await recovery.stop(conversation.id)
  await manager.close(); manager = recovery
  await manager.snapshot(conversation.id)
  assert.equal(requests.length, count, 'Recovering an orphan does not replay inference')
  await manager.close()
  const receiptPath = path.join(directory, 'chat', 'runtime', createHash('sha256').update('fixture').digest('hex'), 'process.json')
  fs.writeFileSync(receiptPath, JSON.stringify({ pid: process.pid, stamp: 'a-different-process-creation-time', rootPath: root, binary }))
  manager = makeManager()
  await manager.snapshot(conversation.id)
  assert.equal(requests.length, count, 'A recycled PID is discarded without terminating an unrelated process')
})

test('deleting a saved native chat removes its transcript across restart without starting a harness', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-delete-'))
  try {
    const record = { id: 'saved', workspaceId: 'fixture', rootPath: fs.realpathSync(directory), title: 'Finished question', providerId: 'fixture', model: 'fixture', state: 'idle', createdAt: 1, updatedAt: 2 }
    fs.writeFileSync(path.join(directory,'conversations.json'),JSON.stringify([record]))
    fs.writeFileSync(path.join(directory,'saved.json'),JSON.stringify([{id:'reply',role:'assistant',parts:[]}]))
    const options = { directory, binary: 'must-not-launch', providers: {}, proxy: new ChatProviderProxy({}), project: id => ({id,rootPath:directory}) }
    const manager = new AgentChat(options)
    assert.equal(manager.list('fixture').length,1)
    manager.remove('saved')
    assert.equal(fs.existsSync(path.join(directory,'saved.json')),false)
    assert.throws(() => manager.cached('saved'),/unavailable/)
    assert.equal(new AgentChat(options).list('fixture').length,0)
    fs.writeFileSync(path.join(directory,'conversations.json'),JSON.stringify([{...record,state:'working'}]))
    const restored = new AgentChat(options)
    // Restart safely marks working records interrupted; a genuinely active
    // in-process turn is tested by setting its persisted object back to working.
    restored.conversations[0].state='working'
    assert.throws(() => restored.remove('saved'),/Stop/)
    assert.equal(restored.list('fixture').length,1)
  } finally { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) }
})
