import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import { ChatProviders, providerUrl } from './chatProviders.ts'
import { ChatProviderProxy } from './chatProviderProxy.ts'
import { chatAgentConfig, chatAgentName, chatInstructionFiles, chatSystemPrompt, chatTitle, modelVariants, normalizeChatMessages } from './agentChat.ts'
import { catalogThinking } from './chatgptAuth.ts'
import { chatContextWindow, chatModelOptions, chatThinking } from '../src/shared/agentChat.ts'

const secure = { available: () => true, encrypt: value => Buffer.from(`encrypted:${value}`), decrypt: value => value.toString().slice(10) }
const ephemeral = { available: () => false, encrypt: () => { throw Error('Unavailable') }, decrypt: () => { throw Error('Unavailable') } }
function fixture(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir }
const input = { kind: 'openai', name: 'My service', baseUrl: 'https://api.example.com/v1', model: 'model-one', apiKey: 'test-provider-secret' }

test('provider keys are encrypted at rest, hidden from UI and recovered through the keychain', t => {
  const dir = fixture(t); const store = new ChatProviders(dir, secure)
  const profile = store.save(input)
  assert.equal(profile.hasKey, true); assert.equal(profile.persistentKey, true)
  assert.equal(JSON.stringify(store.list()).includes(input.apiKey), false)
  assert.equal(new ChatProviders(dir, secure).key(profile.id), input.apiKey)
  assert.equal(store.save({ ...input, id: profile.id, apiKey: '' }).hasKey, true)
  assert.throws(() => store.save({ ...input, id: profile.id, baseUrl: 'https://other.example/v1', apiKey: '' }), /new service URL/)
  store.remove(profile.id); assert.deepEqual(store.list(), [])
})

test('unavailable keychains keep keys only in memory and do not claim persistence', t => {
  const dir = fixture(t); const store = new ChatProviders(dir, ephemeral); const profile = store.save(input)
  assert.equal(profile.persistentKey, false); assert.equal(profile.hasKey, true)
  assert.equal(fs.readFileSync(path.join(dir, 'providers.json'), 'utf8').includes(input.apiKey), false)
  assert.equal(new ChatProviders(dir, ephemeral).get(profile.id).hasKey, false)
})

test('provider URLs forbid embedded credentials and insecure remote transport', () => {
  assert.throws(() => providerUrl('http://example.com/v1'), /HTTPS/)
  assert.throws(() => providerUrl('https://user:secret@example.com/v1'), /credentials/)
  assert.throws(() => providerUrl('https://example.com?key=secret'), /query/)
  assert.equal(providerUrl('http://127.0.0.1:1234/v1/'), 'http://127.0.0.1:1234/v1')
})

test('connection checks authenticate and enumerate real model results without echoing errors', async t => {
  const store = new ChatProviders(fixture(t), ephemeral, async (url, options) => {
    assert.equal(url, `${input.baseUrl}/models`); assert.equal(options.headers.Authorization, `Bearer ${input.apiKey}`); assert.equal(options.redirect, 'error')
    return Response.json({ data: [{ id: 'z' }, { id: 'a' }] })
  })
  assert.deepEqual((await store.test(input)).models, ['a', 'z'])
  const saved = store.save(input)
  await assert.rejects(store.test({ ...input, id: saved.id, apiKey: '', baseUrl: 'https://other.example/v1' }), /new service URL/)
})

test('credential proxy rejects unrelated local callers, injects real keys upstream, and streams the response', async t => {
  const store = new ChatProviders(fixture(t), ephemeral); const profile = store.save(input)
  let calls = 0
  const proxy = new ChatProviderProxy(store, async (url, options) => { calls++; assert.equal(url, `${input.baseUrl}/chat/completions`); assert.equal(options.headers.Authorization, `Bearer ${input.apiKey}`); assert.equal(options.redirect, 'error'); return new Response('data: hello\n\n', { headers: { 'content-type': 'text/event-stream' } }) })
  t.after(() => proxy.close()); const origin = await proxy.start()
  assert.equal((await fetch(`${origin}/${profile.id}/chat/completions`)).status, 401)
  assert.equal(calls, 0)
  const response = await fetch(`${origin}/${profile.id}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${proxy.token}` }, body: '{}' })
  assert.equal(response.status, 200); assert.equal(await response.text(), 'data: hello\n\n'); assert.equal(calls, 1)
})

test('credential proxy redacts upstream credential echoes across stream chunks', async t => {
  const store = new ChatProviders(fixture(t), ephemeral); const profile = store.save(input)
  const proxy = new ChatProviderProxy(store, async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.from(`data: before ${input.apiKey.slice(0, 8)}`))
    controller.enqueue(Buffer.from(`${input.apiKey.slice(8)} after\n\n`)); controller.close()
  } }), { headers: { 'content-type': 'text/event-stream' } }))
  t.after(() => proxy.close()); const origin = await proxy.start()
  const response = await fetch(`${origin}/${profile.id}/chat/completions`, { headers: { Authorization: `Bearer ${proxy.token}` } })
  assert.equal(await response.text(), 'data: before [redacted] after\n\n')
})

test('a /plan turn denies shell, edits, delegation and unknown tools; any other turn asks before changing anything', () => {
  const plan = chatAgentConfig(true).permission
  assert.equal(plan['*'], 'deny'); assert.equal(plan.read, 'allow'); assert.equal(plan.ambio_get_architecture, 'allow')
  assert.equal(plan.bash, undefined); assert.equal(plan.edit, undefined); assert.equal(plan.task, undefined)
  assert.equal(plan.ambio_edit_sheet, 'allow')
  const build = chatAgentConfig(false).permission
  assert.equal(build['*'], 'ask'); assert.equal(build.external_directory, 'deny'); assert.equal(build.task, 'deny')
  // Ambio opens and closes each turn's work session; agents never declare it.
  assert.equal(build.ambio_start_work, undefined); assert.equal(build.ambio_update_work, undefined)
  // Ambio records each turn's answer itself; there is no inbox to claim or reply through.
  assert.equal(build.ambio_get_inbox, undefined); assert.equal(build.ambio_reply_to_canvas, undefined)
  // Any turn may plan on the map, which changes no code.
  assert.equal(build.ambio_edit_sheet, 'allow'); assert.equal(build.ambio_edit_systems, 'allow')
  // There is no Ask agent any more, and neither prompt tells the agent what kind of work it is.
  assert.deepEqual([chatAgentName(true), chatAgentName(false)], ['ambio-plan', 'ambio-build'])
  assert.equal(chatAgentConfig(false).prompt, undefined)
  assert.doesNotMatch(chatSystemPrompt(false), /Implement only|read-only discussion|This is a/)
})

test('chat agents keep the OpenCode coding prompt and carry the Ambio rules per message', () => {
  for (const [plan, mapping] of [[true], [false], [true, true]]) assert.equal(chatAgentConfig(plan, mapping).prompt, undefined)
  assert.match(chatSystemPrompt(true), /They asked for a plan first\. Do not modify files/)
  assert.match(chatSystemPrompt(false), /Do what the person asks, whether that is an answer, a plan or a change/)
  assert.match(chatSystemPrompt(true, true), /FINAL action/)
  // Ambio chat is told its images are shown; a mapping session has no reply to show them in.
  for (const plan of [true, false]) assert.match(chatSystemPrompt(plan), /Ambio shows images and videos in your replies/)
  assert.doesNotMatch(chatSystemPrompt(true, true), /images/)
})

test('the project instruction file is the first OpenCode would read, by absolute path', t => {
  const root = fixture(t)
  assert.deepEqual(chatInstructionFiles(root), [path.join(root, 'AGENTS.md')])
  fs.writeFileSync(path.join(root, 'CONTEXT.md'), 'context')
  assert.deepEqual(chatInstructionFiles(root), [path.join(root, 'CONTEXT.md')])
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'claude')
  assert.deepEqual(chatInstructionFiles(root), [path.join(root, 'CLAUDE.md')])
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'agents')
  assert.deepEqual(chatInstructionFiles(root), [path.join(root, 'AGENTS.md')])
  fs.rmSync(path.join(root, 'AGENTS.md')); fs.mkdirSync(path.join(root, 'AGENTS.md'))
  assert.deepEqual(chatInstructionFiles(root), [path.join(root, 'CLAUDE.md')], 'a folder is not an instruction file')
})

test('every Ambio tool the chat agents pre-allow is one the MCP server advertises', () => {
  // A misspelt permission silently falls back to '*', so check the names.
  const source = fs.readFileSync(new URL('../mcp/ambio-mcp.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const core = source.slice(source.indexOf('const CORE_TOOLS = ['), source.indexOf('const MAPPING_EDIT_SYSTEMS = {'))
  const advertised = new Set([...core.matchAll(/^    name: '([^']+)',$/gm)].map(match => `ambio_${match[1]}`))
  assert.ok(advertised.size > 0)
  // These are advertised only with their endpoints: a team lead's, and every conversation's sessions and screen.
  for (const found of [source.match(/const TEAM_TOOL = \{\n  name: '([^']+)',/), source.match(/const SESSIONS_TOOL = \{\n  name: '([^']+)',/), source.match(/const SCREEN_TOOL = \{\n  name: '([^']+)',/)]) {
    assert.ok(found, 'the tool is defined')
    advertised.add(`ambio_${found[1]}`)
  }
  for (const plan of [true, false]) for (const name of Object.keys(chatAgentConfig(plan).permission).filter(key => key.startsWith('ambio_'))) assert.ok(advertised.has(name), `${chatAgentName(plan)}: ${name} is not an advertised tool`)
})

test('context windows default per provider and reject values the harness cannot use', t => {
  const store = new ChatProviders(fixture(t), ephemeral)
  assert.equal(chatContextWindow(store.save(input)), 1000000)
  assert.equal(chatContextWindow(store.save({ ...input, kind: 'compatible', baseUrl: 'http://127.0.0.1:1234/v1' })), 128000)
  const custom = store.save({ ...input, contextWindow: 400000 })
  assert.equal(custom.contextWindow, 400000); assert.equal(chatContextWindow(custom), 400000)
  for (const contextWindow of [0, 100, 1.5, 1e9]) assert.throws(() => store.save({ ...input, contextWindow }), /context window/)
})

test('message normalization renders text, the model\'s reasoning and tool activity while excluding synthetic context', () => {
  const result = normalizeChatMessages([{ info: { id: 'm', role: 'assistant' }, parts: [
    { id: 'a', type: 'text', text: 'Hello' },
    { id: 'b', type: 'reasoning', text: 'Checking the map first', time: { start: 1, end: 2 } },
    { id: 'e', type: 'reasoning', text: '  ' },
    { id: 'c', type: 'text', text: 'injected', synthetic: true },
    { id: 'd', type: 'tool', tool: 'read', state: { status: 'completed', output: 'source' } },
    { id: 'f', type: 'reasoning', text: 'Checking the source', time: { start: 3 } },
  ] }])
  assert.deepEqual(result[0].parts.map(part => [part.kind, part.text, part.live]), [
    ['text', 'Hello', undefined],
    ['reasoning', 'Checking the map first', undefined],
    ['tool', 'source', undefined],
    ['reasoning', 'Checking the source', true],
  ])
})

test('Ambio chat takes the conversation title out of replies and reasoning, and reads it once', () => {
  const messages = [
    { info: { id: 'u', role: 'user' }, parts: [{ id: 'p', type: 'text', text: 'Add a route' }, { id: 'q', type: 'text', text: 'title instruction', synthetic: true }] },
    { info: { id: 'm', role: 'assistant' }, parts: [
      { id: 'r', type: 'reasoning', text: 'Start with <ambio-title>Item route</ambio-title> then work.' },
      { id: 'a', type: 'text', text: '<ambio-title>Item quantity route</ambio-title>\nAdded the route.' },
      { id: 'b', type: 'text', text: '<ambio-title>Item quantity route</ambio-title>' },
    ] },
  ]
  const result = normalizeChatMessages(messages)
  assert.deepEqual(result.map(message => message.parts.map(part => [part.kind, part.text])), [
    [['text', 'Add a route']],
    [['reasoning', 'Start with then work.'], ['text', 'Added the route.']],
  ])
  assert.equal(chatTitle(messages), 'Item quantity route')
  assert.equal(chatTitle([messages[0]]), undefined)
})

test('reasoning normalization strips bold stars from ChatGPT thoughts while preserving code and reply markdown', () => {
  const result = normalizeChatMessages([{ info: { id: 'm', role: 'assistant' }, parts: [
    { id: 'r1', type: 'reasoning', text: '**Implementing generic request handler**' },
    { id: 'r2', type: 'reasoning', text: '**Checking `a ** b` and **routes.ts**', time: { start: 1 } },
    { id: 'r3', type: 'reasoning', text: '**', time: { start: 2 } },
    { id: 't1', type: 'text', text: '**Done** implementing.' },
  ] }])
  assert.deepEqual(result[0].parts.map(part => [part.kind, part.text]), [
    ['reasoning', 'Implementing generic request handler'],
    ['reasoning', 'Checking `a ** b` and routes.ts'],
    ['text', '**Done** implementing.'],
  ])
})

test('Ambio chat offers each model its own thinking levels from the ChatGPT catalog', () => {
  const sol = catalogThinking({ slug: 'sol', default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'xhigh' }, { effort: 'Bad level' }] })
  assert.deepEqual(sol, { levels: ['low', 'medium', 'xhigh'], default: 'low' })
  assert.equal(catalogThinking({ slug: 'plain' }), undefined)
  assert.deepEqual(catalogThinking({ default_reasoning_level: 'max', supported_reasoning_levels: [{ effort: 'high' }] }), { levels: ['high'] })

  const provider = { kind: 'openai', model: 'sol', models: ['plain'], thinking: { sol } }
  const [solOption, plainOption] = chatModelOptions(provider)
  assert.deepEqual(solOption.thinkingLevels, [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'xhigh', label: 'Extra high' }])
  assert.equal(solOption.defaultThinking, 'low')
  assert.deepEqual(plainOption, { id: 'plain', label: 'plain' }, 'levels are never copied to another model')

  assert.equal(chatThinking(provider, 'sol', 'xhigh'), 'xhigh')
  assert.equal(chatThinking(provider, 'sol', 'max', 'medium'), 'medium', 'a level the model lacks falls through')
  assert.equal(chatThinking(provider, 'sol'), 'low')
  assert.equal(chatThinking(provider, 'plain', 'high'), undefined)

  assert.deepEqual(modelVariants(provider, 'plain'), {})
  const variants = modelVariants(provider, 'sol')
  assert.equal(variants.reasoning, true)
  assert.deepEqual(Object.keys(variants.variants), ['low', 'medium', 'xhigh'])
  assert.deepEqual(variants.variants.xhigh, { reasoningEffort: 'xhigh', reasoningSummary: 'auto', include: ['reasoning.encrypted_content'] })
})
