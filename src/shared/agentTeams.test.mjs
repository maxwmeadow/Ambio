import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AMBIO_CHAT_CLIENT, handoffWords, isTeamChoice, isTeamWake, newTeam, sessionLedBy, tasksOfTurn, teamIdOf, teamLead, validateTeam, wakeTitles,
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

test('a team choice names its team, and a conversation starts on its first lead that can run', () => {
  assert.equal(isTeamChoice('team:abc'), true)
  assert.equal(isTeamChoice('claude-code'), false)
  assert.equal(teamIdOf('team:abc'), 'abc')
  const team = newTeam('t', 0, { client: 'claude-code' })
  team.lead.push({ client: 'codex' })
  assert.deepEqual(teamLead(team, member => member.client !== 'claude-code'), { client: 'codex' })
  assert.equal(teamLead(team, () => false), undefined)
})

test('a finished task takes its place after the lead turn it finished during; a pending one is left for the pinned rows', () => {
  const done = (id, endedAt) => ({ ...task(id, 50, [{ endedAt }]), state: 'done', updatedAt: endedAt })
  const tasks = [done('b', 250), done('a', 120), done('c', 400), task('working', 100)]
  assert.deepEqual(tasksOfTurn(tasks, 100, 300).map(item => item.id), ['a', 'b'])
  assert.deepEqual(tasksOfTurn(tasks, 300).map(item => item.id), ['c'])
  const sessions = [{ lead: { threadId: 'lead' }, tasks }]
  assert.equal(sessionLedBy(sessions, 'lead'), sessions[0])
  assert.equal(sessionLedBy(sessions, 'other'), undefined)
  assert.equal(sessionLedBy(sessions, null), undefined)
})

test('a wake message is known by how it starts, and names its tasks', () => {
  const text = 'Results from your team.\n\n### Add login (Executor, task t1)\nDone by Codex.\n\n### Review it (Reviewer, task t2)\nDone.'
  assert.equal(isTeamWake(text), true)
  assert.equal(isTeamWake('An update from your team.\n\nThe executor is out of usage.'), true)
  assert.equal(isTeamWake('Results from the tests are in'), false)
  assert.deepEqual(wakeTitles(text), ['Add login', 'Review it'])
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
