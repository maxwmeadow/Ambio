import assert from 'node:assert/strict'
import test from 'node:test'
import { activityBeforeAnswer, activityBlocks, activityWhileWorking, isLiveStep, projectPath, statusLabel, stepInWords, toolGroupSummary, toolRow } from './agentActivity.ts'

test('every agent\'s tool rows get the badge for what the tool does', () => {
  // Claude Code, Codex and an ACP agent name the same kinds of tool differently.
  assert.equal(toolRow('Bash · npm test').badge, 'Run')
  assert.equal(toolRow('Shell · npm test').badge, 'Run')
  assert.equal(toolRow('PowerShell · Get-ChildItem').badge, 'Run')
  assert.equal(toolRow('Glob · src/**/*.ts').badge, 'Search')
  assert.equal(toolRow('Grep · TODO').badge, 'Search')
  assert.equal(toolRow('Read · src/app.ts').badge, 'Read')
  assert.equal(toolRow('Edit · src/a.ts, src/b.ts').badge, 'Edit')
  assert.equal(toolRow('MultiEdit · src/a.ts').badge, 'Edit')
  assert.equal(toolRow('WebFetch · https://example.com').badge, 'Web')
  assert.equal(toolRow('Task · Explore the API').badge, 'Agent')
  assert.equal(toolRow('Reading src/app.ts').badge, 'Read')
  assert.equal(toolRow('Run the tests · src').badge, 'Run')
  assert.equal(toolRow('Changes in this turn').badge, 'Tool')
  assert.deepEqual(toolRow('Ambio · get_architecture · overview'), { badge: 'Ambio', tool: 'get_architecture', target: 'overview' })
})

test('a subagent\'s work keeps its real tool, and Codex\'s subagent name', () => {
  // Claude Code marks the row; Codex also names the subagent.
  assert.deepEqual(toolRow('Subagent · Grep · TODO'), { badge: 'Search', tool: 'Grep', target: 'TODO', subagent: '' })
  assert.deepEqual(toolRow('Subagent · Ada · explorer · Shell · ls'), { badge: 'Run', tool: 'Shell', target: 'ls', subagent: 'Ada, explorer' })
  // Codex's own subagent events: who started whom, and what a subagent is doing.
  assert.deepEqual(toolRow('Subagent · Main agent · spawn_agent → Ada (running)'), { badge: 'Agent', tool: 'spawn_agent → Ada (running)', target: '', subagent: 'Main agent' })
  assert.deepEqual(toolRow('Subagent · reviewer · Shell · ls'), { badge: 'Run', tool: 'Shell', target: 'ls', subagent: 'reviewer' })
  assert.deepEqual(toolRow('Subagent · Ambio · get_inbox'), { badge: 'Ambio', tool: 'get_inbox', target: '', subagent: '' })
})

test('the project\'s own paths read as they do in the project, whichever slashes the agent used', () => {
  assert.equal(projectPath('Read · C:\\work\\demo\\src\\app.ts', 'C:\\work\\demo'), 'Read · src/app.ts')
  assert.equal(projectPath('Read · c:/work/demo/src/app.ts', 'C:\\work\\demo\\'), 'Read · src/app.ts')
  assert.equal(projectPath('Edit · /home/max/demo/a.ts, /home/max/demo/b.ts', '/home/max/demo'), 'Edit · a.ts, b.ts')
  // A POSIX root keeps its case; a path outside the project, or a longer name, is left alone.
  assert.equal(projectPath('Read · /home/Max/demo/a.ts', '/home/max/demo'), 'Read · /home/Max/demo/a.ts')
  assert.equal(projectPath('Read · /home/max/demo2/a.ts', '/home/max/demo'), 'Read · /home/max/demo2/a.ts')
  assert.equal(projectPath('Read · /etc/hosts', '/home/max/demo'), 'Read · /etc/hosts')
  assert.equal(projectPath('Read · /etc/hosts', ''), 'Read · /etc/hosts')
  assert.equal(toolRow('Read · C:\\work\\demo\\src\\app.ts', 'C:\\work\\demo').target, 'src/app.ts')
})

test('statuses read the same for every agent', () => {
  assert.deepEqual(['inProgress', 'in_progress', 'pending', 'completed', 'failed', 'declined', 'cancelled'].map(statusLabel),
    ['running', 'running', 'waiting', 'done', 'failed', 'declined', 'cancelled'])
})

test('streaming reasoning, running tools, and pending tools are marked live', () => {
  const thought = { kind: 'thinking', text: 'Checking the project' }
  const command = { kind: 'tool', text: 'Shell · npm test', status: 'in_progress' }
  const read = { kind: 'tool', text: 'Read · app.ts', status: 'running' }
  const pending = { kind: 'tool', text: 'Edit · app.ts', status: 'pending' }
  const waiting = { kind: 'tool', text: 'Ambio · get_architecture', status: 'waiting' }
  assert.equal([thought, { ...read, status: 'completed' }, { ...command, status: 'failed' }].some(isLiveStep), false)
  assert.equal(isLiveStep({ ...thought, live: true }), true)
  assert.deepEqual([command, read, pending, waiting].filter(isLiveStep), [command, read, pending, waiting])
})

test('MCP tools read the same whichever agent named them', async () => {
  const { toolRow, toolWords } = await import('./agentActivity.ts')
  // Antigravity titles them "Run mcp_ambio_…"; Claude Code's raw name is mcp__ambio__….
  assert.deepEqual(toolRow('Run mcp_ambio_get_inbox'), { badge: 'Ambio', tool: 'get_inbox', target: '' })
  assert.deepEqual(toolRow('mcp__ambio__edit_sheet'), { badge: 'Ambio', tool: 'edit_sheet', target: '' })
  assert.deepEqual(toolRow('mcp__github__list_issues'), { badge: 'Tool', tool: 'github list_issues', target: '' })
  // Antigravity's "File <path>" is a read of that path.
  assert.deepEqual(toolRow('File ../notes/SKILL.md'), { badge: 'Read', tool: '../notes/SKILL.md', target: '' })
  assert.equal(toolWords('get_architecture'), 'Get architecture')
  assert.equal(toolWords('Bash'), 'Bash')
})

test('activity leaves thinking, updates and single calls in order between tool groups', () => {
  const item = (key, kind, text = key) => ({ key, kind, text })
  const thinking = item('thinking', 'thinking')
  const read = item('read', 'tool', 'Read · src/a.ts')
  const run = item('run', 'tool', 'Shell · npm test')
  const moreThinking = item('next thought', 'thinking')
  const single = item('edit', 'tool')
  const update = item('update', 'text')
  const result = activityBlocks([thinking, read, run, moreThinking, single, update])
  assert.deepEqual(result, [
    { kind: 'item', item: thinking }, { kind: 'group', key: 'steps:read', items: [read, run] },
    { kind: 'item', item: moreThinking }, { kind: 'item', item: single }, { kind: 'item', item: update },
  ])
  assert.deepEqual(toolGroupSummary(result[1].items), { title: '2 tool calls', detail: '1 read, 1 command' })
  // One kind is said once, and an unnamed tool among others is just another.
  const command = { kind: 'tool', text: 'Bash · npm test' }, other = { kind: 'tool', text: 'mcp__unity__capture' }
  assert.deepEqual(toolGroupSummary([command, command]), { title: '2 commands', detail: undefined })
  assert.deepEqual(toolGroupSummary([other, other]), { title: '2 tool calls', detail: undefined })
  assert.deepEqual(toolGroupSummary([other, command, command]), { title: '3 tool calls', detail: '2 commands, 1 other' })
})

test('only the final answer is removed from work, including multi-part answers and later diagnostics', () => {
  const update = { key: 'update', kind: 'text', text: 'Checking both paths.' }
  const tool = { key: 'tool', kind: 'tool', text: 'Read file' }
  const first = { key: 'closing-1', kind: 'text', text: 'Found both paths.' }
  const second = { key: 'closing-2', kind: 'text', text: 'No edits.' }
  const diagnostic = { key: 'error', kind: 'error', text: 'Provider warning' }
  assert.deepEqual(activityBeforeAnswer([update, tool, first, second, diagnostic], 'Found both paths.\n\nNo edits.'), [update, tool, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, { ...first, live: true }, diagnostic], 'Found both paths. More detail.'), [update, tool, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, first, diagnostic], 'Found both paths. More detail.'), [update, tool, first, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, first, diagnostic], first.text), [update, tool, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, first], update.text), [update, tool, first])
})

test('a later step releases buffered prose into the live timeline as an update', () => {
  const thought = { key: 'thought', kind: 'thinking', text: 'Check both files.' }
  const text = { key: 'text', kind: 'text', text: 'I found the files.' }
  const tool = { key: 'tool', kind: 'tool', text: 'Read both files' }
  const correction = { key: 'steer', kind: 'sent', text: 'Use the test folder.' }
  assert.deepEqual(activityWhileWorking([thought, text]), [thought])
  assert.deepEqual(activityWhileWorking([thought, text, correction]), [thought, correction])
  assert.deepEqual(activityWhileWorking([thought, text, tool]), [thought, text, tool])
})

test('thinking text strips bold stars while keeping code blocks and inline code intact', async () => {
  const { normalizeThinkingText } = await import('./agentChat.ts')
  assert.equal(normalizeThinkingText('**Implementing generic request handler**'), 'Implementing generic request handler')
  assert.equal(normalizeThinkingText('**Implementing generic'), 'Implementing generic')
  assert.equal(normalizeThinkingText('Checking `a ** b` and **routes.ts**'), 'Checking `a ** b` and routes.ts')
  assert.equal(normalizeThinkingText('```python\nx = 2 ** 3\n```\n**Done**'), '```python\nx = 2 ** 3\n```\nDone')
})

test('a step in a few words names its verb and the file', () => {
  assert.equal(stepInWords('Edit · pose_engine/ik.py'), 'Edit ik.py')
  assert.equal(stepInWords('Bash · python -m pytest -q'), 'Run python -m pytest -q')
  assert.equal(stepInWords('Bash · pytest tests/test_ik.py'), 'Run pytest tests/test_ik.py')
})
