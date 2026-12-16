import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTeamState, teamTaskActive } from './teams.ts'
import { parseAgentRoutes } from './routes.ts'

test('a team state keeps the tasks it can read and drops the rest', () => {
  const state = parseTeamState({
    sessionId: 'team-1', name: 'Builders', lead: 'Claude Code',
    tasks: [
      { id: 'task-1', title: 'Write tests', role: 'Executor', who: 'Codex', state: 'working', conversationId: 'thread-9' },
      { id: 'task-2', title: 'Odd', role: 'Executor', who: 'Codex', state: 'sleeping' },
    ],
  })
  assert.deepEqual(state.tasks.map(task => task.id), ['task-1'])
  assert.equal(teamTaskActive(state.tasks[0].state), true)
  assert.equal(parseTeamState(null), null)
  assert.equal(parseTeamState({ name: 'No session' }), null)
})

test('a team offered among the agents keeps who leads it', () => {
  const [team] = parseAgentRoutes([{ client: 'team:t1', label: 'Builders', models: [], access: [], unset: 'commands', canSteer: false, team: { lead: 'Claude Code', roles: ['Executor', 7] } }])
  assert.deepEqual(team.team, { lead: 'Claude Code', roles: ['Executor'] })
  const [marked] = parseAgentRoutes([{ ...team, team: { ...team.team, clients: ['claude-code', 42, 'codex', 'claude-code', 'grok'] } }])
  assert.deepEqual(marked.team.clients, ['claude-code', 'codex', 'grok'])
})
