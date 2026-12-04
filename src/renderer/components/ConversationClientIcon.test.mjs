import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./ConversationClientIcon.tsx', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  loader: { '.svg': 'dataurl' },
})

const module = { exports: {} }
const require = createRequire(import.meta.url)
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  name => (name === 'react' ? React : require(name)),
  module,
  module.exports,
)

const {
  ConversationClientIcon,
  conversationClients,
  diagonalSlices,
  diagonalSlashes,
  normalizeClientIconId,
} = module.exports

test('diagonalSlices and diagonalSlashes divide 2, 3, and 4 clients along "/" cuts', () => {
  const halves = diagonalSlices(2)
  assert.equal(halves.length, 2)
  assert.equal(halves[0].clipPath, 'polygon(0% 0%, 100% 0%, 0% 100%)')
  assert.equal(halves[1].clipPath, 'polygon(0% 100%, 100% 0%, 100% 100%)')
  assert.deepEqual(diagonalSlashes(2), [{ x1: 0, y1: 25, x2: 25, y2: 0 }])

  const thirds = diagonalSlices(3)
  assert.equal(thirds.length, 3)
  assert.equal(thirds[1].xPct, 50)
  assert.equal(thirds[1].yPct, 50)
  assert.equal(diagonalSlashes(3).length, 2)

  assert.equal(diagonalSlices(4).length, 4)
  assert.equal(diagonalSlashes(4).length, 3)
})

test('ConversationClientIcon renders single logo and multi-client diagonal splits', () => {
  const single = renderToStaticMarkup(React.createElement(ConversationClientIcon, { clients: ['claude-code'] }))
  assert.match(single, /title="Claude Code CLI"/)
  assert.doesNotMatch(single, /data-split=/)
  assert.match(single, /<img class="ambio-inbox__brand-logo"/)

  const splitTwo = renderToStaticMarkup(React.createElement(ConversationClientIcon, {
    clients: ['claude-code', 'antigravity-cli'],
  }))
  assert.match(splitTwo, /data-split="2"/)
  assert.match(splitTwo, /title="Clients used: Claude Code CLI, Antigravity CLI"/)
  assert.equal((splitTwo.match(/class="ambio-inbox__brand-slice(?=[" ])/g) ?? []).length, 2)
  assert.equal((splitTwo.match(/<line /g) ?? []).length, 2)

  const splitThree = renderToStaticMarkup(React.createElement(ConversationClientIcon, {
    clients: ['claude-code', 'antigravity-cli', 'codex'],
  }))
  assert.match(splitThree, /data-split="3"/)
  assert.match(splitThree, /title="Clients used: Claude Code CLI, Antigravity CLI, Codex CLI"/)
  assert.match(splitThree, /data-mono="true"/)
  assert.equal((splitThree.match(/class="ambio-inbox__brand-slice(?=[" ])/g) ?? []).length, 3)
  assert.equal((splitThree.match(/<line /g) ?? []).length, 4)
})

test('conversationClients tracks distinct clients in order and falls back to selected client before turns exist', () => {
  assert.equal(normalizeClientIconId('Codex'), 'codex')
  assert.equal(normalizeClientIconId('antigravity-acp'), 'antigravity-cli')
  assert.equal(normalizeClientIconId('Ambio chat'), 'ambio-chat')

  assert.deepEqual(conversationClients({
    turns: [],
    latestRun: () => undefined,
    selectedHostId: 'claude-code',
  }), ['claude-code'])

  assert.deepEqual(conversationClients({
    turns: [],
    latestRun: () => undefined,
    selectedHostId: '@chat',
  }), ['ambio-chat'])

  const turns = [
    { id: 'm1', reply: { agent: 'Claude Code CLI', body: 'ok', createdAt: 1 } },
    { id: 'm2', reply: { agent: 'Antigravity', body: 'ok', createdAt: 2 } },
    { id: 'm3', reply: { agent: 'Claude Code CLI', body: 'ok', createdAt: 3 } },
    { id: 'm4' },
  ]
  const runs = {
    m1: { hostId: 'claude-code' },
    m4: { hostId: 'codex' },
  }
  assert.deepEqual(conversationClients({
    turns,
    latestRun: id => runs[id],
    selectedHostId: 'cursor-cli',
  }), ['claude-code', 'antigravity-cli', 'codex'])
})

test('a team conversation splits the badge between the team’s clients before its tasks run', () => {
  assert.deepEqual(conversationClients({
    turns: [{ id: 'm1' }],
    latestRun: () => ({ hostId: 'claude-code' }),
    teamClients: ['claude-code', 'antigravity-cli'],
    selectedHostId: 'claude-code',
  }), ['claude-code', 'antigravity-cli'])
  assert.deepEqual(conversationClients({
    turns: [],
    latestRun: () => undefined,
    teamClients: ['claude-code', 'codex'],
    selectedHostId: 'team:t1',
  }), ['claude-code', 'codex'])
})
