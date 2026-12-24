import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudeModels, codexModels, copilotModels, grokModels, validModel, codexAvailableAccess, codexAccessPending, inspectCodex, listModels } from './agentModels.ts'
import { deliveryPlan } from './agentDelivery.ts'

test('each agent’s own model list is read the way it publishes it', () => {
  assert.deepEqual(codexModels(JSON.stringify({ models: [
    { slug: 'b', display_name: 'B', visibility: 'list', priority: 2 },
    { slug: 'hidden', display_name: 'H', visibility: 'hide', priority: 0 },
    { slug: 'a', display_name: 'A', visibility: 'list', priority: 1 },
  ] })), [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }])
  assert.deepEqual(codexModels('not json'), [])
  const help = [
    '  `defaultMode`: agent mode', '    - One of "interactive"', '',
    '  `model`: AI model to use for Copilot CLI', '    - "claude-sonnet-5.5"', '    - "gpt-6.1-sol"', '',
    '  `other`: something', '    - "not-a-model"',
  ].join('\n')
  assert.deepEqual(copilotModels(help).map(model => model.id), ['claude-sonnet-5.5', 'gpt-6.1-sol'])
  assert.equal(validModel('claude-opus-5-5'), true)
  assert.equal(validModel('x; rm -rf /'), false)
})

test('a chosen model reaches each agent with its own flag, and none is passed by default', () => {
  const mcp = { command: 'node', args: ['mcp.js'] }
  const turn = { readOnly: true, model: 'opus' }
  const args = host => deliveryPlan(host, mcp, 'ws', 'p', turn).args
  for (const host of ['copilot-cli', 'cursor-cli', 'grok']) assert.equal(args(host)[args(host).indexOf('--model') + 1], 'opus', host)
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p', turn).sdk.options.model, 'opus')
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: true }).sdk.options.model, undefined)
  assert.ok(args('codex').includes('model="opus"'))
  for (const host of ['codex', 'copilot-cli']) {
    const plain = deliveryPlan(host, mcp, 'ws', 'p', { readOnly: true }).args
    assert.ok(!plain.includes('--model') && !plain.some(arg => arg.startsWith('model=')), host)
  }
})

test('a chosen effort reaches Claude Code and Codex with their own flags, and none is passed by default', () => {
  const mcp = { command: 'node', args: ['mcp.js'] }
  const claude = deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: true, model: 'opus', effort: 'xhigh' }).sdk.options
  assert.equal(claude.effort, 'xhigh')
  assert.ok(deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: true, model: 'gpt-6.1-sol', effort: 'high' }).args.includes('model_reasoning_effort="high"'))
  assert.equal(deliveryPlan('claude-code', mcp, 'ws', 'p', { readOnly: true, model: 'opus' }).sdk.options.effort, undefined)
  assert.ok(!deliveryPlan('codex', mcp, 'ws', 'p', { readOnly: true }).args.some(arg => arg.startsWith('model_reasoning_effort=')))
})

// Captured from the official @xai-official/grok 1.0.67 native binary, without login.
test('Grok catalog excludes authentication notices and its default heading', () => {
  assert.deepEqual(grokModels('You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n'), [{ id: 'grok-4.6', label: 'grok-4.6' }, { id: 'grok-4.5', label: 'grok-4.5' }])
})

test('Codex host access returns immediately while delayed discovery runs, then uses the qualified cache', async () => {
  const launcher = { command: process.execPath, args: ['-e', `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;setTimeout(()=>console.log(JSON.stringify({id:m.id,result:m.method==='initialize'?{userAgent:'codex/0.163.0'}:{data:[]}})),150)})`] }
  const cold = codexAvailableAccess(launcher)
  assert.deepEqual(cold, ['confirm', 'full'])
  // The host list says its levels are still coming, so the inbox reads it again.
  assert.equal(codexAccessPending(launcher), true)
  assert.deepEqual(codexAvailableAccess(launcher), ['confirm', 'full'])
  await inspectCodex(launcher)
  assert.deepEqual(codexAvailableAccess(launcher), ['confirm', 'auto', 'full'])
  assert.equal(codexAccessPending(launcher), false)
  const older = { command: process.execPath, args: ['-e', `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id!==undefined)console.log(JSON.stringify({id:m.id,result:m.method==='initialize'?{userAgent:'codex/0.162.0'}:{data:[]}}))})`] }
  assert.deepEqual(codexAvailableAccess(older), ['confirm', 'full'])
  await inspectCodex(older)
  assert.deepEqual(codexAvailableAccess(older), ['confirm', 'full'])
  // A server that will not start is not started again on every host-list read.
  const broken = { command: process.execPath, args: ['-e', 'process.exit(1)'] }
  const failed = inspectCodex(broken)
  assert.equal((await failed).userAgent, '')
  assert.equal(inspectCodex(broken), failed)
  assert.equal(codexAccessPending(broken), false)
  assert.deepEqual(codexAvailableAccess(broken), ['confirm', 'full'])
})

test('a refresh asks an updated Codex again, past both catalog caches', async () => {
  // A Codex updated in place keeps its executable: only a fresh read sees its new list.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-codex-models-'))
  const listFile = path.join(dir, 'models.json')
  fs.writeFileSync(listFile, JSON.stringify(['gpt-old']))
  const launcher = { command: process.execPath, args: ['-e', `const fs=require('node:fs');require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;const data=JSON.parse(fs.readFileSync(${JSON.stringify(listFile)},'utf8')).map(model=>({model}));console.log(JSON.stringify({id:m.id,result:m.method==='initialize'?{userAgent:'codex/0.170.0'}:{data}}))})`] }
  try {
    assert.deepEqual((await listModels('codex', launcher, dir)).map(model => model.id), ['gpt-old'])
    fs.writeFileSync(listFile, JSON.stringify(['gpt-old', 'gpt-new']))
    assert.deepEqual((await listModels('codex', launcher, dir)).map(model => model.id), ['gpt-old'], 'within the cache window the old list stands')
    const refresh = listModels('codex', launcher, dir, { fresh: true })
    assert.equal(listModels('codex', launcher, dir, { fresh: true }), refresh, 'simultaneous refreshes share the fresh lookup')
    assert.deepEqual((await refresh).map(model => model.id), ['gpt-old', 'gpt-new'])
    assert.deepEqual((await listModels('codex', launcher, dir)).map(model => model.id), ['gpt-old', 'gpt-new'], 'the fresh list is what later reads get')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Claude Code’s models are named with their versions, and its default is marked', () => {
  const listed = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportsEffort: false },
    { value: 'claude-opus-5-4', resolvedModel: 'claude-opus-5-4', displayName: 'Opus 5.4' },
    { value: 'x; rm -rf /', displayName: 'Bad' },
  ]
  const models = claudeModels(listed)
  assert.deepEqual(models.map(model => [model.id, model.label, model.detail, !!model.isDefault]), [
    ['opus', 'Opus 5.5', 'Moves to newer versions', true],
    ['sonnet', 'Sonnet 5.5', 'Moves to newer versions', false],
    ['claude-opus-5-4', 'Opus 5.4', 'claude-opus-5-4', false],
  ])
  assert.deepEqual(models[0].thinkingLevels.map(level => level.id), ['low', 'high'])
  assert.equal(models[1].thinkingLevels, undefined)
  // The person's own Claude Code setting is what no choice runs with.
  assert.deepEqual(claudeModels(listed, 'claude-sonnet-5-5').filter(model => model.isDefault).map(model => model.id), ['sonnet'])
})
