import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./AgentTurn.tsx', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', packages: 'external', loader: { '.svg': 'dataurl', '.css': 'empty' },
  plugins: [{ name: 'turn-stubs', setup(builder) {
    builder.onResolve({ filter: /(?:AgentSignIn|UsageLimitNotice|AgentMessageContent|InboxIcon)$/ }, args => ({ path: args.path, namespace: 'turn-test' }))
    builder.onLoad({ filter: /.*/, namespace: 'turn-test' }, args => ({
      contents: args.path.endsWith('AgentSignIn') ? 'export const AgentSignIn=()=>null;'
        : args.path.endsWith('UsageLimitNotice') ? 'export const UsageLimitNotice=()=>null; export const useResumeEntries=()=>[];'
          : args.path.endsWith('AgentMessageContent') ? 'export const AgentMessageContent=({text})=>text;'
            : 'export const InboxIcon=()=>null;',
      loader: 'js',
    }))
  } }],
})

const module = { exports: {} }
const require = createRequire(import.meta.url)
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  name => name === 'react' ? { ...React, useLayoutEffect: React.useEffect } : require(name),
  module,
  module.exports,
)
const { AgentTurnCard, AgentRunTurn } = module.exports

test('working turns mark Working…, Starting…, active groups, and pending or running tools as live', () => {
  const startingHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Claude Code CLI', working: true, items: [],
  }))
  assert.match(startingHtml, /class="ambio-turn__working-summary" data-live="true">Working…<\/span>/)
  assert.match(startingHtml, /class="ambio-turn__starting" data-live="true">Starting…<\/p>/)

  const pendingGroupHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Claude Code CLI',
    working: true,
    items: [
      { key: '1', kind: 'tool', text: 'Grep · shimmers', status: 'completed' },
      { key: '2', kind: 'tool', text: 'Bash · npm test', status: 'pending' },
    ],
  }))
  assert.match(pendingGroupHtml, /class="ambio-turn__steps" data-live="true"/)
  assert.match(pendingGroupHtml, /class="ambio-turn__steps-toggle"[^>]*data-running="true"/)
  assert.match(pendingGroupHtml, /class="ambio-turn__steps-title">2 tool calls<\/span>/)
  assert.match(pendingGroupHtml, /class="ambio-turn__group-counts" data-live="true" title="Run npm test">Run npm test<\/span>/)
  // Only the group counts carries data-live inside the toggle, keeping strict locators unambiguous.
  const toggleChunk = pendingGroupHtml.slice(pendingGroupHtml.indexOf('class="ambio-turn__steps-toggle"'), pendingGroupHtml.indexOf('</button>'))
  assert.equal((toggleChunk.match(/data-live="true"/g) ?? []).length, 1)
  // Both pending and running tools inside the group carry data-live on the row and tool name.
  assert.match(pendingGroupHtml, /class="ambio-turn__tool" data-live="true"/)
  assert.match(pendingGroupHtml, /class="ambio-turn__tool-name" data-live="true" title="npm test">npm test<\/span>/)
  assert.match(pendingGroupHtml, /class="ambio-turn__state">waiting<\/span>/)
  // The completed tool in the same group does not carry data-live.
  assert.equal((pendingGroupHtml.match(/class="ambio-turn__tool" data-live="true"/g) ?? []).length, 1)

  const runningStandaloneHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Codex',
    working: true,
    items: [
      { key: '1', kind: 'tool', text: 'Shell · git status', status: 'inProgress' },
    ],
  }))
  assert.match(runningStandaloneHtml, /class="ambio-turn__tool" data-live="true"/)
  assert.match(runningStandaloneHtml, /class="ambio-turn__tool-name" data-live="true" title="git status">git status<\/span>/)
  assert.match(runningStandaloneHtml, /class="ambio-turn__state">running<\/span>/)

  const finishedGroupHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Claude Code CLI',
    working: false,
    items: [
      { key: '1', kind: 'tool', text: 'Grep · shimmers', status: 'completed' },
      { key: '2', kind: 'tool', text: 'Bash · npm test', status: 'pending' },
    ],
    answer: { text: 'Done.' },
  }))
  assert.doesNotMatch(finishedGroupHtml, /data-live="true"/)
  assert.doesNotMatch(finishedGroupHtml, /data-running="true"/)
  assert.match(finishedGroupHtml, /class="ambio-turn__state">interrupted<\/span>/)
})

test('renders client logos when known and falls back to generic agent icon otherwise', () => {
  const withLogoHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Claude Code CLI',
    clientId: 'claude-code',
    working: false,
    items: [],
    answer: { text: 'Ready.' },
  }))
  assert.match(withLogoHtml, /<img class="ambio-turn__logo"/)

  const chatLogoHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Ambio chat',
    clientId: 'ambio-chat',
    working: false,
    items: [],
    answer: { text: 'Ready.' },
  }))
  assert.match(chatLogoHtml, /<img class="ambio-turn__logo"/)

  const composerChatLogoHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Ambio chat',
    clientId: '@chat',
    working: false,
    items: [],
    answer: { text: 'Ready.' },
  }))
  assert.match(composerChatLogoHtml, /<img class="ambio-turn__logo"/)

  const unknownLogoHtml = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Custom agent',
    clientId: 'custom-unknown',
    working: false,
    items: [],
    answer: { text: 'Ready.' },
  }))
  assert.doesNotMatch(unknownLogoHtml, /class="ambio-turn__logo"/)
})

test('renders thinking and update entries without Thinking or Update label prefixes', () => {
  const html = renderToStaticMarkup(React.createElement(AgentTurnCard, {
    agent: 'Claude Code CLI',
    working: true,
    items: [
      { key: 't1', kind: 'thinking', text: 'Checking layout first.', live: true },
      { key: 'u1', kind: 'text', text: 'Reading the frontend files.', live: false },
      { key: 't2', kind: 'tool', text: 'Read · App.tsx', status: 'inProgress' },
    ],
  }))
  assert.match(html, /class="ambio-turn__thinking"/)
  assert.match(html, /class="ambio-turn__thinking-body" data-live="true">Checking layout first\.<\/div>/)
  assert.match(html, /class="ambio-turn__update">Reading the frontend files\.<\/div>/)
  assert.doesNotMatch(html, />Thinking</)
  assert.doesNotMatch(html, />Update</)
})

test('AgentRunTurn offers Try again on failed and sign-in turns, disables while busy, and omits it on stopped or usage-limited turns', () => {
  const hosts = [{ id: 'claude-code', label: 'Claude Code CLI', route: 'run', available: true, detail: '' }]
  const baseRun = {
    key: 'r1', workspaceId: 'ws', messageId: 'm1', hostId: 'claude-code', rootPath: '/repo',
    revision: 'initial', detail: '', logPath: '/tmp/r1.log', startedAt: 1, state: 'failed',
  }

  const signInHtml = renderToStaticMarkup(React.createElement(AgentRunTurn, {
    run: baseRun,
    hosts,
    events: [{ at: 2, kind: 'error', text: 'Claude Code is not signed in.', signIn: 'claude-code' }],
    onRetry: () => {},
  }))
  assert.match(signInHtml, />Try again<\/button>/)
  assert.doesNotMatch(signInHtml, /disabled=""/)

  const disabledHtml = renderToStaticMarkup(React.createElement(AgentRunTurn, {
    run: baseRun,
    hosts,
    events: [{ at: 2, kind: 'error', text: 'Something failed.' }],
    onRetry: () => {},
    retryDisabled: true,
  }))
  assert.match(disabledHtml, /<button[^>]*disabled=""[^>]*>Try again<\/button>/)

  const stoppedHtml = renderToStaticMarkup(React.createElement(AgentRunTurn, {
    run: { ...baseRun, state: 'stopped' },
    hosts,
    events: [],
    onRetry: () => {},
  }))
  assert.doesNotMatch(stoppedHtml, />Try again</)

  const usageHtml = renderToStaticMarkup(React.createElement(AgentRunTurn, {
    run: { ...baseRun, failure: { class: 'usage_limit', message: 'Out of usage', retryable: true } },
    hosts,
    events: [],
    onRetry: () => {},
  }))
  assert.doesNotMatch(usageHtml, />Try again</)
})

test('a turn that ran out of usage folds its work away; one that failed leaves it open to read', () => {
  const items = [{ key: '1', kind: 'thinking', text: 'Weighing the rooms' }, { key: '2', kind: 'tool', text: 'Bash · npm test', status: 'completed' }]
  const card = ending => renderToStaticMarkup(React.createElement(AgentTurnCard, { agent: 'Claude Code CLI', working: false, startedAt: 0, lastAt: 180_000, items, ending }))
  const usage = card({ tone: 'usage', text: 'Claude Code CLI is out of usage.' })
  assert.match(usage, /<details class="ambio-turn__fold">.*Worked for 3 min, 1 step.*Weighing the rooms.*<\/details>.*is out of usage\./s)
  assert.doesNotMatch(card({ tone: 'failed', text: 'Claude Code CLI stopped.' }), /ambio-turn__fold"/)
})
