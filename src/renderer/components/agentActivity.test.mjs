import assert from 'node:assert/strict'
import test from 'node:test'
import { activityBeforeAnswer, activityBlocks, liveStepsSummary, projectPath, statusLabel, stepsSummary, toolGroupSummary, toolRow } from './agentActivity.ts'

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

test('only streaming reasoning and running tools get a live step summary', () => {
  const thought = { kind: 'thinking', text: 'Checking the project' }
  const command = { kind: 'tool', text: 'Shell · npm test', status: 'in_progress' }
  const read = { kind: 'tool', text: 'Read · app.ts', status: 'running' }
  assert.equal(liveStepsSummary([thought, { ...command, status: 'pending' }, { ...read, status: 'completed' }]), undefined)
  assert.equal(liveStepsSummary([{ ...thought, live: true }]), 'Thinking…')
  assert.equal(liveStepsSummary([command, read]), 'Reading files…')
  assert.equal(liveStepsSummary([command, { ...read, status: 'completed' }]), 'Running a command…')
})

test('a run of steps is summed up in words, without separators', () => {
  const thinking = { kind: 'thinking', text: 'Looking around' }
  const tool = (text, status) => ({ kind: 'tool', text, ...(status ? { status } : {}) })
  assert.equal(stepsSummary([thinking]), 'Thought')
  assert.equal(stepsSummary([tool('Bash · npm test')]), 'Ran a command')
  assert.equal(stepsSummary([thinking, tool('Bash · npm test'), tool('Shell · ls'), tool('Read · src/a.ts'), tool('Read · src/b.ts')]), 'Thought, ran 2 commands and read 2 files')
  // Repeated verbs are said once.
  assert.equal(stepsSummary([tool('Auto review · approved'), tool('Subagent · Main agent · spawnAgent → Reviewer')]), 'Used a tool and a subagent')
  assert.equal(stepsSummary([tool('Ambio · get_inbox · 5ac8'), tool('Ambio · get_architecture · overview')]), 'Used Ambio 2 times')
  assert.equal(stepsSummary([tool('Bash · npm test', 'failed')]), 'Ran a command, one failed')
  assert.doesNotMatch(stepsSummary([thinking, tool('Edit · a.ts'), tool('Grep · TODO')]), /·/)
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

test('finished activity leaves thinking, updates and single calls visible between tool groups', () => {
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
  assert.equal(activityBlocks([thinking, read, run], true).length, 1)
})

test('only the final answer is removed from work, including multi-part answers and later diagnostics', () => {
  const update = { key: 'update', kind: 'text', text: 'Checking both paths.' }
  const tool = { key: 'tool', kind: 'tool', text: 'Read file' }
  const first = { key: 'closing-1', kind: 'text', text: 'Found both paths.' }
  const second = { key: 'closing-2', kind: 'text', text: 'No edits.' }
  const diagnostic = { key: 'error', kind: 'error', text: 'Provider warning' }
  assert.deepEqual(activityBeforeAnswer([update, tool, first, second, diagnostic], 'Found both paths.\n\nNo edits.'), [update, tool, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, first, diagnostic], first.text), [update, tool, diagnostic])
  assert.deepEqual(activityBeforeAnswer([update, tool, first], update.text), [update, tool, first])
})
