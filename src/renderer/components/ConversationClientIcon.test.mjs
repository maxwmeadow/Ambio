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
  normalizeClientIconId,
} = module.exports

const { clientBadge, BADGE_SIZE } = await import('../../shared/clientBadge.ts')

test('clientBadge splits two clients with a slash, three with a Y meeting in the middle, four into quarters', () => {
  assert.deepEqual(clientBadge(1).dividers, [])
  assert.deepEqual(clientBadge(2).dividers, [{ x1: 0, y1: 25, x2: 25, y2: 0 }])

  const three = clientBadge(3)
  assert.equal(three.logos.length, 3)
  assert.equal(three.dividers.length, 3)
  const middle = BADGE_SIZE / 2
  for (const line of three.dividers) {
    // Every divider starts at the centre and reaches the edge of the square.
    assert.deepEqual([line.x1, line.y1], [middle, middle])
    assert.ok([0, BADGE_SIZE].includes(line.x2) || [0, BADGE_SIZE].includes(line.y2))
  }
  // 120 degrees between neighbouring rays.
  const angles = three.dividers.map(line => Math.atan2(line.y2 - middle, line.x2 - middle) * 180 / Math.PI).sort((a, b) => a - b)
  assert.ok(Math.abs(angles[1] - angles[0] - 120) < 0.01 && Math.abs(angles[2] - angles[1] - 120) < 0.01)
  // The lead sits in the top third, the others below left and right.
  assert.ok(three.logos[0].y < middle && three.logos[1].x < middle && three.logos[2].x > middle)

  const four = clientBadge(4)
  assert.equal(four.logos.length, 4)
  assert.equal(four.dividers.length, 4)
})

test('ConversationClientIcon renders a single logo, and split marks for several clients', () => {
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
  assert.equal((splitTwo.match(/<line /g) ?? []).length, 1)

  const splitThree = renderToStaticMarkup(React.createElement(ConversationClientIcon, {
    clients: ['claude-code', 'antigravity-cli', 'codex'],
  }))
  assert.match(splitThree, /data-split="3"/)
  assert.match(splitThree, /title="Clients used: Claude Code CLI, Antigravity CLI, Codex CLI"/)
  assert.match(splitThree, /data-mono="true"/)
  assert.equal((splitThree.match(/class="ambio-inbox__brand-slice(?=[" ])/g) ?? []).length, 3)
  assert.equal((splitThree.match(/<line /g) ?? []).length, 3)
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
