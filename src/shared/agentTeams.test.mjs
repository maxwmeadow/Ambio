import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canTakeOver,
  AMBIO_CHAT_CLIENT, TEAM_LIMITS, handoffWords, isTeamChoice, isTeamWake, newTeam, sessionLedBy, taskPlaces, teamClientIds, teamIdOf, teamLead, validateTeam, wakeTaskIds,
} from './agentTeams.ts'

const clients = new Set(['claude-code', 'codex', 'antigravity-cli', AMBIO_CHAT_CLIENT])
const task = (id, createdAt, attempts = []) => ({ id, role: 'executor', roleName: 'Executor', title: id, brief: '', isolation: 'shared', state: 'working', attempts, delivered: false, createdAt, updatedAt: createdAt })

test('a new team starts valid once named, with the lead doing the first role', () => {
  const team = newTeam('t1', 5, { client: 'claude-code', model: 'opus' })
  assert.equal(validateTeam(team, clients), 'Give the team a name.')
  team.name = 'Opus lead'
  assert.equal(validateTeam(team, clients), undefined)
  assert.deepEqual(team.roles[0].candidates, [{ client: 'claude-code', model: 'opus' }])
  team.lead[0] = { client: AMBIO_CHAT_CLIENT }
  assert.match(validateTeam(team, clients), /connection/)
  team.lead[0] = { client: 'gemini-cli' }
  assert.match(validateTeam(team, clients), /agent Ambio can run/)
})

test('editable role names are unique and team messages have a length limit', () => {
  const team = newTeam('t1', 5, { client: 'claude-code' })
  team.name = 'Migration team'
  const role = { ...team.roles[0], id: 'custom-1', name: ' executor ' }
  team.roles.push(role)
  assert.match(validateTeam(team, clients), /different name/)
  role.name = 'Migration Reviewer (SQL)'
  role.purpose = 'x'.repeat(TEAM_LIMITS.message + 1)
  assert.match(validateTeam(team, clients), /message.*Migration Reviewer/)
  role.purpose = 'Check the schema.\nReport risks.'
  team.leadInstructions = 'x'.repeat(TEAM_LIMITS.message + 1)
  assert.match(validateTeam(team, clients), /lead message/)
  team.leadInstructions = 'Check every report.'
  assert.equal(validateTeam(team, clients), undefined)
})

test('a team choice names its team, and a conversation starts on its first lead that can run', () => {
  assert.equal(isTeamChoice('team:abc'), true)
  assert.equal(isTeamChoice('claude-code'), false)
  assert.equal(teamIdOf('team:abc'), 'abc')
  const team = newTeam('t', 0, { client: 'claude-code' })
  team.lead.push({ client: 'codex' })
  assert.deepEqual(teamLead(team, member => member.client !== 'claude-code'), { client: 'codex' })
  assert.equal(teamLead(team, () => false), undefined)
})

test('a finished task sits above the lead’s reply to the results that report it, else after the turn it finished during', () => {
  const done = (id, endedAt) => ({ ...task(id, 50, [{ endedAt }]), state: 'done', updatedAt: endedAt })
  const tasks = [done('b', 250), done('a', 120), done('c', 400), task('working', 100)]
  const turns = [
    { createdAt: 100, text: 'Build it.' },
    { createdAt: 260, text: 'Results from your team.\n\n### b (Executor, task b)\nDone.\n\n### a (Executor, task a)\nDone.' },
    { createdAt: 300, text: 'And the docs.' },
  ]
  const ids = place => ({ before: place.before.map(item => item.id), after: place.after.map(item => item.id) })
  assert.deepEqual(taskPlaces(tasks, turns).map(ids), [
    { before: [], after: [] },
    { before: ['a', 'b'], after: [] },
    // Not reported yet, and the pending one is left for the pinned rows.
    { before: [], after: ['c'] },
  ])
  const sessions = [{ lead: { threadId: 'lead' }, tasks }]
  assert.equal(sessionLedBy(sessions, 'lead'), sessions[0])
  assert.equal(sessionLedBy(sessions, 'other'), undefined)
  assert.equal(sessionLedBy(sessions, null), undefined)
})

test('a wake message is known by how it starts, and names its tasks', () => {
  const text = 'Results from your team.\n\n### Add login (Executor, task t1)\nDone by Codex.\n\n### Review it (Migration Reviewer (SQL), task t2)\nDone.'
  assert.equal(isTeamWake(text), true)
  assert.equal(isTeamWake('An update from your team.\n\nThe executor is out of usage.'), true)
  assert.equal(isTeamWake('Results from the tests are in'), false)
  assert.deepEqual(wakeTaskIds(text), ['t1', 't2'])
})

test('a task that changed hands says who ran out and who continued', () => {
  const name = member => member.client
  const one = task('a', 0, [{ candidate: 0, member: { client: 'codex' }, threadId: 'x', state: 'working', startedAt: 0 }])
  assert.equal(handoffWords(one, name), undefined)
  const two = task('b', 0, [
    { candidate: 0, member: { client: 'antigravity-cli' }, threadId: 'x', state: 'out-of-usage', startedAt: 0 },
    { candidate: 1, member: { client: 'codex' }, threadId: 'x', state: 'working', startedAt: 1 },
  ])
  assert.equal(handoffWords(two, name), 'antigravity-cli ran out of usage; codex continued.')
})

test('a team’s logo is split between its lead and each role’s first usable agent, without repeats', () => {
  const team = newTeam('t1', 5, { client: 'claude-code', model: 'opus' })
  assert.deepEqual(teamClientIds(team), ['claude-code'])
  team.roles[0].candidates = [{ client: 'gemini-cli' }, { client: 'antigravity-cli' }]
  team.roles.push({ id: 'reviewer', name: 'Reviewer', purpose: '', candidates: [{ client: 'claude-code' }] })
  assert.deepEqual(teamClientIds(team, member => clients.has(member.client)), ['claude-code', 'antigravity-cli'])
})

test('a team takes over an open conversation when its lead can continue it', () => {
  // Agents Ambio runs hand a conversation to each other.
  assert.equal(canTakeOver({ client: 'claude-code' }, { client: 'claude-code' }), true)
  assert.equal(canTakeOver({ client: 'claude-code' }, { client: 'codex' }), true)
  // Ambio chat keeps its conversations, on the connection each started on.
  assert.equal(canTakeOver({ client: 'claude-code' }, { client: 'ambio-chat', connection: 'a' }), false)
  assert.equal(canTakeOver({ client: 'ambio-chat', connection: 'a' }, { client: 'claude-code' }), false)
  assert.equal(canTakeOver({ client: 'ambio-chat', connection: 'a' }, { client: 'ambio-chat', connection: 'a' }), true)
  assert.equal(canTakeOver({ client: 'ambio-chat', connection: 'a' }, { client: 'ambio-chat', connection: 'b' }), false)
  assert.equal(canTakeOver({ client: 'ambio-chat', connection: 'a' }, { client: 'ambio-chat' }), false)
})

test('a team is named from its lead and first role', async () => {
  const { suggestedTeamName, TEAM_LIMITS } = await import('./agentTeams.ts')
  const who = member => member.model ?? member.client
  assert.equal(suggestedTeamName({ client: 'claude-code', model: 'Opus' }, { id: 'executor', name: 'Executor', member: { client: 'codex' } }, who), 'Opus plans, codex builds')
  assert.equal(suggestedTeamName({ client: 'codex' }, { id: 'role-2', name: 'Docs', member: { client: 'grok' } }, who), 'codex plans, grok helps')
  assert.equal(suggestedTeamName({ client: 'codex' }, undefined, who), 'codex plans')
  assert.equal(suggestedTeamName({ client: 'x'.repeat(500) }, undefined, who).length, TEAM_LIMITS.name)
})

test('a name Ambio gave a team is told from one the person typed', async () => {
  const { namedByAmbio } = await import('./agentTeams.ts')
  const labels = ['Claude Code CLI', 'Codex CLI', 'Opus 5.6', 'Gemini Helium', 'GPT-6.3-Astra']
  const named = (name, autoName) => namedByAmbio({ name, autoName }, labels)
  // Saved before Ambio kept it, by a version whose models had other names.
  for (const name of ['Opus plans, Gemini 4 Hydrogen builds', 'GPT-5 plans', 'Claude Code CLI plans, Codex CLI helps']) assert.equal(named(name), true, name)
  for (const name of ['Mine', '', 'Max plans, Bob builds', 'Opus plans everything', 'My Opus plans, Gemini builds', 'Opus plans, Gemini builds fast']) assert.equal(named(name), false, name)
  // Once kept, that is what counts.
  assert.equal(named('Opus plans, Gemini builds', false), false)
  assert.equal(named('Anything', true), true)
})
