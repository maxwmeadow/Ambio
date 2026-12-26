import assert from 'node:assert/strict'
import test from 'node:test'
import { agentsFor, continuesConversation, leavesTeam, parseTeamState, runClient, waitsForTeam } from './teams.ts'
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
  // A newer computer also says when each was handed out and what its agent does.
  const [now] = parseTeamState({ ...state, tasks: [{ ...state.tasks[0], client: 'codex', createdAt: 5, endedAt: 'soon', now: 'Edit a.ts', waiting: 1 }] }).tasks
  assert.deepEqual(now, { ...state.tasks[0], client: 'codex', createdAt: 5, now: 'Edit a.ts', waiting: 1 })
  assert.equal(parseTeamState(null), null)
  assert.equal(parseTeamState({ name: 'No session' }), null)
})

test('a team offered among the agents keeps who leads it', () => {
  const [team] = parseAgentRoutes([{ client: 'team:t1', label: 'Builders', models: [], access: [], unset: 'commands', canSteer: false, team: { lead: 'Claude Code', roles: ['Executor', 7] } }])
  assert.deepEqual(team.team, { lead: 'Claude Code', roles: ['Executor'] })
  const [marked] = parseAgentRoutes([{ ...team, team: { ...team.team, clients: ['claude-code', 42, 'codex', 'claude-code', 'grok'] } }])
  assert.deepEqual(marked.team.clients, ['claude-code', 'codex', 'grok'])
})

test('the phone keeps a conversation with its team, and hands one agent\'s conversation to a team', () => {
  const claude = { client: 'claude-code', label: 'Claude Code', models: [], access: [], canSteer: true }
  const codex = { ...claude, client: 'codex', label: 'Codex' }
  const offered = { client: 'team:t1', label: 'Renamed since', models: [], access: [], unset: 'commands', canSteer: false, team: { lead: 'Codex', roles: ['Reviewer'], clients: ['codex'], leadSeat: { client: 'claude-code' } } }
  const alone = { client: 'claude-code', model: 'opus' }
  const led = { client: 'claude-code', team: { id: 't1', name: 'Builders', lead: 'Claude Code', roles: ['Executor'], clients: ['claude-code', 'codex'] } }

  // Led by a team, it is listed as it leads now, saved or not, and steers as its lead does.
  const agents = agentsFor([claude, codex, offered], led)
  assert.deepEqual(agents.map(agent => agent.label), ['Claude Code', 'Codex', 'Builders'])
  assert.equal(agents[2].canSteer, true)
  assert.equal(agentsFor([claude], led).at(-1).client, 'team:t1')
  assert.equal(agentsFor([claude, offered], alone)[1], offered)

  assert.equal(continuesConversation(offered, alone), true)
  assert.equal(continuesConversation(codex, alone), false)
  assert.equal(continuesConversation(agents[2], led), true)
  // A computer on an older Ambio cannot take it from the team; one that says whether the team works can.
  assert.equal(continuesConversation(claude, led), false)
  const now = { ...led, team: { ...led.team, working: false } }, chat = { ...claude, client: '@chat' }
  const another = { ...offered, client: 'team:t2' }
  assert.deepEqual([claude, codex, chat, another, agents[2]].map(agent => continuesConversation(agent, now)), [true, true, false, true, true])
  assert.equal(continuesConversation({ ...another, team: { ...another.team, leadSeat: { client: 'ambio-chat', connection: 'a' } } }, now), false)
  assert.deepEqual(['team:t1', 'team:t2', 'claude-code'].map(client => leavesTeam(client, now)), [false, true, true])
  assert.equal(leavesTeam('claude-code', { client: 'claude-code', team: null }), false)
  // Only one agent waits for the tasks to end.
  const busy = { ...led, team: { ...led.team, working: true } }
  assert.deepEqual(['team:t1', 'team:t2', 'codex'].map(client => waitsForTeam(client, busy)), [false, false, true])
  assert.equal(waitsForTeam('codex', now), false)
  assert.equal(runClient(another, { ...now, client: 'codex' }), 'claude-code')
  // A computer on an older Ambio does not say where the lead runs, and starts a new conversation.
  assert.equal(continuesConversation({ ...offered, team: { lead: 'Claude Code', roles: [] } }, alone), false)

  assert.equal(runClient(offered, alone), 'claude-code')
  assert.equal(runClient(agents[2], { ...led, client: 'codex' }), 'codex')
  assert.equal(runClient({ ...offered, team: { ...offered.team, leadSeat: { client: 'ambio-chat', connection: 'a' } } }), '@chat')
})

test('a team edited on the phone keeps who named it', async () => {
  const { teamForEditing, teamFromDraft } = await import('./teams.ts')
  const saved = { id: 't', name: 'Opus plans', autoName: true, lead: [{ client: 'claude-code' }], roles: [{ id: 'executor', name: 'Executor', purpose: '', candidates: [{ client: 'codex' }] }], maxChildren: 3, isolation: 'shared', createdAt: 1, updatedAt: 1 }
  const edit = teamForEditing(saved)
  assert.equal(edit.autoName, true)
  assert.equal(teamFromDraft({ ...edit, name: 'Mine', autoName: false }, saved).autoName, false)
  // A phone app that does not say.
  const { autoName, ...old } = edit
  assert.equal(teamFromDraft(old, saved).autoName, true)
  assert.equal(teamFromDraft({ ...old, name: 'Mine' }, saved).autoName, undefined)
})
