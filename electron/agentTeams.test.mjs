import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { TeamEngine, TeamEndpoint } from './agentTeams.ts'
import { teamWakeTasks } from '../src/shared/agentTeams.ts'
import { readLeadMessage } from '../src/shared/teamTasks.ts'

const CLIENTS = new Set(['claude-code', 'codex', 'antigravity-cli', 'ambio-chat'])
const member = (client, model) => ({ client, ...(model ? { model } : {}) })
const usage = { class: 'usage_limit', message: 'out', retryable: true }

function teamInput(overrides = {}) {
  return {
    id: '', name: 'Opus lead', createdAt: 0, updatedAt: 0, maxChildren: 3, isolation: 'shared',
    lead: [member('claude-code', 'opus'), member('codex', 'gpt-6-luna')],
    roles: [{ id: 'executor', name: 'Executor', purpose: 'Does the work.', candidates: [member('antigravity-cli', 'gemini-4-hydrogen'), member('codex', 'gpt-6-luna')] }],
    ...overrides,
  }
}

function fixture(t, hostOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-teams-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const turns = []
  const steered = []
  const stopped = []
  const working = new Set()
  let threads = 0
  const host = {
    startTurn: async input => { const threadId = input.threadId ?? `thread-${++threads}`; turns.push({ ...input, threadId }); working.add(threadId); return { threadId } },
    steer: async (_ws, threadId, text) => { if (!hostOverrides.steers) return false; steered.push({ threadId, text }); return true },
    working: (_ws, threadId) => working.has(threadId),
    stop: async (_ws, threadId) => { stopped.push(threadId); working.delete(threadId) },
    available: () => true,
    name: item => `${item.client}${item.model ? ` ${item.model}` : ''}`,
    ...hostOverrides,
  }
  const engine = new TeamEngine(dir, host, () => CLIENTS)
  t.after(() => engine.dispose())
  const end = (threadId, ended) => { working.delete(threadId); return engine.turnEnded('ws', threadId, ended) }
  return { engine, turns, steered, stopped, working, end, dir }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 1700))

test('a team is checked before it is saved, and kept across restarts', async t => {
  const f = fixture(t)
  assert.throws(() => f.engine.save(teamInput({ name: ' ' })), /name/)
  assert.throws(() => f.engine.save(teamInput({ lead: [member('nope')] })), /lead needs an agent/)
  assert.throws(() => f.engine.save(teamInput({ roles: [] })), /role/)
  assert.throws(() => f.engine.save(teamInput({ lead: [{ client: 'ambio-chat' }] })), /connection/)
  const saved = f.engine.save(teamInput())
  assert.match(saved.id, /^team-/)
  const again = new TeamEngine(f.dir, {}, () => CLIENTS)
  assert.equal(again.list()[0].name, 'Opus lead')
})

test('the lead hands a task to its role; the task starts with the role message and the brief', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead-thread', team.id, { access: 'confirm' })
  assert.match(f.engine.leadBrief(session), /executor \(Executor\): Does the work/)
  assert.deepEqual(f.engine.roles(session.id).roles.map(role => role.id), ['executor'])
  const started = await f.engine.delegate(session.id, { role: 'executor', task: 'Add retries to the HTTP client.\nRun the tests.' })
  assert.equal(started.state, 'working')
  assert.match(started.next, /Do not poll/)
  assert.equal(f.turns.length, 1)
  assert.equal(f.turns[0].member.client, 'antigravity-cli')
  assert.equal(f.turns[0].access, 'confirm')
  assert.match(f.turns[0].text, /one task for the lead/)
  assert.match(f.turns[0].text, /Role message:\nDoes the work\./)
  assert.match(f.turns[0].text, /Add retries to the HTTP client/)
  await assert.rejects(f.engine.delegate(session.id, { role: 'designer', task: 'x' }), /Unknown role/)
})

test('a saved custom role gives its message to the lead and every attempt from the same session snapshot', async t => {
  const f = fixture(t)
  const purpose = 'Check rolling deployments.\nReport rollback risks without editing.'
  const role = { ...teamInput().roles[0], id: 'migration-reviewer', name: 'Migration Reviewer', purpose }
  const team = f.engine.save(teamInput({ roles: [role] }))
  const reopened = new TeamEngine(f.dir, {}, () => CLIENTS)
  assert.deepEqual(reopened.list()[0].roles, [role])

  const session = f.engine.bindLead('ws', 'lead', team.id)
  assert.match(f.engine.leadBrief(session), /migration-reviewer \(Migration Reviewer\): Check rolling deployments\.\n  Report rollback risks/)
  assert.deepEqual(f.engine.roles(session.id).roles, [{ id: role.id, name: role.name, purpose }])
  await f.engine.delegate(session.id, { role: 'Migration Reviewer', task: 'Review the users migration.' })
  assert.ok(f.turns[0].text.includes(`Role message:\n${purpose}\n`))
  assert.deepEqual(readLeadMessage(f.turns[0].text), { text: 'Review the users migration.' })

  f.engine.save({ ...team, roles: [{ ...role, purpose: 'Use for a new conversation.' }] })
  await f.end(f.turns[0].threadId, { state: 'failed', failure: usage })
  assert.equal(f.turns[1].member.client, 'codex')
  assert.ok(f.turns[1].text.includes(`Role message:\n${purpose}\n`))
  assert.deepEqual(readLeadMessage(f.turns[1].text), { text: 'Review the users migration.', tookOver: 'antigravity-cli gemini-4-hydrogen ran out of usage' })
})

test('a lead cannot name a model, and runs at most the team\'s tasks at once', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput({ maxChildren: 1 }))
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'One', model: 'max-pro' })
  assert.equal(f.turns[0].member.model, 'gemini-4-hydrogen')
  await assert.rejects(f.engine.delegate(session.id, { role: 'executor', task: 'Two' }), /already running/)
})

test('an executor that runs out of usage is continued by the next one, in the same conversation', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix the parser.' })
  const child = f.turns[0].threadId
  await f.end(child, { state: 'failed', failure: { ...usage, resetAt: '2099-01-01T00:00:00.000Z' } })
  assert.equal(f.turns.length, 2)
  assert.equal(f.turns[1].member.client, 'codex')
  assert.equal(f.turns[1].threadId, child)
  assert.match(f.turns[1].text, /antigravity-cli gemini-4-hydrogen worked on it first; it ran out of usage/)
  assert.match(f.turns[1].text, /Fix the parser/)
  const task = f.engine.snapshot('ws')[0].tasks[0]
  assert.deepEqual(task.attempts.map(attempt => attempt.state), ['out-of-usage', 'working'])
})

test('when every executor is out, the task waits for the earliest reset and the lead is told', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  await f.end('thread-1', { state: 'failed', failure: { ...usage, resetAt: '2099-01-01T05:00:00.000Z' } })
  await f.end('thread-1', { state: 'failed', failure: { ...usage, resetAt: '2099-01-01T02:00:00.000Z' } })
  const task = f.engine.snapshot('ws')[0].tasks[0]
  assert.equal(task.state, 'waiting-reset')
  assert.equal(task.waitingUntil, '2099-01-01T02:00:00.000Z')
  await settle()
  const wake = f.turns.at(-1)
  assert.equal(wake.threadId, 'lead')
  assert.match(wake.text, /every Executor agent is out of usage/)
})

test('an executor that cannot start is not reported as out of usage when only its backup is', async t => {
  let calls = 0
  const f = fixture(t, {
    startTurn: async () => { calls++; throw new Error('Could not start the task: refused') },
    usage: async client => client === 'codex' ? { windows: [{ usedPercent: 100, resetsAt: '2099-01-01T02:00:00.000Z' }] } : { windows: [{ usedPercent: 6 }] },
  })
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  const task = f.engine.snapshot('ws')[0].tasks[0]
  assert.equal(calls, 1, 'the backup out of usage is not started')
  assert.equal(task.state, 'failed')
  assert.match(task.result.summary, /antigravity-cli gemini-4-hydrogen could not start: Could not start the task: refused/)
  assert.match(task.result.summary, /Its backup, codex gpt-6-luna, is out of usage/)
})

test('a finished task wakes an idle lead with its result, once', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.', title: 'Parser fix' })
  await f.end('thread-1', { state: 'completed', answer: 'Fixed the parser. Tests pass.', filesChanged: ['src/parser.ts'] })
  await settle()
  const wake = f.turns.at(-1)
  assert.equal(wake.threadId, 'lead')
  assert.equal(wake.member.client, 'claude-code')
  assert.match(wake.text, /Results from your team/)
  assert.deepEqual(teamWakeTasks(wake.text), [f.engine.session(session.id).tasks[0].id])
  assert.match(wake.text, /Parser fix \(Executor/)
  assert.match(wake.text, /Files changed: src\/parser.ts/)
  assert.match(wake.text, /Fixed the parser. Tests pass./)
  const count = f.turns.length
  await f.engine.wake(session.id)
  assert.equal(f.turns.length, count)
})

test('a busy lead takes the result into its running turn when its client can', async t => {
  const f = fixture(t, { steers: true })
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  f.working.add('lead')
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  await f.end('thread-1', { state: 'completed', answer: 'Done.' })
  await settle()
  assert.equal(f.steered.length, 1)
  assert.equal(f.steered[0].threadId, 'lead')
})

test('a busy lead whose client cannot take messages gets the result when its turn ends', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  f.working.add('lead')
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  await f.end('thread-1', { state: 'completed', answer: 'Done.' })
  await settle()
  assert.equal(f.turns.filter(turn => turn.threadId === 'lead').length, 0)
  await f.end('lead', { state: 'completed', answer: 'Waiting for the executor.' })
  await settle()
  assert.equal(f.turns.filter(turn => turn.threadId === 'lead').length, 1)
})

test('a lead that runs out hands the conversation to its backup lead', async t => {
  const f = fixture(t)
  const leadInstructions = 'Review the migration plan before assigning changes.'
  const team = f.engine.save(teamInput({ leadInstructions }))
  const session = f.engine.bindLead('ws', 'lead', team.id)
  assert.ok(f.engine.leadBrief(session).includes(`Lead message:\n${leadInstructions}`))
  const handled = await f.end('lead', { state: 'failed', failure: usage })
  assert.equal(handled, true)
  const takeover = f.turns.at(-1)
  assert.equal(takeover.member.client, 'codex')
  assert.equal(takeover.threadId, 'lead')
  assert.match(takeover.text, /claude-code opus led this conversation until it ran out of usage/)
  assert.ok(takeover.text.includes(`Lead message:\n${leadInstructions}`))
  assert.equal(f.engine.snapshot('ws')[0].lead.member.client, 'codex')
})

test('stopping the lead stops its running tasks', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput({ maxChildren: 2 }))
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'One' })
  await f.engine.delegate(session.id, { role: 'executor', task: 'Two' })
  await f.engine.stopAll('ws', 'lead')
  assert.deepEqual(f.stopped.sort(), ['thread-1', 'thread-2'])
  assert.deepEqual(f.engine.snapshot('ws')[0].tasks.map(task => task.state), ['stopped', 'stopped'])
})

test('the endpoint answers only a team lead\'s token, and Ambio chat names its session', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  const endpoint = new TeamEndpoint(f.engine)
  t.after(() => endpoint.stop())
  const url = await endpoint.start()
  const call = (token, body) => fetch(`${url}/team`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await call('nope', { op: 'roles' })).status, 401)
  const roles = await call(endpoint.tokenFor(session), { op: 'roles' })
  assert.equal(roles.status, 200)
  assert.equal((await roles.json()).roles[0].id, 'executor')
  const chat = endpoint.projectToken('ws')
  assert.equal((await call(chat, { op: 'roles' })).status, 403)
  assert.equal((await call(chat, { op: 'roles', session: session.id })).status, 200)
  assert.equal((await call(endpoint.projectToken('other'), { op: 'roles', session: session.id })).status, 403)
  const bad = await call(endpoint.tokenFor(session), { op: 'fly' })
  assert.match((await bad.json()).error, /Unknown op/)
})

test('a lead whose Ambio server comes from its own settings finds the endpoint, and only Ambio decides which lead it is', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-team-discovery-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const discoveryFile = path.join(dir, 'team-endpoint.json')
  const asked = []
  const endpoint = new TeamEndpoint(f.engine, { discoveryFile, findLead: (host, cwd) => { asked.push({ host, cwd }); return host === 'cursor-cli' ? session : undefined } })
  const url = await endpoint.start()
  const found = JSON.parse(fs.readFileSync(discoveryFile, 'utf8'))
  assert.equal(found.url, url)
  const claim = (token, body) => fetch(`${url}/team/claim`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await claim('nope', { host: 'cursor-cli', cwd: '/repo' })).status, 401, 'only a reader of the discovery file may ask')
  assert.equal((await claim(endpoint.tokenFor(session), { host: 'cursor-cli', cwd: '/repo' })).status, 401, 'a lead token is not the discovery token')
  assert.equal((await claim(found.token, { host: 'codex', cwd: '/repo' })).status, 404, 'no lead of that client here')
  const claimed = await claim(found.token, { host: 'cursor-cli', cwd: '/repo' })
  assert.equal(claimed.status, 200)
  const { token } = await claimed.json()
  assert.equal(token, endpoint.tokenFor(session), 'the claim gives that lead\'s own token')
  assert.deepEqual(asked.at(-1), { host: 'cursor-cli', cwd: '/repo' })
  // The discovery token cannot act for a team itself.
  const acted = await fetch(`${url}/team`, { method: 'POST', headers: { Authorization: `Bearer ${found.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'roles' }) })
  assert.equal(acted.status, 401)
  endpoint.stop()
  assert.equal(fs.existsSync(discoveryFile), false, 'the file goes when Ambio stops')
})

test('each member runs at the access level the person set for its agent, else the lead’s', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const own = f.engine.bindLead('ws', 'lead', team.id, { access: 'auto', memberAccess: { 'antigravity-cli': 'full' } })
  await f.engine.delegate(own.id, { role: 'executor', task: 'Fix it.' })
  assert.equal(f.turns.at(-1).member.client, 'antigravity-cli')
  assert.equal(f.turns.at(-1).access, 'full')
  const unset = f.engine.bindLead('ws', 'lead-2', team.id, { access: 'auto' })
  await f.engine.delegate(unset.id, { role: 'executor', task: 'Fix that.' })
  assert.equal(f.turns.at(-1).access, 'auto')
})

test('the sessions endpoint knows the caller by its token; only Ambio chat names its own', async t => {
  const f = fixture(t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-sessions-discovery-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const calls = []
  const endpoint = new TeamEndpoint(f.engine, {
    discoveryFile: path.join(dir, 'team-endpoint.json'),
    findSession: host => host === 'cursor-cli' ? { workspaceId: 'ws', threadId: 'cursor-thread' } : undefined,
    sessions: async (...call) => { calls.push(call); if (call[2] === 'bad') throw new Error('No such op.'); return { ok: true } },
  })
  t.after(() => endpoint.stop())
  const url = await endpoint.start()
  const post = (route, token, body) => fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const own = endpoint.conversationToken('ws', 'mine')
  assert.equal(endpoint.conversationToken('ws', 'mine'), own)
  assert.equal((await post('/sessions', 'nope', { op: 'list' })).status, 401)
  assert.equal((await post('/sessions', own, { op: 'list', from: 'chat:other', args: { project: 'x' } })).status, 200)
  assert.deepEqual(calls.at(-1), ['ws', 'mine', 'list', { project: 'x' }], 'a token\u2019s conversation is not the caller\u2019s to choose')
  const chat = endpoint.conversationToken('ws')
  assert.equal((await post('/sessions', chat, { op: 'list' })).status, 400)
  assert.equal((await post('/sessions', chat, { op: 'list', from: 'mine' })).status, 400)
  assert.equal((await post('/sessions', chat, { op: 'list', from: 'chat:1' })).status, 200)
  assert.deepEqual(calls.at(-1), ['ws', 'chat:1', 'list', {}])
  assert.match((await (await post('/sessions', own, { op: 'bad' })).json()).error, /No such op/)
  // Neither kind of token does the other's work.
  assert.equal((await post('/team', own, { op: 'roles' })).status, 401)
  assert.equal((await post('/sessions', endpoint.projectToken('ws'), { op: 'list' })).status, 401)
  const { token } = JSON.parse(fs.readFileSync(path.join(dir, 'team-endpoint.json'), 'utf8'))
  const claimed = await (await post('/team/claim', token, { host: 'cursor-cli', cwd: '/repo' })).json()
  assert.deepEqual(Object.keys(claimed), ['sessions'])
  await post('/sessions', claimed.sessions, { op: 'list' })
  assert.equal(calls.at(-1)[1], 'cursor-thread')
  assert.equal((await post('/team/claim', token, { host: 'codex', cwd: '/repo' })).status, 404)
})

test('a lead is owed the brief until a turn carries it, across restarts', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'under-way', team.id)
  const saved = () => new TeamEngine(f.dir, {}, () => CLIENTS).sessionsOf('ws')[0].lead.briefPending
  assert.equal(saved(), true)
  f.engine.briefed(session)
  assert.equal(saved(), undefined)
  // Ambio chat is given it with every message.
  assert.equal(f.engine.bindLead('ws', 'chat:one', team.id).lead.briefPending, undefined)
})

test('a lead whose conversation was summarised is told about its team again, once', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  f.engine.briefed(session)
  f.engine.compacted('ws', 'someone-else')
  assert.equal(session.lead.briefPending, undefined)
  f.engine.compacted('ws', 'lead')
  assert.equal(new TeamEngine(f.dir, {}, () => CLIENTS).sessionsOf('ws')[0].lead.briefPending, 'compacted')
  assert.match(f.engine.leadBrief(session), /^Your conversation was summarised, so here is your team again\.\n\nYou lead an Ambio team/)
  f.engine.briefed(session)
  assert.doesNotMatch(f.engine.leadBrief(session), /summarised/)
  // A task's own agent leads nobody, and Ambio chat has the brief with every message.
  await f.engine.delegate(session.id, { role: 'executor', task: 'Build it' })
  f.engine.compacted('ws', f.turns[0].threadId)
  assert.equal(session.lead.briefPending, undefined)
  const chat = f.engine.bindLead('ws', 'chat:one', team.id)
  f.engine.compacted('ws', 'chat:one')
  assert.equal(chat.lead.briefPending, undefined)
})

test('editing a team reaches its conversations, and tasks under way keep their agents', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id, { access: 'auto', memberAccess: { 'claude-code': 'auto', 'antigravity-cli': 'edits' } })
  f.engine.briefed(session)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Build it' })
  const task = session.tasks[0]

  // The role it was given is gone, and Codex is new here: at the person's level, but no more than this conversation had.
  const edited = f.engine.save({ ...team, name: 'Two', roles: [{ id: 'builder', name: 'Builder', purpose: 'Builds.', candidates: [member('codex')] }] }, { codex: 'full', 'claude-code': 'full' })
  assert.equal(session.team.name, 'Two')
  assert.deepEqual(f.engine.roles(session.id).roles.map(role => role.id), ['builder'])
  assert.equal(session.lead.briefPending, 'changed')
  assert.match(f.engine.leadBrief(session), /has changed\. This replaces/)
  assert.deepEqual(session.lead.memberAccess, { 'claude-code': 'auto', 'antigravity-cli': 'edits', codex: 'auto' })
  assert.deepEqual(session.lead.member, member('claude-code', 'opus'))
  // Its first agent runs out: the backup it was handed out with takes over.
  await f.end(task.attempts[0].threadId, { state: 'failed', failure: usage })
  assert.equal(f.turns.at(-1).member.client, 'codex')
  assert.equal(task.state, 'working')

  // A new lead leads from the next turn; an edit elsewhere leaves a lead alone.
  f.engine.save({ ...edited, lead: [member('codex', 'new'), member('claude-code', 'opus')] })
  assert.deepEqual(session.lead.member, member('codex', 'new'))
  // An Ambio chat lead cannot go on with it, so whoever leads does.
  f.engine.save({ ...edited, lead: [{ client: 'ambio-chat', connection: 'x' }] })
  assert.deepEqual(session.lead.member, member('codex', 'new'))
  f.engine.remove(team.id)
  assert.equal(session.team.name, 'Two')
})

test('a backup that took the lead keeps it through an edit elsewhere on the team', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.end('lead', { state: 'failed', failure: usage })
  assert.equal(session.lead.member.client, 'codex')
  f.engine.save({ ...team, maxChildren: 1 })
  assert.equal(session.lead.member.client, 'codex')
  assert.equal(session.team.maxChildren, 1)
})

test('a team edited while its project was closed is followed once it opens', async t => {
  const f = fixture(t)
  const team = f.engine.save(teamInput())
  f.engine.bindLead('ws', 'lead', team.id)
  const host = { available: () => true, now: () => Date.now() + 1000 }
  new TeamEngine(f.dir, host, () => CLIENTS).save({ ...team, name: 'Later' })
  assert.equal(new TeamEngine(f.dir, host, () => CLIENTS).sessionsOf('ws')[0].team.name, 'Later')
})

test('a conversation moves to another team, or back to one agent once its tasks end', async t => {
  const f = fixture(t)
  const one = f.engine.save(teamInput()), two = f.engine.save(teamInput({ name: 'Two', lead: [member('codex', 'x')] }))
  const session = f.engine.bindLead('ws', 'lead', one.id, { access: 'full' })
  f.engine.briefed(session)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Build it' })
  assert.throws(() => f.engine.leave('ws', 'lead'), /still working/)

  assert.equal(f.engine.bindLead('ws', 'lead', two.id, { access: 'confirm', memberAccess: { codex: 'confirm' } }), session)
  assert.deepEqual([session.team.name, session.lead.member.client, session.lead.access, session.tasks.length, session.lead.briefPending], ['Two', 'codex', 'confirm', 1, 'changed'])
  const chat = f.engine.save(teamInput({ lead: [{ client: 'ambio-chat', connection: 'x' }] }))
  assert.throws(() => f.engine.bindLead('ws', 'lead', chat.id), /can continue this conversation/)
  assert.equal(session.team.name, 'Two')

  await f.engine.cancel(session.id, session.tasks[0].id)
  f.engine.leave('ws', 'lead')
  assert.equal(f.engine.ofThread('ws', 'lead'), undefined)
  await assert.rejects(f.engine.delegate(session.id, { role: 'executor', task: 'More' }), /took this conversation back/)
  // The client that led hears it once; another never believed it led.
  assert.equal(f.engine.leftNote('ws', 'lead', 'claude-code'), '')
  assert.match(f.engine.leftNote('ws', 'lead', 'codex'), /no longer lead/)
  f.engine.toldLeft('ws', 'lead', 'codex')
  assert.equal(f.engine.leftNote('ws', 'lead', 'codex'), '')

  assert.equal(f.engine.bindLead('ws', 'lead', one.id), session)
  assert.equal(f.engine.ofThread('ws', 'lead').session.team.name, 'Opus lead')
})

test('a new task owns its conversation before its agent launches', async t => {
  let launch
  const seen = []
  const f = fixture(t, {
    startTurn: async input => { input.created?.('thread-new'); await new Promise(resolve => { launch = resolve }); return { threadId: 'thread-new' } },
    changed: (_ws, sessions) => seen.push(sessions[0]?.tasks[0]),
  })
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  const handed = f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(f.engine.ofThread('ws', 'thread-new')?.task, 'no list can take it for a session of its own')
  assert.equal(seen.at(-1).state, 'starting')
  assert.equal(seen.at(-1).attempts[0].threadId, 'thread-new')
  launch()
  await handed
  assert.equal(f.engine.snapshot('ws')[0].tasks[0].state, 'working')
})

test('a task stopped while its agent launches stays stopped, and the late turn is stopped too', async t => {
  let launch
  const f = fixture(t, { startTurn: async input => { input.created?.('thread-new'); await new Promise(resolve => { launch = resolve }); return { threadId: 'thread-new' } } })
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  const handed = f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  await new Promise(resolve => setImmediate(resolve))
  await f.engine.cancel(session.id, f.engine.snapshot('ws')[0].tasks[0].id)
  f.stopped.length = 0
  launch()
  await handed
  assert.deepEqual(f.stopped, ['thread-new'])
  assert.equal(f.engine.snapshot('ws')[0].tasks[0].state, 'stopped')
})

test('a backup does not go on in a conversation whose agent never launched', async t => {
  const starts = []
  const f = fixture(t, { startTurn: async input => {
    starts.push(input.threadId)
    input.created?.(`thread-${starts.length}`)
    if (starts.length === 1) throw new Error('refused')
    return { threadId: `thread-${starts.length}` }
  } })
  const team = f.engine.save(teamInput())
  const session = f.engine.bindLead('ws', 'lead', team.id)
  await f.engine.delegate(session.id, { role: 'executor', task: 'Fix it.' })
  assert.deepEqual(starts, [undefined, undefined])
  assert.ok(f.engine.ofThread('ws', 'thread-1')?.task, 'the withdrawn conversation is still the team\u2019s')
})
