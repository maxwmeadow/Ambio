import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentSessions, cardAllows, MAX_RUNNING } from './agentSessions.ts'
import { isSessionNews, saidRequest, sessionMessage, sessionNews, sessionNewsHeads, sessionNewsItems, sessionNewsLine, sessionRequest } from '../src/shared/agentSessions.ts'

const LEVELS = ['confirm', 'edits', 'auto', 'full']
const until = async (check, what) => {
  for (let tries = 0; tries < 400; tries++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  assert.fail(`never: ${what}`)
}

function world(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-sessions-'))
  const sessions = new Map(), working = new Set(), turns = [], cards = [], steered = [], stopped = [], told = [], callers = new Map()
  const add = (id, more = {}) => sessions.set(id, { id, workspaceId: 'p1', title: `Title ${id}`, client: 'claude-code', status: 'idle', createdAt: 1, updatedAt: 1, ...more })
  const host = {
    projects: () => [{ id: 'p1', name: 'Shop' }, { id: 'p2', name: 'Site' }],
    list: workspaceId => [...sessions.values()].filter(item => item.workspaceId === workspaceId && !item.deleted),
    summary: id => sessions.get(id), find: async id => sessions.get(id),
    search: async workspaceId => [...sessions.values()].filter(item => item.workspaceId === workspaceId).map(item => ({ workspaceId, conversationId: item.id, title: item.title, client: item.client, at: 1, part: 'reply', snippet: 'found', turnId: 't1' })),
    read: async id => ({ summary: sessions.get(id), rev: 1, attention: [], turns: sessions.get(id).turns ?? [] }),
    caller: (workspaceId, id) => working.has(id) ? { client: 'claude-code', access: 'full', planning: false, teamTask: false, ...callers.get(id) } : undefined,
    last: (workspaceId, id) => { const turn = turns.findLast(item => item.id === id); return turn ? { client: turn.client, model: turn.model, access: turn.access } : sessions.get(id)?.last },
    clients: () => [{ id: 'claude-code', label: 'Claude Code', levels: LEVELS }, { id: 'codex', label: 'Codex', levels: ['confirm', 'auto', 'full'] }, { id: 'cursor-cli', label: 'Cursor' }, { id: 'ambio-chat', label: 'Ambio chat', asks: true }],
    teams: () => options.teams ?? [],
    models: async () => [{ id: 'big', label: 'Big', thinkingLevels: [{ id: 'high', label: 'High' }] }, { id: 'small', label: 'Small' }],
    startTurn: async input => {
      const id = input.threadId ?? `new${turns.length + 1}`
      if (!input.threadId) { add(id, { title: input.title, client: input.client }); input.created?.(id) }
      if (options.failStart) throw new Error('No agent.')
      turns.push({ ...input, id }); working.add(id)
      return { threadId: id }
    },
    steer: async (workspaceId, id, text) => { if (options.noSteer) return false; steered.push({ id, text }); return true },
    working: (workspaceId, id) => working.has(id),
    stop: async (workspaceId, id) => { stopped.push(id); working.delete(id) },
    told: (workspaceId, ids, how) => told.push([ids.join(), how]),
    ask: (workspaceId, id, card, signal) => new Promise(resolve => { cards.push({ id, ...card, answer: resolve }); signal.addEventListener('abort', () => resolve('gone')) }),
  }
  const engine = new AgentSessions(dir, host, { askWaitMs: options.askWaitMs ?? 5000, wakeWaitMs: 30 })
  t.after(() => { engine.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })
  add('me'); working.add('me')
  const end = (id, ended = {}) => { working.delete(id); engine.turnEnded('p1', id, { state: 'completed', answer: `Answer of ${id}`, ...ended }) }
  return { dir, host, engine, sessions, working, turns, cards, steered, stopped, told, callers, add, end, call: (op, args = {}, from = 'me') => engine.call('p1', from, op, args) }
}

test('a message says who sent it to the agent, and shows only its words to the person', () => {
  const sent = sessionMessage({ id: 'a1', title: 'Fix "retry" <now>' }, 'Do this\n\nand that', true)
  assert.match(sent, /final answer goes back/)
  assert.deepEqual(sessionRequest(sent), { text: 'Do this\n\nand that', from: { id: 'a1', title: 'Fix retry now' } })
  assert.deepEqual(sessionRequest('Hello'), { text: 'Hello' })
  assert.doesNotMatch(sessionMessage({ id: 'a1', title: 'x' }, 'y', false), /goes back/)
  const news = sessionNews([{ id: 'b', title: 'Tests', words: 'It finished.', body: '### Not a session\nDone' }, { id: 'c', title: 'Docs', words: 'It failed.' }])
  assert.ok(isSessionNews(news))
  assert.equal(sessionNewsLine(news), 'Update from Tests: its turn ended. Update from Docs: it failed.')
  const answers = sessionNews([{ id: 'me', title: 'Message the session Docs', words: 'The person said no.' }, { id: 'me', title: 'Start a session: Tests', words: 'The person allowed it, but it failed.' }])
  for (const kept of [answers, answers.replace(/\s+/g, ' ')]) assert.equal(sessionNewsLine(kept), 'You declined: Message the session Docs. You allowed: Start a session: Tests, but it failed.')
  // Kept without what they said, and read from a record that folded its lines.
  for (const kept of [sessionNewsHeads(news), news.replace(/\s+/g, ' ')]) assert.deepEqual(sessionNewsItems(kept).map(item => [item.id, item.title]), [['b', 'Tests'], ['c', 'Docs']])
})

test('a session whose record is not written yet goes by what it was asked', async t => {
  const w = world(t)
  w.sessions.delete('me')
  w.callers.set('me', { request: 'Build the widget.\nThen stop.' })
  await w.call('start', { title: 'Tests', message: 'Write them.' })
  assert.deepEqual(sessionRequest(w.turns[0].text).from, { id: 'me', title: 'Build the widget.' })
})

test('list, search and read work in the caller’s own project without asking', async t => {
  const w = world(t)
  w.add('old', { turns: [{ id: 't1', at: 1, request: { text: 'Why?' }, items: [{ kind: 'text', text: 'Because.' }, { kind: 'tool', text: 'Edit a.ts', fileTargets: [{ path: 'a.ts', operation: 'edit' }] }], ended: { outcome: 'completed', answer: 'Because.' } }] })
  w.add('gone', { deleted: true })
  const listed = await w.call('list')
  assert.deepEqual(listed.sessions.map(item => [item.session, !!item.you]), [['me', true], ['old', false]])
  assert.ok(listed.clients.includes('codex'))
  assert.deepEqual((await w.call('read', { session: 'old' })).turns.map(turn => [turn.asked, turn.answer, turn.changed, turn.steps]), [['Why?', 'Because.', ['a.ts'], 1]])
  assert.deepEqual((await w.call('read', { session: 'old', turn: 't1' })).turn.steps, ['Edit a.ts'])
  assert.ok((await w.call('search', { query: 'because' })).found.length)
  await assert.rejects(w.call('read', { session: 'gone' }), /no session with that id/)
  assert.equal(w.cards.length, 0)
})

test('a long session is read back a page at a time', async t => {
  const w = world(t)
  w.add('long', { turns: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, at: i, request: { text: `q${i}` }, items: [], ended: { outcome: 'completed', answer: 'x'.repeat(6000) } })) })
  const last = await w.call('read', { session: 'long' })
  assert.equal(last.turns.at(-1).turn, 't11')
  const before = await w.call('read', { session: 'long', before: last.turns[0].turn })
  assert.equal(before.turns.at(-1).turn, `t${11 - last.turns.length}`)
})

test('another project is read only after the person allows it, once, at any access level', async t => {
  const w = world(t)
  w.add('far', { workspaceId: 'p2' })
  for (const [op, args] of [['list', { project: 'site' }], ['read', { session: 'far' }]]) {
    const refused = w.call(op, args)
    await until(() => w.cards.length, 'a card')
    assert.equal(w.cards[0].title, 'Read your sessions in Site')
    w.cards.pop().answer('deny')
    await assert.rejects(refused, /said no/)
  }
  const allowed = w.call('list', { project: 'Site' })
  await until(() => w.cards.length, 'a card')
  w.cards.pop().answer('allow')
  assert.deepEqual((await allowed).sessions.map(item => item.session), ['far'])
  await w.call('read', { session: 'far' })
  assert.equal(w.cards.length, 0, 'asked once')
  await assert.rejects(w.call('send', { session: 'far', message: 'hi' }), /not message them/)
  await assert.rejects(w.call('list', { project: 'nope' }), /no project/)
})

test('at Full access and Auto a session starts at once, no higher than its starter, and nests under it', async t => {
  const w = world(t)
  w.callers.set('me', { access: 'auto', model: 'big' })
  const started = await w.call('start', { message: 'Write tests\nAll of them' })
  assert.equal(w.cards.length, 0)
  assert.equal(w.turns[0].access, 'auto')
  assert.equal(w.turns[0].model, 'big', 'the same client keeps the model')
  assert.equal(w.turns[0].title, 'Write tests')
  assert.equal(sessionRequest(w.turns[0].text).from.id, 'me')
  assert.equal(w.engine.parentOf('p1', started.session), 'me')
  // It may start its own.
  const grandchild = await w.call('start', { message: 'Deeper', client: 'codex', where: 'worktree' }, started.session)
  assert.equal(w.engine.parentOf('p1', grandchild.session), started.session)
  assert.equal(w.turns[1].where, 'worktree')
  assert.equal(w.turns[1].model, undefined)
})

test('at Ask me and Allow edits the person allows a session first', async t => {
  for (const access of ['confirm', 'edits']) {
    const w = world(t)
    w.callers.set('me', { access })
    const start = w.call('start', { message: 'Write tests', client: 'codex' })
    await until(() => w.cards.length, 'a card')
    assert.equal(w.turns.length, 0)
    assert.match(w.cards[0].detail, /^With Codex\.\n[\s\S]*Write tests$/)
    w.cards[0].answer('allow')
    await start
    assert.equal(w.turns[0].access, 'confirm')
    // A follow-up to what the person allowed needs no second yes.
    await w.call('send', { session: w.turns[0].id, message: 'Also this' })
    assert.equal(w.cards.length, 1)
  }
})

test('a client that always runs with full access is asked about below it', async t => {
  const w = world(t)
  w.callers.set('me', { access: 'auto' })
  const start = w.call('start', { message: 'Go', client: 'cursor-cli' })
  await until(() => w.cards.length, 'a card')
  assert.match(w.cards[0].detail, /Cursor runs with full access/)
  w.cards[0].answer('deny')
  await assert.rejects(start, /said no/)
  await w.call('start', { message: 'Go', client: 'ambio-chat' })
  assert.equal(w.cards.length, 1, 'Ambio chat asks for itself')
})

const client = (id, levels, more) => ({ id, label: id, ...(levels ? { levels } : {}), ...more })
const crew = (more = {}) => ({ id: 'team-1', name: 'Crew', leadName: 'Claude Code, big', lead: 'claude-code', roles: ['Executor', 'Reviewer'], clients: [client('claude-code', LEVELS), client('codex', ['confirm', 'auto', 'full']), client('ambio-chat', undefined, { asks: true })], ...more })

test('a session starts with a saved team, nobody on it above its starter', async t => {
  const w = world(t, { teams: [crew(), crew({ id: 'team-2', name: 'Away', lead: undefined })] })
  w.callers.set('me', { access: 'edits', model: 'small' })
  assert.deepEqual((await w.call('list')).teams, [{ name: 'Crew', roles: ['Executor', 'Reviewer'] }], 'only one that can run')
  const start = w.call('start', { team: 'crew', message: 'Build it', where: 'worktree' })
  await until(() => w.cards.length, 'a card')
  assert.match(w.cards[0].detail, /^With your team Crew, in its own worktree\. Claude Code, big leads\. Roles: Executor, Reviewer\.\n\nBuild it$/)
  w.cards[0].answer('allow')
  const started = await start
  assert.equal(started.team, 'Crew')
  assert.deepEqual(w.turns[0].team, { id: 'team-1', access: { 'claude-code': 'edits', codex: 'confirm' } })
  assert.equal(w.turns[0].access, 'edits')
  assert.equal(w.turns[0].model, undefined, 'the team chooses its models')
  assert.equal(w.engine.parentOf('p1', started.session), 'me')
  w.callers.set('me', { access: 'auto' })
  await w.call('start', { team: 'team-1', message: 'More' })
  assert.equal(w.cards.length, 1, 'not asked at Auto')
  assert.deepEqual(w.turns[1].team.access, { 'claude-code': 'auto', codex: 'auto' })
  for (const [args, said] of [[{ team: 'nope' }, /Use one of: Crew, Away/], [{ team: 'Away' }, /None of Away’s leads/], [{ team: 'Crew', client: 'codex' }, /its own agents/], [{ team: 'Crew', model: 'big' }, /its own agents/]]) {
    await assert.rejects(w.call('start', { message: 'x', ...args }), said)
  }
})

test('a team with an agent that cannot go as low asks first, backups included, and the allowance is for that team', async t => {
  const teams = [crew({ clients: [client('claude-code', LEVELS), client('cursor-cli')] })]
  const w = world(t, { teams })
  w.callers.set('me', { access: 'auto' })
  const start = w.call('start', { team: 'Crew', message: 'Go' })
  await until(() => w.cards.length, 'a card')
  assert.match(w.cards[0].detail, /cursor-cli runs with full access/)
  assert.equal(cardAllows(w.cards[0]), 'full')
  teams[0] = crew({ clients: [...teams[0].clients, client('muse', ['full'])] })
  w.cards[0].answer('allow')
  await assert.rejects(start, /other agents now/)
  assert.equal(w.turns.length, 0)
})

test('messaging a session whose team can do more than the sender asks first', async t => {
  const w = world(t)
  w.callers.set('me', { access: 'auto' })
  w.add('led', { last: { client: 'claude-code', access: 'auto', team: [{ client: 'claude-code', access: 'auto' }, { client: 'codex', access: 'full' }] } })
  const sent = w.call('send', { session: 'led', message: 'Go on' })
  await until(() => w.cards.length, 'a card')
  assert.match(w.cards[0].detail, /its team can work at Full access/)
  assert.equal(cardAllows(w.cards[0]), 'full')
  w.cards[0].answer('allow')
  assert.equal((await sent).sent, 'as a new turn')
})

test('a session whose team goes on in another conversation still answers its starter', async t => {
  const w = world(t)
  const { session } = await w.call('start', { message: 'Go' })
  w.add('next'); w.end(session, { state: 'stopped' })
  const again = await w.call('send', { session, message: 'Again' })
  assert.equal(again.sent, 'as a new turn')
  w.engine.moved('p1', session, 'next')
  assert.equal(w.engine.parentOf('p1', 'next'), 'me')
  w.end('next')
  await until(() => w.steered.some(item => /Answer of next/.test(item.text)), 'its answer')
})

test('a card says what allowing it opens, for a phone with limits of its own', async t => {
  const w = world(t)
  w.callers.set('me', { access: 'confirm' })
  const asked = async (op, args) => {
    const count = w.cards.length, call = w.call(op, args)
    await until(() => w.cards.length > count, 'a card')
    const { runs, reads, answer } = w.cards.at(-1)
    answer('deny'); await assert.rejects(call, /said no/)
    return [cardAllows({ runs }), reads]
  }
  assert.deepEqual(await asked('start', { message: 'a', client: 'claude-code' }), ['read-only', undefined])
  assert.deepEqual(await asked('start', { message: 'b', client: 'cursor-cli' }), ['full', undefined], 'one with no levels has full access')
  assert.deepEqual(await asked('list', { project: 'Site' }), ['read-only', 'p2'])
  w.add('high', { last: { client: 'claude-code', access: 'full' } }); w.working.add('high')
  assert.deepEqual(await asked('send', { session: 'high', message: 'c' }), ['full', undefined], 'into its running turn')
  // The asking session goes on too, at its own level.
  w.callers.set('me', { access: 'edits' })
  assert.deepEqual(await asked('list', { project: 'Site' }), ['edits', 'p2'])
})

test('a late answer comes back as a message, and the card outlives the turn', async t => {
  const w = world(t, { askWaitMs: 20 })
  w.callers.set('me', { access: 'confirm' })
  const waiting = await w.call('start', { message: 'Write tests' })
  assert.match(waiting.waiting, /has not answered/)
  assert.match((await w.call('start', { message: 'Write tests' })).waiting, /Do not ask again/)
  assert.equal(w.cards.length, 1)
  w.end('me')
  w.cards[0].answer('allow')
  await until(() => w.turns.length === 2, 'the session and the news')
  assert.equal(w.turns[0].title, 'Write tests')
  assert.equal(w.turns[1].id, 'me')
  assert.match(w.turns[1].text, /The person allowed it/)
  // The person's own answer, named after the session it is about; not that session's news.
  assert.equal(sessionNewsLine(w.turns[1].text), 'You allowed: Start a session: Write tests.')
  assert.equal(sessionNewsItems(w.turns[1].text)[0].id, w.turns[0].id)
})

test('stopping a session takes its cards away', async t => {
  const w = world(t, { askWaitMs: 20 })
  w.callers.set('me', { access: 'confirm' })
  await w.call('start', { message: 'Write tests' })
  w.end('me', { state: 'stopped' })
  await new Promise(resolve => setTimeout(resolve, 50))
  w.cards[0].answer('allow')
  assert.equal(w.turns.length, 0)
})

test('a finished session wakes the one that started it, once', async t => {
  const w = world(t)
  const { session } = await w.call('start', { message: 'Write tests' })
  w.end('me')
  w.end(session, { filesChanged: ['a.ts'], rootPath: 'C:/wt', worktree: true })
  await until(() => w.turns.length === 2, 'the wake')
  assert.equal(w.turns[1].id, 'me')
  assert.match(w.turns[1].text, /Files changed: a\.ts[\s\S]*own worktree at C:\/wt[\s\S]*Answer of new1/)
  // The person going on with it is not the starter's business.
  w.working.add(session); w.end(session)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(w.turns.length, 2)
})

test('news goes into a running turn where the client takes it, else after it', async t => {
  const into = world(t)
  const a = await into.call('start', { message: 'x' })
  into.end(a.session)
  await until(() => into.steered.length === 1, 'steered')
  const after = world(t, { noSteer: true })
  const b = await after.call('start', { message: 'x' })
  after.end(b.session)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(after.turns.length, 1)
  after.end('me')
  await until(() => after.turns.length === 2, 'told after its turn')
})

test('a session waiting for its own sessions answers when they are done', async t => {
  const w = world(t)
  const child = (await w.call('start', { message: 'x' })).session
  const grandchild = (await w.call('start', { message: 'y' }, child)).session
  w.end('me'); w.end(child, { answer: 'Waiting.' })
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(w.turns.filter(turn => turn.id === 'me').length, 0)
  w.end(grandchild)
  await until(() => w.turns.filter(turn => turn.id === child).length === 2, 'the child is woken')
  w.end(child, { answer: 'All done.' })
  await until(() => w.turns.some(turn => turn.id === 'me'), 'then its starter')
  assert.match(w.turns.at(-1).text, /All done\./)
})

test('a session the person stopped is not started again by news; it hears it next time', async t => {
  const w = world(t)
  const { session } = await w.call('start', { message: 'x' })
  w.end('me', { state: 'stopped' }); w.end(session)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(w.turns.length, 1)
  w.working.add('me'); w.end('me')
  await until(() => w.turns.length === 2, 'told')
})

test('running out of usage is told once, and the answer still comes', async t => {
  const w = world(t)
  const { session } = await w.call('start', { message: 'x' })
  w.end(session, { state: 'failed', failure: { class: 'usage_limit', message: 'Out', retryable: true } })
  await until(() => w.steered.length === 1, 'told it ran out')
  w.working.add(session); w.end(session)
  await until(() => w.steered.length === 2, 'the answer')
  assert.match(w.steered[1].text, /Answer of new1/)
})

test('a message never lifts a session above its sender', async t => {
  const w = world(t)
  w.callers.set('me', { access: 'auto' })
  w.add('strong', { last: { client: 'claude-code', access: 'full' } })
  await w.call('send', { session: 'strong', message: 'hi' })
  assert.equal(w.turns[0].access, 'auto')
  // Running already with more access: the person decides.
  w.turns.length = 0
  const send = w.call('send', { session: 'strong', message: 'rm it' })
  await until(() => w.cards.length, 'a card')
  assert.match(w.cards[0].detail, /more access than this one: Full access/)
  w.cards[0].answer('deny')
  await assert.rejects(send, /said no/)
})

test('a message for a client that takes none mid-turn waits, and answering the sender starts no loop', async t => {
  const w = world(t, { noSteer: true })
  const child = (await w.call('start', { message: 'x' })).session
  const sent = await w.call('send', { session: child, message: 'more' })
  assert.match(sent.sent, /when its turn ends/)
  w.end(child, { answer: 'First.' })
  await until(() => w.turns.filter(turn => turn.id === child).length === 2, 'the held message')
  // The child tells its starter something: nothing comes back for that.
  await w.call('send', { session: 'me', message: 'note' }, child)
  w.end('me')
  await until(() => w.turns.some(turn => turn.id === 'me'), 'the note')
  assert.doesNotMatch(w.turns.find(turn => turn.id === 'me').text, /goes back/)
  const before = w.turns.filter(turn => turn.id === child).length
  w.end('me')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(w.turns.filter(turn => turn.id === child).length, before)
})

test('who may not act, and what is refused', async t => {
  const w = world(t)
  w.add('other')
  await assert.rejects(w.call('stop', { session: 'other' }), /only sessions you started/)
  w.callers.set('me', { planning: true })
  await assert.rejects(w.call('start', { message: 'x' }), /only plans/)
  await w.call('list')
  w.callers.set('me', { teamTask: true })
  await assert.rejects(w.call('send', { session: 'other', message: 'x' }), /team task/)
  w.callers.delete('me')
  await assert.rejects(w.call('start', { message: '' }), /Write the message/)
  await assert.rejects(w.call('start', { message: 'x', client: 'nope' }), /Use one of: claude-code/)
  await assert.rejects(w.call('start', { message: 'x', model: 'nope' }), /Use one of: big, small/)
  await assert.rejects(w.call('start', { message: 'x', model: 'small', thinking: 'high' }), /no thinking levels/)
  await assert.rejects(w.call('list', {}, 'other'), /no turn running/)
  for (let i = 0; i < MAX_RUNNING; i++) await w.call('start', { message: `job ${i}` })
  await assert.rejects(w.call('start', { message: 'one more' }), /the most at once/)
  const mine = w.turns[0].id
  assert.deepEqual(await w.call('stop', { session: mine }), { session: mine, state: 'stopped' })
})

test('a session that could not start leaves no trace; links are kept across a restart', async t => {
  const broken = world(t, { failStart: true })
  await assert.rejects(broken.call('start', { message: 'x' }), /No agent/)
  assert.deepEqual(broken.engine.links('p1'), [])
  const w = world(t)
  const { session } = await w.call('start', { message: 'x' })
  assert.equal(new AgentSessions(w.dir, w.host).parentOf('p1', session), 'me')
})

test('the person’s answer goes into the running turn, first and alone', async t => {
  const w = world(t)
  w.engine.tell('p1', 'me', 'q1', 'answer one')
  await until(() => w.told.length, 'received')
  assert.deepEqual([w.steered, w.told], [[{ id: 'me', text: 'answer one' }], [['q1', 'received']]])
})

test('a client that takes nothing mid-turn hears the answer when its turn ends', async t => {
  const w = world(t, { noSteer: true })
  w.engine.tell('p1', 'me', 'q1', 'answer one')
  await until(() => w.told.length, 'kept')
  assert.deepEqual(w.told, [['q1', 'later']])
  w.end('me')
  await until(() => w.turns.length, 'a turn')
  assert.equal(w.turns[0].text, 'answer one')
  assert.deepEqual(w.told.at(-1), ['q1', 'received'])
})

test('an answer wakes a session the person had stopped, and is dropped with a deleted one', async t => {
  const w = world(t)
  w.end('me', { state: 'stopped' })
  w.engine.tell('p1', 'me', 'q1', 'answer one')
  await until(() => w.turns.length === 1, 'a turn')
  w.end('me')
  w.engine.tell('p1', 'me', 'q2', 'answer two')
  w.engine.untell('p1', 'me')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(w.turns.length, 1)
})

test('what another session sent reads as its words, also as a client recorded it on one line', () => {
  const sent = sessionMessage({ id: 's1', title: 'Building "Radial"' }, 'Ready for screenshots!\nPlease refresh.', true)
  assert.deepEqual(saidRequest(sent), { text: 'Ready for screenshots!\nPlease refresh.', from: { id: 's1', title: 'Building Radial' }, forked: false })
  assert.deepEqual(saidRequest(sent.replace(/\s+/g, ' ')), { text: 'Ready for screenshots! Please refresh.', from: { id: 's1', title: 'Building Radial' }, forked: false })
})
