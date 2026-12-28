import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { ChangeHistory, snapshotTree } from './changeHistory.ts'
import { historyWindows } from '../src/shared/changeHistory.ts'

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()

function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-history-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-q', '-b', 'main')
  // The same bytes on every platform; line-ending filters are the checkout's own business.
  git(root, 'config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(root, 'app.js'), 'one\ntwo\n')
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'First')
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-history-store-'))
  t.after(() => fs.rmSync(store, { recursive: true, force: true }))
  return { root, store }
}

test('a turn records every change it made, however it was made, and leaves the index alone', async t => {
  const { root, store } = repository(t)
  // The person has staged one change and left another unstaged before the turn.
  fs.writeFileSync(path.join(root, 'staged.js'), 'mine\n')
  git(root, 'add', 'staged.js')
  fs.writeFileSync(path.join(root, 'app.js'), 'one\ntwo\nmine\n')
  const statusBefore = git(root, 'status', '--porcelain')

  const marks = []
  const history = new ChangeHistory(store, { settleMs: 0, markMap: async () => { const at = Date.now(); marks.push(at); return at } })
  const id = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Add a helper\nwith more detail', agent: 'Claude Code', model: 'opus' })
  assert.ok(id)
  assert.equal(git(root, 'status', '--porcelain'), statusBefore)

  // An edit tool, a script and a new file are all just differences on disk.
  fs.writeFileSync(path.join(root, 'app.js'), 'one\nTWO\nmine\n')
  fs.writeFileSync(path.join(root, 'helper.js'), 'export const help = 1\n')
  fs.writeFileSync(path.join(root, 'ignored.txt'), 'never listed\n')
  fs.rmSync(path.join(root, 'staged.js'))
  await history.end('ws', id, 'completed')

  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'staged.js', 'the person’s staging area is untouched')
  const { entries, git: isGit } = await history.list('ws', root)
  assert.equal(isGit, true)
  const turn = entries.find(entry => entry.kind === 'conversation')
  assert.equal(turn.title, 'Add a helper')
  assert.equal(turn.outcome, 'completed')
  assert.equal(marks.length, 2)
  assert.equal(turn.mapSince, marks[0])
  assert.equal(turn.mapUntil, marks[1])
  assert.deepEqual(turn.files.map(file => [file.path, file.status, file.additions, file.deletions]), [
    ['app.js', 'modified', 1, 1],
    ['helper.js', 'added', 1, 0],
    ['staged.js', 'deleted', 0, 1],
  ])
  const versions = await history.versions('ws', root, { kind: 'turn', id }, 'app.js')
  assert.equal(versions.before, 'one\ntwo\nmine\n')
  assert.equal(versions.after, 'one\nTWO\nmine\n')
  // Git keeps the trees for as long as the turn is in the history.
  assert.match(git(root, 'for-each-ref', '--format=%(refname)', 'refs/ambio/history'), new RegExp(id))
})

test('commits stand for work Ambio did not run; a commit made during a turn belongs to the turn', async t => {
  const { root, store } = repository(t)
  const history = new ChangeHistory(store, { settleMs: 0 })
  fs.writeFileSync(path.join(root, 'outside.js'), 'x\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'Outside work')
  await new Promise(done => setTimeout(done, 1100))
  const id = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Commit something', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'agent.js'), 'y\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'Agent commit')
  await history.end('ws', id, 'completed')
  fs.writeFileSync(path.join(root, 'later.js'), 'z\n')

  const { entries } = await history.list('ws', root)
  assert.deepEqual(entries.map(entry => entry.kind === 'commit' ? `commit:${entry.subject}` : entry.kind), ['working', 'conversation', 'commit:Outside work', 'commit:First'])
  const turn = entries.find(entry => entry.kind === 'conversation')
  assert.deepEqual(turn.files.map(file => file.path), ['agent.js'], 'the turn shows the code it committed')
  const working = entries.find(entry => entry.kind === 'working')
  assert.deepEqual(working.files.map(file => [file.path, file.status]), [['later.js', 'added']])
  const outside = entries.find(entry => entry.kind === 'commit' && entry.subject === 'Outside work')
  assert.deepEqual((await history.files(root, { kind: 'commit', id: outside.id })).map(file => file.path), ['outside.js'])
  const first = entries.find(entry => entry.kind === 'commit' && entry.subject === 'First')
  const created = await history.versions('ws', root, { kind: 'commit', id: first.id }, 'app.js')
  assert.equal(created.before, null)
  assert.equal(created.after, 'one\ntwo\n')
  const uncommitted = await history.versions('ws', root, { kind: 'working' }, 'later.js')
  assert.deepEqual([uncommitted.before, uncommitted.after], [null, 'z\n'])

  // Map changes in a turn's time are the turn's, never also the working copy's;
  // a commit is Git's record, and the map is not in Git, so it has no map changes at all.
  const windows = historyWindows(entries, Date.now())
  const workingWindow = windows.find(window => window.id === 'working')
  assert.equal(workingWindow.since, turn.endedAt, 'uncommitted work starts where the turn left off')
  assert.deepEqual(windows.map(window => window.id).sort(), [turn.id, 'working'].sort())
})

test('uncommitted work leaves out what the last turn changed, which its turn already shows', async t => {
  const { root, store } = repository(t)
  const history = new ChangeHistory(store, { settleMs: 0 })
  await new Promise(done => setTimeout(done, 1100))
  const id = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Edit app', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'app.js'), 'one\nTWO\n')
  await history.end('ws', id, 'completed')

  let { entries } = await history.list('ws', root)
  const working = entries.find(entry => entry.kind === 'working')
  assert.deepEqual(working.files, [], 'nothing since the turn, so nothing listed twice')
  assert.equal(working.afterTurn, true)

  // The person then edits the same file themselves: only their part is new.
  fs.writeFileSync(path.join(root, 'app.js'), 'one\nTWO\nthree\n')
  ;({ entries } = await history.list('ws', root))
  const later = entries.find(entry => entry.kind === 'working')
  assert.deepEqual(later.files.map(file => [file.path, file.additions, file.deletions]), [['app.js', 1, 0]])
  const versions = await history.versions('ws', root, { kind: 'working' }, 'app.js')
  assert.deepEqual([versions.before, versions.after], ['one\nTWO\n', 'one\nTWO\nthree\n'])
})

test('a turn cut off by a restart ends interrupted, with what it had changed', async t => {
  const { root, store } = repository(t)
  const id = await new ChangeHistory(store, { settleMs: 0 }).begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Long turn', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'half.js'), 'done halfway\n')
  const { entries } = await new ChangeHistory(store, { settleMs: 0 }).list('ws', root)
  assert.ok(id)
  const turn = entries.find(entry => entry.kind === 'conversation')
  assert.equal(turn.outcome, 'interrupted')
  assert.deepEqual(turn.files.map(file => file.path), ['half.js'])
})

test('a folder without Git has turns but no code changes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-history-plain-'))
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-history-store-'))
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }) })
  assert.equal(await snapshotTree(root), null)
  const history = new ChangeHistory(store, { settleMs: 0 })
  const id = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Plain folder', agent: 'Ambio chat' })
  await history.end('ws', id, 'completed')
  const list = await history.list('ws', root)
  assert.equal(list.git, false)
  assert.deepEqual(list.entries.map(entry => [entry.kind, entry.files.length]), [['conversation', 0]])
})

test('a conversation shows where its turns ended up, not what each turn did on the way', async t => {
  const { root, store } = repository(t)
  const history = new ChangeHistory(store, { settleMs: 0 })
  // The first turn writes a draft and edits app.js; the second throws the draft
  // away, puts app.js back and writes something else.
  const first = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Write a draft', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'draft.js'), 'draft\n')
  fs.writeFileSync(path.join(root, 'app.js'), 'one\nTWO\n')
  await history.end('ws', first, 'completed')
  const second = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Start over', agent: 'Codex', model: 'gpt-5' })
  fs.rmSync(path.join(root, 'draft.js'))
  fs.writeFileSync(path.join(root, 'app.js'), 'one\ntwo\n')
  fs.writeFileSync(path.join(root, 'final.js'), 'final\n')
  await history.end('ws', second, 'completed')
  // Another conversation is its own entry.
  const other = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c2', title: 'Something else', agent: 'Claude Code' })
  fs.writeFileSync(path.join(root, 'other.js'), 'other\n')
  await history.end('ws', other, 'completed')

  const { entries } = await history.list('ws', root)
  const conversations = entries.filter(entry => entry.kind === 'conversation')
  assert.deepEqual(conversations.map(entry => [entry.id, entry.title, entry.turns]), [['c2', 'Something else', 1], ['c1', 'Write a draft', 2]])
  const c1 = conversations.find(entry => entry.id === 'c1')
  assert.equal(c1.model, 'gpt-5', 'the latest turn names the agent')
  assert.deepEqual(c1.files.map(file => [file.path, file.status]), [['final.js', 'added']], 'the draft and the put-back edit never show')
  const versions = await history.versions('ws', root, { kind: 'conversation', id: 'c1' }, 'final.js')
  assert.deepEqual([versions.before, versions.after], [null, 'final\n'])
  const unchanged = await history.versions('ws', root, { kind: 'conversation', id: 'c1' }, 'app.js')
  assert.equal(unchanged.before, unchanged.after)

  // The map is read over the whole conversation, from before its first turn to after its last.
  const window = historyWindows(entries, Date.now()).find(item => item.id === 'c1')
  assert.equal(window.since, c1.startedAt)
  assert.equal(window.until, c1.endedAt)
})

test('one conversation reads as the same entry Review Changes lists, wherever it worked', async t => {
  const { root, store } = repository(t)
  const history = new ChangeHistory(store, { settleMs: 0 })
  const turn = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Add a page', agent: 'Claude Code' })
  fs.writeFileSync(path.join(root, 'page.js'), 'page\n')
  await history.end('ws', turn, 'completed')
  const listed = (await history.list('ws', root)).entries.find(entry => entry.id === 'c1')
  assert.deepEqual(await history.conversation('ws', 'c1'), listed)
  assert.equal(await history.conversation('ws', 'nothing'), undefined)
})

test('a conversation whose latest turn is running compares with the checkout now', async t => {
  const { root, store } = repository(t)
  const history = new ChangeHistory(store, { settleMs: 0 })
  const first = await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Begin', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'a.js'), 'a\n')
  await history.end('ws', first, 'completed')
  await history.begin({ workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'Go on', agent: 'Codex' })
  fs.writeFileSync(path.join(root, 'b.js'), 'b\n')
  const { entries } = await history.list('ws', root)
  const c1 = entries.find(entry => entry.kind === 'conversation')
  assert.equal(c1.outcome, 'running')
  assert.deepEqual(c1.files.map(file => file.path), ['a.js', 'b.js'])
  const versions = await history.versions('ws', root, { kind: 'conversation', id: 'c1' }, 'b.js')
  assert.deepEqual([versions.before, versions.after], [null, 'b\n'])
})

test('a running turn counts what its steps really changed, whatever changed it', async t => {
  const { root, store } = repository(t)
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src', '[id].js'), 'a\nb\n')
  const history = new ChangeHistory(store, { settleMs: 0 })
  const turn = { workspaceId: 'ws', rootPath: root, conversationId: 'c1', title: 'T', agent: 'Claude Code' }
  const id = await history.begin(turn)
  const counts = (...files) => history.counts('ws', 'c1', files)
  fs.writeFileSync(path.join(root, 'src', '[id].js'), 'a\nB\nc\n')
  fs.writeFileSync(path.join(root, 'src', 'new.js'), 'n\n')
  fs.writeFileSync(path.join(root, 'ignored.txt'), 'x\n')
  const status = git(root, 'status', '--porcelain')
  assert.deepEqual(await counts({ path: path.join(root, 'src', '[id].js') }, { path: 'app.js' }), [{ path: 'src/[id].js', added: 2, removed: 1 }], 'a file left alone is not listed')
  assert.deepEqual((await counts({ path: 'new.js', loose: true }, { path: 'ignored.txt' })).map(file => file.path), ['src/new.js'])
  assert.equal((await counts({ path: 'src' })).length, 2)
  fs.rmSync(path.join(root, 'app.js'))
  assert.deepEqual(await counts({ path: 'app.js' }), [{ path: 'app.js', added: 0, removed: 2 }])
  assert.equal(await counts({ path: path.join(os.tmpdir(), 'elsewhere.js') }), undefined)
  assert.equal(git(root, 'status', '--porcelain').replace(/^.*app\.js\n?/m, ''), status, 'the index is left alone')
  await history.end('ws', id, 'completed')
  assert.equal(await counts({ path: 'src' }), undefined)
})
