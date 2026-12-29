import assert from 'node:assert/strict'
import test from 'node:test'
import { useAgentSessionStore } from '../store/agentSessionStore.ts'
import { buildSessions, nodeMark, sessionPlace, sessionSentence, sessionState, sessionsNotice, sessionTree } from './sessionListModel.ts'

const checkouts = [
  { rootId: 'main-root', path: '/repo', branch: 'main', isPrimary: true, isFocused: true },
  { rootId: 'wt-root', path: '/home/.ambio/worktrees/ws/fix-login-3fa2c1', branch: 'ambio/fix-login-3fa2c1', isPrimary: false, isFocused: false },
]
const input = (id, fields = {}) => ({ id, title: id, agent: 'codex', startedAt: 0, lastAt: 0, working: false, failed: false, unread: false, needs: 0, ...fields })
const build = (inputs, choices = {}) => buildSessions(inputs, checkouts, '/repo', id => choices[id])
const shape = nodes => nodes.map(node => node.children.length ? [node.session.id, shape(node.children)] : node.session.id)

test('every conversation is listed, the latest to say something first, with where it works', () => {
  const sessions = build([
    input('chat', { agent: 'ambio-chat', lastAt: 20, unread: true }),
    input('claude', { agent: 'claude-code', lastAt: 30, working: true, needs: 2, rootPath: 'C:/x' }),
    input('old', { lastAt: 1 }),
    input('codex', { lastAt: 25, working: true, rootPath: checkouts[1].path + '/' }),
  ])
  assert.deepEqual(sessions.map(session => session.id), ['claude', 'codex', 'chat', 'old'])
  const [claude, codex, chat] = sessions
  assert.equal(claude.state, 'needs-you')
  assert.equal(sessionSentence(claude), 'Needs you: 2 requests waiting')
  assert.equal(sessionPlace(claude), 'In this project', 'a folder no checkout has says nothing about a branch')
  assert.equal(codex.onFloor, false)
  assert.equal(sessionPlace(codex), 'On fix-login, in its own worktree')
  assert.equal(chat.rootId, 'main-root', 'a conversation in the project folder is on the primary checkout')
  assert.equal(sessionPlace(chat), 'On main')
  assert.equal(sessionState({ needs: 0, working: false, failed: true, unread: true }), 'failed')
})

test('pinned conversations stay first, in the order they were pinned', () => {
  const pin = railAt => ({ rail: 'pinned', railAt })
  const sessions = build([input('a', { lastAt: 9 }), input('b', { lastAt: 1 }), input('c', { lastAt: 2 })], { c: pin(5), b: pin(9) })
  assert.deepEqual(sessions.map(session => [session.id, session.pinned]), [['c', true], ['b', true], ['a', false]])
})

test('sessions nest under the one that started them, to any depth, the latest activity first at every level', () => {
  const sessions = build([
    input('root', { lastAt: 5 }), input('late', { parentId: 'root', startedAt: 3, lastAt: 9 }), input('early', { parentId: 'root', startedAt: 1 }),
    input('deep', { parentId: 'early', startedAt: 2 }), input('other', { lastAt: 7 }),
  ])
  assert.deepEqual(shape(sessionTree(sessions)), ['other', ['root', ['late', ['early', ['deep']]]]])
})

test('a session whose parent was deleted, or that loops, still has a row', () => {
  assert.deepEqual(shape(sessionTree(build([input('orphan', { parentId: 'gone' })]))), ['orphan'])
  const looped = sessionTree(build([input('a', { parentId: 'b' }), input('b', { parentId: 'a' }), input('c', { parentId: 'a' })]))
  const ids = nodes => nodes.flatMap(node => [node.session.id, ...ids(node.children)])
  assert.deepEqual(ids(looped).sort(), ['a', 'b', 'c'])
})

test('a folded row shows what the sessions it hides need', () => {
  const [root] = sessionTree(build([input('root', { working: true }), input('child', { parentId: 'root', unread: true }), input('deep', { parentId: 'child', needs: 2, questions: 0 })]))
  assert.deepEqual(nodeMark(root, false), { state: 'working', needs: 0, questions: 0 })
  assert.deepEqual(nodeMark(root, true), { state: 'needs-you', needs: 2, questions: 0 })
})

test('the closed list counts what waits for the person, and a row says it in words', () => {
  assert.deepEqual(sessionsNotice([input('a', { needs: 3, questions: 0 }), input('b', { unread: true }), input('c', { working: true })]), { asking: 1, questions: 0, unread: 1 })
  const [asking] = build([input('a', { needs: 1, asking: 'Run npm run migrate' })])
  assert.equal(sessionSentence(asking), 'Waiting for you: Run npm run migrate')
  const [working] = build([input('a', { working: true, team: [{ id: 't1', title: 'Ore', role: 'Executor', state: 'working' }, { id: 't2', title: 'Fog', role: 'Executor', state: 'done' }] })])
  assert.equal(sessionSentence(working, 'reading routes.ts'), 'Reading routes.ts. 1 of 2 team tasks working')
})

test('opening a delegation unfolds its lead and everything above it, once', () => {
  const store = useAgentSessionStore
  const sessions = [input('top'), input('lead', { parentId: 'top', team: [{ id: 't1', rowId: 'task', title: 'Ore', role: 'Executor', state: 'working' }] })]
  const publish = (current, list = sessions) => store.getState().publish('ws', list, current, true, false)
  publish('lead')
  store.getState().toggleFolded('top')
  store.getState().toggleFolded('lead')
  assert.deepEqual([...store.getState().openTeams], [])
  publish('task')
  assert.deepEqual([[...store.getState().folded], [...store.getState().openTeams]], [[], ['lead']])
  // The person folds it again; what its agent does next does not undo that.
  store.getState().toggleTeam('lead')
  const done = [sessions[0], { ...sessions[1], team: [{ ...sessions[1].team[0], state: 'done' }] }]
  publish('task', done)
  assert.deepEqual([...store.getState().openTeams], [])
  assert.equal(store.getState().sessions, done, 'a delegation that ends is news for the list')
})
