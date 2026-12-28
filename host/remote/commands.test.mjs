import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { COMMAND_OPS } from '../conversations/decide.ts'
import { OPERATIONS, DEFAULT_GRANTS, authorize } from '../policy/authorization.ts'
import { effectiveCapability } from '../../src/shared/remote/routes.ts'
import { AuditLog, AUDIT_RETENTION_DAYS } from './audit.ts'
import { RemoteCommands } from './commands.ts'
import { AgentPreferenceStore } from '../preferences/agentPreferences.ts'

const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-remote-')); dirs.push(dir); return dir }

const phone = { kind: 'device', deviceId: 'dev1', name: 'Phone' }
const desktop = { kind: 'desktop' }

function setup(t, grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }, computer = {}) {
  const store = new HostStore(':memory:')
  t.after(() => store.close())
  let n = 0
  const service = new ConversationService(store, { newId: prefix => `${prefix}${++n}` })
  const audit = new AuditLog(tempDir())
  const current = { grants }
  const remote = new RemoteCommands(service, audit, principal => (principal.kind === 'device' && principal.deviceId === 'dev1' ? current.grants : undefined), computer)
  return { store, service, audit, remote, current }
}

const sendArgs = (overrides = {}) => ({ workspaceId: 'ws1', text: 'Fix it', client: 'claude-code', access: 'edits', ...overrides })

test('every command and every operation declares the grant it needs', () => {
  for (const op of COMMAND_OPS) assert.ok(OPERATIONS[op], `${op} has no entry in OPERATIONS`)
  for (const [op, rule] of Object.entries(OPERATIONS)) assert.ok(['read', 'converse', 'approve', 'git'].includes(rule.grant), op)
  assert.equal(authorize(phone, { ...DEFAULT_GRANTS, projects: ['ws1'] }, 'nonsense', 'ws1').ok, false)
})

const clash = { into: 'main', from: 'feature/rivers', subject: 'file', id: 'src/RiverFords.cs', label: 'src/RiverFords.cs', keys: ['f/src/RiverFords.cs'], revision: 'r1', ours: 'in River Networks', theirs: 'in Shallow Crossings' }

test('a phone reads the map clashes waiting, settles them, and sends one with a message', async t => {
  const posted = []
  const sent = []
  const { remote, store, current } = setup(t, undefined, {
    archd: async (url, init) => {
      if (init?.method === 'POST') { posted.push([url, JSON.parse(init.body)]); return { status: 200, body: {} } }
      return { status: 200, body: { live: 'main', conflicts: [clash, { ...clash, into: 'other' }] } }
    },
    chat: { send: async (_by, input) => { sent.push(input); return { conversationId: 'chat1' } } },
  })
  const read = await remote.run(phone, 'r1', 'map.clashes', { workspaceId: 'ws1' })
  assert.deepEqual(read.result.clashes, [clash], 'only the shown map\'s')
  const choices = [{ keys: clash.keys, revision: 'r1', choice: 'theirs' }]
  assert.equal((await remote.run(phone, 'r2', 'map.settle', { workspaceId: 'ws1', into: 'main', choices })).ok, true)
  assert.deepEqual(posted, [['/api/branch-maps/resolve', { workspaceId: 'ws1', into: 'main', actor: { kind: 'human' }, choices }]])
  assert.equal((await remote.run(phone, 'r3', 'map.settle', { workspaceId: 'ws1', into: 'main', choices: [{ ...choices[0], choice: 'both' }] })).error.code, 'invalid')

  const reference = 'ambio://clash/main?label=Map%20clash%2C%201%20file'
  const started = remote.run(phone, 'r4', 'send', sendArgs({ clashes: [reference] }))
  assert.equal(started.ok, true)
  assert.deepEqual(store.turn(started.result.conversationId, started.result.turnId).request.attachments, [{ kind: 'clash', label: 'Map clash, 1 file' }])
  assert.equal(remote.run(phone, 'r5', 'send', sendArgs({ clashes: ['ambio://path/x'] })).error.code, 'invalid')
  // Ambio chat gets the clash in words.
  assert.equal((await remote.run(phone, 'r6', 'send', sendArgs({ client: '@chat', access: undefined, clashes: [reference] }))).ok, true)
  assert.match(sent[0].text, /^Fix it\n\nAttached Ambio context[^]*RiverFords\.cs: main has it in River Networks/)

  current.grants = { ...current.grants, converse: false }
  assert.equal((await remote.run(phone, 'r7', 'map.settle', { workspaceId: 'ws1', into: 'main', choices })).error.code, 'forbidden')
})

test('effective capability comes from the route, and unqualified routes count as full', () => {
  assert.equal(effectiveCapability('claude-code', 'confirm'), 'read-only')
  assert.equal(effectiveCapability('claude-code', 'edits'), 'edits')
  assert.equal(effectiveCapability('claude-code', 'auto'), 'commands')
  assert.equal(effectiveCapability('claude-code'), 'full')
  assert.equal(effectiveCapability('grok', 'confirm'), 'full')
  assert.equal(effectiveCapability('cursor-cli', 'edits'), 'full')
})

test('the agents a phone may start come with the desktop models and only the levels within its limit', async t => {
  const models = [{ id: 'opus', label: 'Opus', thinkingLevels: [{ id: 'high', label: 'High' }] }]
  const { remote, current } = setup(t, undefined, { models: async client => (client === 'claude-code' ? models : []) })
  const listed = await remote.run(phone, 'r1', 'routes.list', {})
  assert.equal(listed.ok, true)
  const [claude] = listed.result
  assert.equal(claude.label, 'Claude Code CLI')
  assert.deepEqual(claude.models, models)
  assert.deepEqual(claude.access.map(level => level.id), ['confirm', 'edits'])
  current.grants = { ...current.grants, ceiling: 'full' }
  assert.deepEqual((await remote.run(phone, 'r2', 'routes.list', {})).result[0].access.map(level => level.id), ['confirm', 'edits', 'auto', 'full'])
  // A model lookup that fails leaves the agent's default.
  const failing = setup(t, undefined, { models: async () => { throw new Error('no CLI') } })
  assert.deepEqual((await failing.remote.run(phone, 'r3', 'routes.list', {})).result[0].models, [])
  assert.equal((await remote.run({ kind: 'device', deviceId: 'other', name: 'X' }, 'r4', 'routes.list', {})).error.code, 'forbidden')
})

test('a phone with the default grants can start an edits turn but not one that runs commands', t => {
  const { remote, store } = setup(t)
  const started = remote.run(phone, 'r1', 'send', sendArgs())
  assert.equal(started.ok, true)
  // The client cannot claim a smaller capability than the route has.
  assert.equal(store.turn(started.result.conversationId, started.result.turnId).effective, 'edits')
  const auto = remote.run(phone, 'r2', 'send', sendArgs({ access: 'auto', effective: 'read-only' }))
  assert.equal(auto.ok, false)
  assert.equal(auto.error.code, 'ceiling')
  assert.equal(remote.run(phone, 'r3', 'send', sendArgs({ client: 'grok', access: 'confirm' })).error.code, 'ceiling')
  assert.equal(remote.run(phone, 'r4', 'send', sendArgs({ access: undefined })).error.code, 'ceiling')
})

test('Grok and Muse offer their levels to a device allowed full access, and none to one held below it', async t => {
  const levels = async ceiling => {
    const { remote } = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'], ...(ceiling ? { ceiling } : {}) })
    return (await remote.run(phone, 'r1', 'routes.list', {})).result.filter(route => ['grok', 'muse'].includes(route.client)).map(route => [route.client, route.access.map(level => level.id)])
  }
  const all = ['confirm', 'edits', 'auto', 'full']
  assert.deepEqual(await levels('full'), [['grok', all], ['muse', all]])
  assert.deepEqual(await levels(undefined), [])
})

test('projects outside the allowlist, missing grants and unknown devices are refused', t => {
  const { remote, current } = setup(t)
  assert.equal(remote.run(phone, 'r1', 'send', sendArgs({ workspaceId: 'ws2' })).error.code, 'forbidden')
  assert.equal(remote.run(phone, 'r2', 'conversations.list', { workspaceId: 'ws2' }).error.code, 'forbidden')
  assert.equal(remote.run({ kind: 'device', deviceId: 'other', name: 'X' }, 'r3', 'conversations.list', { workspaceId: 'ws1' }).error.code, 'forbidden')
  current.grants = { ...current.grants, converse: false }
  assert.equal(remote.run(phone, 'r4', 'send', sendArgs()).error.code, 'forbidden')
  assert.equal(remote.run(phone, 'r5', 'conversations.list', { workspaceId: 'ws1' }).ok, true)
})

test('a device may answer or stop a turn only if it could have started it', t => {
  const { remote, service, current } = setup(t)
  // The desktop starts a full-access turn; a phone limited to edits cannot act on it.
  const { conversationId, turnId } = remote.run(desktop, 'd1', 'send', sendArgs({ access: 'full' })).result
  service.report({ kind: 'engine.started', conversationId, turnId })
  service.report({ kind: 'engine.attention', conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', title: 'x', askedAt: 1 } })
  assert.equal(remote.run(phone, 'a1', 'decide', { conversationId, attentionId: 'p1', allow: true }).error.code, 'ceiling')
  assert.equal(remote.run(phone, 'a2', 'stop', { conversationId }).error.code, 'ceiling')
  current.grants = { ...current.grants, ceiling: 'full' }
  assert.equal(remote.run(phone, 'a3', 'decide', { conversationId, attentionId: 'p1', allow: true }).ok, true)
})

test('a request that outlives its turn is answered within what it allows, not what the turn could do', t => {
  const { remote, service, store, current } = setup(t)
  const { conversationId, turnId } = remote.run(desktop, 'd1', 'send', sendArgs({ access: 'edits' })).result
  service.report({ kind: 'engine.started', conversationId, turnId })
  const ask = (id, extra) => service.report({ kind: 'engine.attention', conversationId, attention: { id, kind: 'permission', workspaceId: 'ws1', title: id, askedAt: 1, standing: true, ...extra } })
  ask('start', { allows: 'edits' }); ask('more', { allows: 'full' }); ask('unsaid', {}); ask('elsewhere', { allows: 'edits', reads: 'ws2' })
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  assert.equal(store.summary(conversationId).activeTurnId ?? null, null)
  const decide = (id, attentionId) => remote.run(phone, id, 'decide', { conversationId, attentionId, allow: true })
  assert.equal(decide('a1', 'start').ok, true)
  assert.equal(decide('a2', 'more').error.code, 'ceiling')
  assert.equal(decide('a3', 'unsaid').error.code, 'ceiling')
  assert.equal(decide('a4', 'elsewhere').error.code, 'forbidden')
  current.grants = { ...current.grants, projects: ['ws1', 'ws2'] }
  assert.equal(decide('a5', 'elsewhere').ok, true)
})

test('remote commands, refusals included, are audited; reads and the desktop are not', t => {
  const { remote, audit } = setup(t)
  remote.run(phone, 'r1', 'send', sendArgs())
  remote.run(phone, 'r2', 'send', sendArgs({ access: 'full' }))
  remote.run(phone, 'r3', 'conversations.list', { workspaceId: 'ws1' })
  remote.run(desktop, 'r4', 'send', sendArgs({ workspaceId: 'ws9' }))
  const entries = audit.read()
  assert.deepEqual(entries.map(entry => [entry.op, entry.outcome]), [['send', 'refused'], ['send', 'accepted']])
  assert.equal(entries[1].device, 'Phone (dev1)')
  assert.ok(entries[1].conversationId)
})

test('bad input is refused as invalid, not thrown', t => {
  const { remote } = setup(t)
  assert.equal(remote.run(phone, 'r1', 'send', sendArgs({ plan: 'yes' })).error.code, 'invalid')
  assert.equal(remote.run(phone, 'r4', 'send', sendArgs({ access: 'ask' })).error.code, 'invalid')
  assert.equal(remote.run(phone, 'r2', 'send', null).error.code, 'invalid')
  assert.equal(remote.run(phone, 'r3', 'shell.exec', {}).error.code, 'invalid')
})

test('the audit log keeps 90 days', () => {
  const dir = tempDir()
  const audit = new AuditLog(dir)
  const day = 24 * 60 * 60 * 1000
  const now = Date.UTC(2026, 11, 5)
  audit.append({ at: now - (AUDIT_RETENTION_DAYS + 2) * day, principal: 'device', op: 'send', outcome: 'accepted' })
  audit.append({ at: now - 10 * day, principal: 'device', op: 'stop', outcome: 'accepted' })
  audit.append({ at: now, principal: 'device', op: 'decide', outcome: 'accepted' })
  assert.deepEqual(audit.read().map(entry => entry.op), ['decide', 'stop'])
  assert.equal(fs.readdirSync(dir).length, 2)
})

test('a phone reads and changes the agent choices the desktop made, only up to its limit', t => {
  const store = new HostStore(':memory:')
  t.after(() => store.close())
  const service = new ConversationService(store)
  const audit = new AuditLog(tempDir())
  const preferences = new AgentPreferenceStore(store)
  const heard = []
  preferences.subscribe(next => heard.push(next))
  const remote = new RemoteCommands(service, audit, principal => (principal.kind === 'device' ? { ...DEFAULT_GRANTS, projects: ['ws1'] } : undefined), {}, preferences)
  remote.run(desktop, 'd1', 'preferences.set', { patch: { access: { 'claude-code': 'full' }, models: { codex: 'gpt-5' } } })
  assert.deepEqual(remote.run(phone, 'p1', 'preferences.get', {}).result.access, { 'claude-code': 'full' })
  const raised = remote.run(phone, 'p2', 'preferences.set', { patch: { access: { codex: 'full' } } })
  assert.equal(raised.ok, false)
  assert.equal(raised.error.code, 'ceiling')
  const chosen = remote.run(phone, 'p3', 'preferences.set', { patch: { access: { 'claude-code': 'edits' }, lastClient: 'claude-code' } })
  assert.deepEqual(chosen.result.access, { 'claude-code': 'edits' })
  assert.equal(remote.run(phone, 'p4', 'preferences.set', { patch: { access: { codex: 'root' } } }).error.code, 'invalid')
  assert.equal(heard.length, 2)
  // Kept across a restart of the host.
  assert.equal(new AgentPreferenceStore(store).get().lastClient, 'claude-code')
})

test('a phone renames a conversation in its project through the desktop’s names; a chat by its own id', t => {
  const renamed = []
  const { remote, service } = setup(t, undefined, { rename: (...args) => renamed.push(args) })
  const { conversationId } = remote.run(phone, 'r1', 'send', sendArgs()).result
  assert.equal(remote.run(phone, 'n1', 'conversation.rename', { conversationId, title: 'Login bug' }).ok, true)
  assert.equal(remote.run(phone, 'n2', 'conversation.rename', { conversationId, title: '' }).ok, true)
  service.report({ kind: 'engine.observed', conversationId: 'chat:abc', workspaceId: 'ws1', turnId: 't1', at: 1, by: { kind: 'desktop' }, client: 'ambio-chat', request: { text: 'Hi', plan: false }, effective: 'full', running: false })
  assert.equal(remote.run(phone, 'n3', 'conversation.rename', { conversationId: 'chat:abc', title: 'Chat' }).ok, true)
  assert.deepEqual(renamed, [['ws1', conversationId, 'Login bug'], ['ws1', conversationId, ''], ['ws1', 'abc', 'Chat']])
  assert.equal(remote.run(phone, 'n4', 'conversation.rename', { conversationId, title: 'x'.repeat(201) }).error.code, 'invalid')
  assert.equal(remote.run(phone, 'n5', 'conversation.rename', { conversationId: 'missing', title: 'x' }).error.code, 'not-found')
  assert.equal(remote.run({ kind: 'device', deviceId: 'other', name: 'X' }, 'n6', 'conversation.rename', { conversationId, title: 'x' }).error.code, 'forbidden')
  assert.equal(renamed.length, 3)
})

test('a phone lists an agent’s commands without their paths and sends one the host resolves', async t => {
  const asked = []
  const commands = async (...args) => { asked.push(args); return [{ name: 'review', description: 'Review' }, { name: 'deploy', description: 'Ship it', path: '/home/me/.codex/skills/deploy/SKILL.md' }] }
  const { remote, store } = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'], ceiling: 'full' }, { commands })
  const listed = await remote.run(phone, 'c1', 'commands.list', { workspaceId: 'ws1', client: 'codex' })
  assert.deepEqual(listed.result, [{ name: 'review', description: 'Review', token: '/review' }, { name: 'deploy', description: 'Ship it', token: '$deploy' }])
  assert.equal((await remote.run(phone, 'c2', 'commands.list', { workspaceId: 'ws9', client: 'codex' })).error.code, 'forbidden')
  const sent = remote.run(phone, 's1', 'send', sendArgs({ client: 'codex', access: 'confirm', text: '$deploy staging', command: { name: 'deploy', args: 'staging', path: '/etc/passwd' } }))
  assert.equal(sent.ok, true, JSON.stringify(sent))
  const effect = store.effects().find(item => item.kind === 'save-work-order' && item.input.conversationId === sent.result.conversationId)
  assert.deepEqual(effect.input.command, { name: 'deploy', args: 'staging', hostId: 'codex', path: '/home/me/.codex/skills/deploy/SKILL.md' })
  assert.equal(remote.run(phone, 's2', 'send', sendArgs({ client: 'codex', access: 'confirm', text: '/unknown', command: { name: 'unknown', args: '' } })).error.code, 'invalid')
  assert.equal(remote.run(phone, 's3', 'send', sendArgs({ client: 'codex', access: 'confirm', text: '/review', command: { name: 'review', args: '', hostId: 'claude-code' } })).error.code, 'invalid')
  // A conversation's commands are asked by its desktop id.
  await remote.run(phone, 'c3', 'commands.list', { workspaceId: 'ws1', client: 'codex', conversationId: 'chat:x' })
  assert.deepEqual(asked.at(-1), ['ws1', 'codex', 'x'])
})

test('Explorer pages one indexed project, finds literal code and hands the verified range to desktop', async t => {
  // Project roots can have aliases (macOS /var, Windows short names).
  const root = path.join(tempDir(), 'project')
  fs.symlinkSync(tempDir(), root, 'junction')
  fs.mkdirSync(path.join(root, 'src'))
  const rows = Array.from({ length: 145 }, (_, i) => i === 134 ? 'return fetchDraft(key)' : 'x')
  fs.writeFileSync(path.join(root, 'src/draft.ts'), rows.join('\r\n'))
  fs.writeFileSync(path.join(root, 'binary'), Buffer.from([1, 0, 2]))
  fs.writeFileSync(path.join(root, '.env.local'), 'SECRET=fetchDraft')
  fs.writeFileSync(path.join(root, 'private.ts'), 'fetchDraft')
  const outside = tempDir()
  fs.writeFileSync(path.join(outside, 'secret.ts'), 'fetchDraft')
  fs.symlinkSync(outside, path.join(root, 'linked'), 'junction')
  const files = ['src/draft.ts', 'binary', '.env.local', '../secret.ts', 'linked/secret.ts'].map((relPath, i) => ({
    id: 'f' + i, relPath, path: path.resolve(root, relPath), systemId: i ? null : 'drafts',
  }))
  const systems = [{ id: 'mobile', name: 'Mobile' }, { id: 'drafts', name: 'Drafts', parentId: 'mobile' }]
  let reads = 0
  const opened = []
  const { remote, current } = setup(t, undefined, {
    projectRoot: () => root,
    archd: async url => {
      if (url === '/api/checkouts/changes?workspace=ws1') return { status: 200, body: { branch: 'feature/drafts', files: [{ path: 'src/draft.ts', unstaged: 'M' }] } }
      assert.equal(url, '/api/snapshot/ws1')
      reads++
      return { status: 200, body: { files, systems } }
    },
    handoff: async target => { opened.push(target); return true },
  })
  const call = (op, args = {}) => remote.run(phone, 'q', op, { workspaceId: 'ws1', ...args })
  for (const op of ['explorer.list', 'explorer.search', 'explorer.read']) {
    assert.equal((await call(op, { workspaceId: 'ws2' })).error.code, 'forbidden')
  }
  assert.equal(reads, 0)
  const rootPage = await call('explorer.list', { view: 'systems' })
  assert.deepEqual(rootPage.result.items.map(r => r.name), ['Mobile', 'Unsorted'])
  assert.equal((await call('explorer.list', { view: 'systems', parent: 'mobile' })).result.items[0].key, 'drafts')
  const bySystem = await call('explorer.list', { view: 'systems', parent: 'drafts' })
  const byPath = await call('explorer.list', { view: 'files', parent: 'src' })
  assert.deepEqual(bySystem, byPath)
  assert.equal(byPath.result.branch, 'feature/drafts')
  assert.equal(byPath.result.items[0].status, 'modified')
  assert.equal(JSON.stringify(byPath).includes(root), false)
  const relPath = 'src/draft.ts'
  const hits = await call('explorer.search', { query: 'FETCHDRAFT(' })
  assert.deepEqual(hits.result.items.map(hit => hit.source), [{ relPath, lineStart: 135 }])
  const first = await call('explorer.read', { relPath })
  assert.equal(first.result.lines.length, 120)
  assert.equal(first.result.total, 145)
  const second = await call('explorer.read', { relPath, start: 121 })
  assert.equal(second.result.lines[14], rows[134])
  assert.equal(second.result.previous, 1)
  assert.equal(first.result.version, second.result.version)
  fs.writeFileSync(path.join(root, relPath), rows.join('\r\n').replace('fetchDraft', 'storeDraft'))
  const edited = await call('explorer.read', { relPath, start: 121 })
  assert.notEqual(first.result.version, edited.result.version)
  for (const relPath of ['linked/secret.ts', '.env.local', 'binary', 'private.ts', '../secret.ts', path.join(root, 'src/draft.ts')]) {
    assert.equal((await call('explorer.read', { relPath })).ok, false)
  }
  assert.equal(reads, 1)
  const { conversationId } = remote.run(phone, 's', 'send', sendArgs()).result
  const hand = file => call('conversation.handoff', { conversationId, workspaceId: 'ws2', file })
  const file = { relPath, lineStart: 134, lineEnd: 135 }
  assert.equal((await hand({ ...file, lineEnd: 99999 })).ok, false)
  assert.equal((await hand({ ...file, relPath: 'linked/secret.ts' })).ok, false)
  assert.equal((await hand({ ...file, fileId: 'untrusted' })).ok, true)
  assert.deepEqual(opened, [{ workspaceId: 'ws1', threadId: conversationId, file: { ...file, fileId: 'f0' } }])
  assert.equal((await hand()).ok, true)
  current.grants.converse = false
  assert.equal((await hand()).ok, false)
  assert.equal(opened.length, 2)
})

test('Explorer tells a project this computer never indexed from an empty one, and looks again', async t => {
  let indexed = false
  let files = []
  const { remote } = setup(t, undefined, {
    projectRoot: () => tempDir(),
    archd: async url => url === '/api/snapshot/ws1' ? { status: 200, body: { files, systems: [] } }
      : url === '/api/workspace-scope/ws1' ? { status: 200, body: { indexed } } : { status: 404, body: null },
  })
  const list = async () => (await remote.run(phone, 'q', 'explorer.list', { workspaceId: 'ws1', view: 'files' })).result
  assert.deepEqual(await list(), { items: [], unindexed: true })
  indexed = true
  files = [{ id: 'f', relPath: 'a.ts' }]
  const page = await list()
  assert.equal(page.unindexed, undefined)
  assert.deepEqual(page.items.map(item => item.name), ['a.ts'])
  const empty = setup(t, undefined, { projectRoot: () => tempDir(), archd: async url =>
    ({ status: 200, body: url.startsWith('/api/workspace-scope/') ? { indexed: true } : { files: [], systems: [] } }) })
  assert.deepEqual((await empty.remote.run(phone, 'q', 'explorer.list', { workspaceId: 'ws1', view: 'files' })).result, { items: [] })
})

test('a phone searches the conversations of its own projects, and a computer without search says so', async t => {
  const asked = []
  const hit = { workspaceId: 'ws1', conversationId: 'c1', title: 'Limits', client: 'codex', at: 1, turnId: 't1', part: 'reply', snippet: 'the usage reset' }
  const { remote } = setup(t, undefined, { search: async (projects, query, limit) => { asked.push([projects, query, limit]); return [hit] } })
  // The projects come from the grant; naming others in the request changes nothing.
  assert.deepEqual((await remote.run(phone, 'r1', 'conversation.search', { query: 'usage reset', workspaceIds: ['ws2'] })).result, { hits: [hit] })
  assert.deepEqual(asked, [[['ws1'], 'usage reset', 40]])
  assert.equal((await remote.run(phone, 'r2', 'conversation.search', { query: 'x'.repeat(500) })).error.code, 'invalid')
  assert.equal((await remote.run({ kind: 'device', deviceId: 'other', name: 'X' }, 'r3', 'conversation.search', { query: 'usage' })).error.code, 'forbidden')
  assert.equal((await setup(t).remote.run(phone, 'r4', 'conversation.search', { query: 'usage' })).error.code, 'unavailable')
  assert.equal(asked.length, 1)
})

test('an old conversation is read back only for a phone that may see its project', async t => {
  const read = []
  const { remote, current } = setup(t, undefined, { recall: id => id === 'old' ? { workspaceId: 'ws1', read: async () => { read.push(id) } } : undefined })
  await remote.recall(phone, 'old')
  assert.deepEqual(read, ['old'])
  assert.equal(remote.recall(phone, 'unknown'), undefined)
  current.grants = { ...current.grants, projects: ['ws2'] }
  assert.equal(remote.recall(phone, 'old'), undefined)
  assert.deepEqual(read, ['old'])
})

test('batched reply links only look up turns in the authorized conversation', async t => {
  const files = ['src/a.ts', 'src/b.ts'].map(relPath => ({ relPath }))
  const { remote, service } = setup(t, undefined, { archd: async () => ({ status: 200, body: { files } }) })
  const send = id => remote.run(phone, id, 'send', sendArgs()).result
  const first = send('first')
  const second = send('second')
  for (const { turnId, conversationId } of [first, second]) {
    service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: 'Updated b.ts' })
  }
  const ask = more => remote.run(phone, 'files', 'files.resolve', { conversationId: first.conversationId, text: 'Inspect a.ts', more })
  const batch = await ask([first.turnId, second.turnId, 'missing'])
  assert.deepEqual(batch.result, { paths: ['src/a.ts'], more: [['src/b.ts'], [], []] })
  assert.equal((await ask(Array(24).fill(first.turnId))).error.code, 'invalid')
})

test('a phone learns which indexed files a reply names, and nothing else of the index', async t => {
  const files = ['src/auth/login.ts', 'src/auth/session.ts', 'docs/README.md', 'a/util.ts', 'b/util.ts'].map(relPath => ({ relPath }))
  const archd = async path => (path === '/api/snapshot/ws1' ? { status: 200, body: { files } } : { status: 404, body: {} })
  const { remote } = setup(t, undefined, { archd })
  const { conversationId } = remote.run(phone, 'r1', 'send', sendArgs()).result
  const reply = 'Fixed `login.ts:12` and [session](src/auth/session.ts#L4). See docs/README.md, util.ts and nothing.py.'
  const resolved = await remote.run(phone, 'f1', 'files.resolve', { conversationId, text: reply })
  // util.ts ends two indexed paths, so it names neither.
  assert.deepEqual(resolved.result.paths.sort(), ['docs/README.md', 'src/auth/login.ts', 'src/auth/session.ts'])
  assert.equal((await remote.run({ kind: 'device', deviceId: 'other', name: 'X' }, 'f2', 'files.resolve', { conversationId, text: reply })).error.code, 'forbidden')
})

test('a phone sees usage and its projects’ waiting conversations, and continues or cancels one', async t => {
  const entries = [
    { id: 'r1', workspaceId: 'ws1', kind: 'cli', threadId: 't1', client: 'codex', nextCheckAt: 1, attempts: 0, createdAt: 1, failedTurn: 'm1', state: 'scheduled', resetAt: '2026-12-10T15:40:00Z', lastError: 'secret' },
    { id: 'r2', workspaceId: 'ws9', kind: 'cli', threadId: 't2', client: 'codex', nextCheckAt: 1, attempts: 0, createdAt: 1, failedTurn: 'm2', state: 'scheduled' },
  ]
  const acted = []
  const resume = { list: () => entries, now: async id => { acted.push(['now', id]) }, cancel: id => acted.push(['cancel', id]) }
  const usage = async () => [{ hostId: 'codex', label: 'Codex', state: 'read', windows: [{ label: 'Weekly', usedPercent: 40 }], note: '' }]
  const { remote } = setup(t, undefined, { resume, usage })
  assert.equal((await remote.run(phone, 'u1', 'usage.read', {})).result[0].windows[0].usedPercent, 40)
  const listed = remote.run(phone, 'l1', 'resume.list', {}).result
  assert.deepEqual(listed.map(entry => entry.id), ['r1'])
  assert.equal('lastError' in listed[0], false)
  assert.equal((await remote.run(phone, 'n1', 'resume.now', { id: 'r1' })).ok, true)
  assert.equal(remote.run(phone, 'c1', 'resume.cancel', { id: 'r1' }).ok, true)
  assert.equal(remote.run(phone, 'c2', 'resume.cancel', { id: 'r2' }).error.code, 'forbidden')
  assert.deepEqual(acted, [['now', 'r1'], ['cancel', 'r1']])
})

const tick = () => new Promise(resolve => setImmediate(resolve))
/** A sent turn the agent has started on. */
function running(remote, service, overrides = {}) {
  const { conversationId, turnId } = remote.run(phone, `r${Math.random()}`, 'send', sendArgs(overrides)).result
  service.report({ kind: 'engine.started', conversationId, turnId })
  return { conversationId, turnId }
}

test('a phone steers a running turn of an agent that takes messages, and only then', t => {
  const { remote, service, store } = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'], ceiling: 'full' })
  const { conversationId, turnId } = running(remote, service)
  assert.equal(remote.run(phone, 's1', 'steer', { conversationId, text: 'Also the tests' }).ok, true)
  const effect = store.effects().find(item => item.kind === 'steer')
  assert.deepEqual([effect.input.turnId, effect.input.text], [turnId, 'Also the tests'])
  // Every agent that takes messages on the computer takes them from the phone.
  for (const client of ['codex', 'antigravity-cli', 'copilot-cli']) {
    const other = running(remote, service, { client, access: 'confirm' })
    assert.equal(remote.run(phone, `s-${client}`, 'steer', { conversationId: other.conversationId, text: 'x' }).ok, true, client)
  }
  for (const client of ['grok', 'muse']) {
    const other = running(remote, service, { client, access: 'full' })
    assert.equal(remote.run(phone, `s-${client}`, 'steer', { conversationId: other.conversationId, text: 'x' }).ok, true, client)
  }
  // Cursor takes no message while it works.
  const cursor = running(remote, service, { client: 'cursor-cli', access: undefined })
  assert.equal(remote.run(phone, 's2', 'steer', { conversationId: cursor.conversationId, text: 'x' }).error.code, 'invalid')
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  assert.equal(remote.run(phone, 's3', 'steer', { conversationId, text: 'late' }).error.code, 'conflict')
})

test('a queued message goes as the next turn once the turn finishes, and waits when it did not', async t => {
  const { remote, service, store } = setup(t)
  const { conversationId, turnId } = running(remote, service)
  const queued = remote.run(phone, 'q1', 'queue', sendArgs({ conversationId, text: 'Then update the docs', plan: true }))
  assert.equal(queued.ok, true)
  const summary = store.summary(conversationId)
  assert.deepEqual(summary.queued.map(item => [item.text, item.plan, item.by.deviceId]), [['Then update the docs', true, 'dev1']])
  assert.equal(remote.run(phone, 'q2', 'queue', sendArgs({ conversationId, client: 'codex' })).error.code, 'invalid')
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  await tick()
  const after = store.snapshot(conversationId)
  assert.equal(after.summary.queued.length, 0)
  assert.equal(after.turns.length, 2)
  assert.deepEqual(after.turns[1].request, { text: 'Then update the docs', plan: true })
  assert.equal(after.turns[1].by.deviceId, 'dev1')

  // A stopped turn holds the queue until the person sends it.
  service.report({ kind: 'engine.started', conversationId, turnId: after.turns[1].id })
  const held = remote.run(phone, 'q3', 'queue', sendArgs({ conversationId, text: 'And release' })).result.queueId
  service.report({ kind: 'engine.ended', conversationId, turnId: after.turns[1].id, outcome: 'stopped' })
  await tick()
  assert.match(store.summary(conversationId).queued[0].held, /did not finish/)
  assert.equal(store.snapshot(conversationId).turns.length, 2)
  assert.equal(remote.run(phone, 'q4', 'queue.send', { conversationId, queueId: held }).ok, true)
  assert.equal(store.snapshot(conversationId).turns.length, 3)
  assert.equal(store.summary(conversationId).queued.length, 0)
})

test('a queued message whose sender lost the project is held, and can be removed', async t => {
  const { remote, service, store, current } = setup(t)
  const { conversationId, turnId } = running(remote, service)
  const { queueId } = remote.run(phone, 'q1', 'queue', sendArgs({ conversationId, text: 'Later' })).result
  current.grants = { ...DEFAULT_GRANTS, projects: [] }
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  await tick()
  assert.match(store.summary(conversationId).queued[0].held, /project/)
  current.grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }
  assert.equal(remote.run(phone, 'u1', 'unqueue', { conversationId, queueId }).ok, true)
  assert.deepEqual(store.summary(conversationId).queued, [])
  assert.equal(store.meta(`queue:${queueId}`), undefined)
})

test('Send now steers a queued message into the running turn', t => {
  const { remote, service, store } = setup(t)
  const { conversationId } = running(remote, service)
  const { queueId } = remote.run(phone, 'q1', 'queue', sendArgs({ conversationId, text: 'Use the new API' })).result
  assert.equal(remote.run(phone, 'n1', 'queue.send', { conversationId, queueId }).ok, true)
  assert.equal(store.effects().filter(item => item.kind === 'steer').at(-1).input.text, 'Use the new API')
  assert.deepEqual(store.summary(conversationId).queued, [])
})

test('a conversation is unread for a device once a turn ends after it last looked', t => {
  let now = 1000
  const { remote, service } = setup(t)
  const unread = () => remote.run(phone, `l${now}`, 'conversations.list', { workspaceId: 'ws1' }).result.map(item => !!item.unread)
  const { conversationId, turnId } = running(remote, service)
  assert.deepEqual(unread(), [false])
  service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed' })
  assert.deepEqual(unread(), [true])
  assert.equal(remote.run(phone, 'r1', 'conversation.read', { conversationId }).ok, true)
  assert.deepEqual(unread(), [false])
  // The desktop's own reading is its own.
  assert.equal(remote.withUnread(desktop, [service.store.summary(conversationId)])[0].unread, true)
  now++
})

test('a phone starts a team within its limit, sent to the lead with each member at its level, and follows its tasks', async t => {
  const team = { id: 't1', name: 'Builders', lead: { client: 'claude-code', model: 'opus' }, leadName: 'Claude Code, opus', roles: ['Executor'], clients: ['claude-code', 'codex'] }
  const stopped = []
  const session = {
    sessionId: 'team-1', name: 'Builders', lead: 'Claude Code, opus',
    tasks: [{ id: 'task-1', title: 'Write tests', role: 'Executor', who: 'Codex', state: 'working', conversationId: 'thread-9' }],
  }
  const teams = {
    list: () => [team],
    session: (workspaceId, conversationId) => (workspaceId === 'ws1' && conversationId === 'lead-thread' ? session : undefined),
    stop: async (sessionId, taskId) => { stopped.push([sessionId, taskId]) },
    leads: workspaceId => (workspaceId === 'ws1' ? [{ conversationId: 'lead-thread', tasks: [session.tasks[0]] }] : []),
  }
  const { remote, store, service, current } = setup(t, undefined, { teams })

  // Codex runs commands even when it asks, beyond an edits limit: the team is not offered, nor started.
  assert.equal((await remote.run(phone, 'r1', 'routes.list', {})).result.some(view => view.client === 'team:t1'), false)
  assert.equal((await remote.run(phone, 'r2', 'send', { workspaceId: 'ws1', text: 'Build it', client: 'team:t1' })).error.code, 'ceiling')

  current.grants = { ...current.grants, ceiling: 'commands' }
  const offered = (await remote.run(phone, 'r3', 'routes.list', {})).result.find(view => view.client === 'team:t1')
  assert.deepEqual(offered, { client: 'team:t1', label: 'Builders', models: [], access: [], unset: 'commands', canSteer: false, team: { lead: 'Claude Code, opus', roles: ['Executor'], clients: ['claude-code', 'codex'], leadSeat: { client: 'claude-code' } } })
  const sent = await remote.run(phone, 'r4', 'send', { workspaceId: 'ws1', text: 'Build it', client: 'team:t1' })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  const effect = store.effects().find(item => item.kind === 'save-work-order' && item.input.conversationId === sent.result.conversationId)
  assert.equal(effect.input.client, 'claude-code')
  assert.equal(effect.input.model, 'opus')
  assert.equal(effect.input.access, 'auto')
  assert.equal(effect.input.team, 't1')
  assert.deepEqual(effect.input.teamAccess, { 'claude-code': 'auto', codex: 'confirm' })

  assert.deepEqual((await remote.run(phone, 'r6', 'team.state', { workspaceId: 'ws1', conversationId: 'lead-thread' })).result, session)
  assert.equal((await remote.run(phone, 'r7', 'team.state', { workspaceId: 'ws1', conversationId: 'other' })).result, null)
  assert.equal((await remote.run(phone, 'r8', 'team.state', { workspaceId: 'ws2', conversationId: 'lead-thread' })).ok, false)
  assert.equal((await remote.run(phone, 'r9', 'team.stop', { workspaceId: 'ws1', conversationId: 'lead-thread', taskId: 'nope' })).error.code, 'not-found')
  assert.equal((await remote.run(phone, 'r10', 'team.stop', { workspaceId: 'ws1', conversationId: 'lead-thread', taskId: 'task-1' })).ok, true)
  assert.deepEqual(stopped, [['team-1', 'task-1']])

  // A task asks: its row and its lead say so; the task's own conversation is the one that needs you.
  const lead = sent.result.conversationId
  const child = (await remote.run(phone, 'r11', 'send', { workspaceId: 'ws1', text: 'Task', client: 'claude-code', access: 'edits' })).result.conversationId
  session.tasks[0].conversationId = child
  teams.session = (workspaceId, conversationId) => (conversationId === lead ? session : undefined)
  teams.leads = () => [{ conversationId: lead, tasks: [{ id: 'task-1', title: 'Write tests', role: 'Executor', state: 'working', createdAt: 5, conversationId: child }] }]
  service.report({ kind: 'engine.attention', conversationId: child, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', title: 'Run tests', askedAt: 1 } })
  assert.equal((await remote.run(phone, 'r12', 'team.state', { workspaceId: 'ws1', conversationId: lead })).result.tasks[0].waiting, 1)
  const [leadRow, childRow] = remote.withUnread(phone, [store.summary(lead), store.summary(child)])
  assert.equal(leadRow.teamWaiting, 1)
  assert.equal(childRow.teamWaiting, undefined)
  // The task's row says whose it is and how it stands, and its end is not news of its own.
  assert.equal(leadRow.delegation, undefined)
  assert.deepEqual(childRow.delegation, { id: 'task-1', title: 'Write tests', role: 'Executor', state: 'working', createdAt: 5, leadId: lead })
  const ended = { status: 'idle', lastEndedAt: Date.now() + 1000 }
  assert.deepEqual(remote.withUnread(phone, [{ ...store.summary(lead), ...ended }, { ...store.summary(child), ...ended }]).map(row => !!row.unread), [true, false])
  assert.equal(remote.teamLeadOf('ws1', child), lead)
})

test('a team takes over an open conversation, and later messages go to whoever leads it', async t => {
  const team = { id: 't1', name: 'Builders', lead: { client: 'claude-code', model: 'opus' }, leadName: 'Claude Code, opus', roles: ['Executor'], clients: ['claude-code', 'codex'] }
  let leading
  const { remote, store, service, current } = setup(t, undefined, { teams: { list: () => [team], leading: () => leading, session: () => undefined, stop: async () => {}, leads: () => [] } })
  current.grants = { ...current.grants, ceiling: 'commands' }
  const finish = (conversationId, turnId) => service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: 'Done' })
  const first = (await remote.run(phone, 'r1', 'send', { workspaceId: 'ws1', text: 'Look', client: 'codex', access: 'confirm' })).result
  finish(first.conversationId, first.turnId)
  const effectOf = turnId => store.effects().find(item => item.kind === 'save-work-order' && item.input.turnId === turnId).input

  // Its lead is another agent Ambio runs: the conversation moves to it, history and all.
  const taken = await remote.run(phone, 'r2', 'send', { workspaceId: 'ws1', conversationId: first.conversationId, text: 'Build it', client: 'team:t1' })
  assert.equal(taken.ok, true, JSON.stringify(taken))
  assert.equal(taken.result.conversationId, first.conversationId)
  assert.equal(store.summary(first.conversationId).client, 'claude-code')
  assert.deepEqual({ client: effectOf(taken.result.turnId).client, model: effectOf(taken.result.turnId).model, team: effectOf(taken.result.turnId).team }, { client: 'claude-code', model: 'opus', team: 't1' })
  const told = { id: 't1', name: 'Builders', lead: 'Claude Code, opus', roles: ['Executor'], clients: ['claude-code', 'codex'] }
  service.report({ kind: 'engine.teamed', conversationId: first.conversationId, team: told })
  assert.deepEqual(store.summary(first.conversationId).team, told)
  finish(first.conversationId, taken.result.turnId)

  // The saved team is gone and its backup leads now: the conversation goes on with the team as it was, at the level it was given.
  leading = { id: 't1', lead: { client: 'codex', model: 'gpt' }, clients: ['codex'], working: false, access: { codex: 'confirm' } }
  team.id = 'other'
  const more = await remote.run(phone, 'r3', 'send', { workspaceId: 'ws1', conversationId: first.conversationId, text: 'More', client: 'team:t1' })
  assert.equal(more.ok, true, JSON.stringify(more))
  assert.deepEqual({ client: effectOf(more.result.turnId).client, model: effectOf(more.result.turnId).model, access: effectOf(more.result.turnId).access }, { client: 'codex', model: 'gpt', access: 'confirm' })
  finish(first.conversationId, more.result.turnId)
  // Only the person's own choice changes the team.
  assert.equal((await remote.run(phone, 'r4', 'send', { workspaceId: 'ws1', conversationId: first.conversationId, text: 'Swap', client: 'team:other' })).error.code, 'invalid')

  // The computer hands it back to one agent: the phone is told no team leads it.
  service.report({ kind: 'engine.teamed', conversationId: first.conversationId, team: null })
  assert.equal(store.summary(first.conversationId).team, null)

  // An Ambio chat lead cannot continue another agent's conversation.
  leading = undefined
  team.lead = { client: 'ambio-chat', connection: 'openrouter' }
  const refusal = await remote.run(phone, 'r5', 'send', { workspaceId: 'ws1', conversationId: first.conversationId, text: 'Swap', client: 'team:other' })
  assert.match(refusal.error.message, /cannot continue this conversation/)
})

test('a phone moves a team\'s conversation to another team or one agent, and queued messages go to whoever has it', async t => {
  const other = { id: 't2', name: 'Fixers', lead: { client: 'codex', model: 'gpt' }, leadName: 'Codex', roles: [], clients: ['codex'] }
  const t1 = { id: 't1', lead: { client: 'claude-code', model: 'opus' }, clients: ['claude-code'], working: false, access: { 'claude-code': 'auto' } }
  const t2 = { id: 't2', lead: { client: 'codex', model: 'gpt' }, clients: ['codex'], working: false, access: { codex: 'confirm' } }
  let leading
  const { remote, store, service, current } = setup(t, undefined, { teams: { list: () => [other], leading: () => leading, session: () => undefined, stop: async () => {}, leads: () => [] } })
  current.grants = { ...current.grants, ceiling: 'commands' }
  let request = 0
  const ask = (op, input) => remote.run(phone, `m${++request}`, op, { workspaceId: 'ws1', ...input })
  const { conversationId, turnId } = (await ask('send', { text: 'Look', client: 'claude-code', access: 'auto' })).result
  const finish = turn => service.report({ kind: 'engine.ended', conversationId, turnId: turn, outcome: 'completed', answer: 'Done' })
  const effectOf = turn => store.effects().find(item => item.kind === 'save-work-order' && item.input.turnId === turn).input
  finish(turnId)
  leading = t1

  // An agent an edit just added runs at this device's level for it.
  leading = { ...t1, clients: ['claude-code', 'codex'] }
  const grown = await ask('send', { conversationId, text: 'Go on', client: 'team:t1' })
  assert.deepEqual(effectOf(grown.result.turnId).teamAccess, { 'claude-code': 'auto', codex: 'confirm' })
  finish(grown.result.turnId)

  // Another team, chosen; without the choice the conversation stays.
  assert.equal((await ask('send', { conversationId, text: 'Swap', client: 'team:t2' })).ok, false)
  const swapped = await ask('send', { conversationId, text: 'Swap', client: 'team:t2', leaveTeam: true })
  assert.equal(swapped.ok, true, JSON.stringify(swapped))
  assert.equal(effectOf(swapped.result.turnId).team, 't2')
  assert.equal(effectOf(swapped.result.turnId).client, 'codex')
  leading = { ...t2, working: true }

  // One agent waits for the tasks, and Ambio chat cannot continue another agent's conversation.
  finish(swapped.result.turnId)
  const early = await ask('send', { conversationId, text: 'Alone', client: 'claude-code', access: 'edits', leaveTeam: true })
  assert.equal(early.error.code, 'conflict')
  assert.match(early.error.message, /still working/)
  leading = t2
  assert.match((await ask('send', { conversationId, text: 'Alone', client: '@chat', leaveTeam: true })).error.message, /cannot continue/)
  const alone = await ask('send', { conversationId, text: 'Alone', client: 'claude-code', access: 'edits', leaveTeam: true })
  assert.equal(alone.ok, true, JSON.stringify(alone))
  assert.equal(effectOf(alone.result.turnId).leaveTeam, true)
  assert.equal(effectOf(alone.result.turnId).team, undefined)
  assert.equal(store.summary(conversationId).client, 'claude-code')

  // Queued to a team; by the time it is sent, another team leads.
  const queue = async (input, change) => {
    service.report({ kind: 'engine.started', conversationId, turnId: store.summary(conversationId).activeTurnId })
    const queued = await ask('queue', { conversationId, text: 'Next', ...input })
    assert.equal(queued.ok, true, JSON.stringify(queued))
    change()
    finish(store.summary(conversationId).activeTurnId)
    // Sent as the turn ended, or by hand here.
    await new Promise(resolve => setTimeout(resolve, 20))
    const { queueId } = queued.result
    if (store.summary(conversationId).status === 'idle') assert.equal((await ask('queue.send', { conversationId, queueId })).ok, true)
    return effectOf(store.summary(conversationId).activeTurnId)
  }
  leading = t1
  const moved = await queue({ client: 'team:t1' }, () => { leading = t2 })
  assert.deepEqual([moved.team, moved.client, moved.model], ['t2', 'codex', 'gpt'])
  // The team was left on the computer: the message does not bring it back.
  const left = await queue({ client: 'team:t2' }, () => { leading = undefined })
  assert.deepEqual([left.team, left.client], [undefined, 'codex'])
  // The person's own change of team is kept.
  leading = t1
  const chosen = await queue({ client: 'team:t2', leaveTeam: true }, () => {})
  assert.equal(chosen.team, 't2')
})

test('a phone makes a team: read from its draft, checked and saved by the computer, then offered', async t => {
  const saved = []
  const teams = {
    list: () => saved.map(team => ({ id: team.id, name: team.name, lead: team.lead[0], leadName: 'Claude Code', roles: team.roles.map(role => role.name), clients: [...new Set([team.lead[0].client, ...team.roles.map(role => role.candidates[0].client)])] })),
    session: () => undefined, stop: async () => {}, leads: () => [],
    save: team => {
      if (!team.name.trim()) throw new Error('Give the team a name.')
      const kept = { ...team, id: `team-${saved.length + 1}` }
      saved.push(kept)
      return teams.list().at(-1)
    },
  }
  const { remote, current } = setup(t, undefined, { teams })
  const draft = { name: 'Builders', lead: { client: 'claude-code', model: 'opus' }, roles: [{ name: 'Executor', member: { client: 'claude-code' } }, { name: 'Reviewer', member: { client: 'codex', model: 'gpt-5' } }], maxChildren: 2, isolation: 'worktree' }

  const made = await remote.run(phone, 'r1', 'team.save', { team: draft })
  assert.equal(made.ok, true, JSON.stringify(made))
  assert.equal(made.result.id, 'team-1')
  // Codex may run commands, beyond this phone's edits limit: saved, but not one it can start.
  assert.equal(made.result.startable, false)
  assert.deepEqual(saved[0].lead, [{ client: 'claude-code', model: 'opus' }])
  assert.deepEqual(saved[0].roles.map(role => [role.id, role.candidates]), [['executor', [{ client: 'claude-code' }]], ['reviewer', [{ client: 'codex', model: 'gpt-5' }]]])
  // A known role keeps the desktop's guidance for it.
  assert.match(saved[0].roles[1].purpose, /Reviews finished work/)
  assert.equal(saved[0].isolation, 'worktree')
  assert.equal(saved[0].maxChildren, 2)

  // What the computer refuses comes back as the reason.
  assert.equal((await remote.run(phone, 'r2', 'team.save', { team: { ...draft, name: ' ' } })).error.message, 'Give the team a name.')
  assert.equal((await remote.run(phone, 'r3', 'team.save', { team: { ...draft, lead: {} } })).error.code, 'invalid')
  // Making teams needs the converse grant.
  current.grants = { ...current.grants, converse: false }
  assert.equal((await remote.run(phone, 'r4', 'team.save', { team: draft })).error.code, 'forbidden')
})

test('a phone trusted with everything lists folders and adds projects; any other may not', async t => {
  const asked = []
  const addProjects = {
    folders: async path => { asked.push(['folders', path]); return { path: '/code', name: 'code', folders: [] } },
    open: async path => { asked.push(['open', path]); if (path === '/') throw new Error('Choose a folder inside this one.'); return { id: 'ws9', name: 'app' } },
    create: async (parent, name) => { asked.push(['create', parent, name]); return { id: 'ws10', name } },
  }
  const trusted = { ...DEFAULT_GRANTS, projects: ['ws1'], allProjects: true, ceiling: 'full' }
  const { remote, current } = setup(t, trusted, { addProjects })
  assert.equal((await remote.run(phone, 'a1', 'folders.list', {})).result.path, '/code')
  assert.equal((await remote.run(phone, 'a2', 'folders.list', { path: '' })).ok, true)
  assert.deepEqual((await remote.run(phone, 'a3', 'project.open', { path: '/code/app' })).result, { id: 'ws9', name: 'app' })
  assert.deepEqual((await remote.run(phone, 'a4', 'project.create', { parent: '/code', name: 'game' })).result, { id: 'ws10', name: 'game' })
  assert.deepEqual(asked, [['folders', undefined], ['folders', ''], ['open', '/code/app'], ['create', '/code', 'game']])
  assert.equal((await remote.run(phone, 'a5', 'project.open', { path: '/' })).error.message, 'Choose a folder inside this one.')
  assert.equal((await remote.run(phone, 'a6', 'project.create', { parent: '/code' })).error.code, 'invalid')
  asked.length = 0
  for (const less of [{ allProjects: undefined }, { ceiling: 'commands' }, { converse: false }]) {
    current.grants = { ...trusted, ...less }
    for (const op of ['folders.list', 'project.open', 'project.create']) {
      assert.equal((await remote.run(phone, 'b', op, { path: '/code', parent: '/code', name: 'x' })).error.code, 'forbidden', `${op} ${JSON.stringify(less)}`)
    }
  }
  assert.deepEqual(asked, [])
  assert.equal((await setup(t, trusted).remote.run(phone, 'c', 'folders.list', {})).error.code, 'unavailable')
})

test('a phone changes a saved team, and what it does not show stays as it was', async t => {
  let team = {
    id: 't1', name: 'Builders', leadInstructions: 'Plan first.', maxChildren: 3, isolation: 'shared', createdAt: 1, updatedAt: 5,
    lead: [{ client: 'claude-code', model: 'opus' }, { client: 'claude-code', model: 'sonnet' }],
    roles: [
      { id: 'executor', name: 'Executor', purpose: 'My own words.', candidates: [{ client: 'ambio-chat', connection: 'c1', model: 'm' }, { client: 'claude-code' }] },
      { id: 'reviewer', name: 'Reviewer', purpose: 'Check it.', candidates: [{ client: 'claude-code' }] },
    ],
  }
  let clients = ['claude-code']
  const teams = {
    list: () => [{ id: 't1', name: team.name, lead: team.lead[0], leadName: 'Claude Code', roles: [], clients }],
    get: id => (id === 't1' ? structuredClone(team) : undefined),
    session: () => undefined, stop: async () => {}, leads: () => [],
    save: next => { team = { ...next, createdAt: 1, updatedAt: 6 }; return teams.list()[0] },
  }
  const { remote, current } = setup(t, undefined, { teams })
  const { result: shown } = await remote.run(phone, 'e1', 'team.get', { teamId: 't1' })
  assert.deepEqual(shown, {
    id: 't1', updatedAt: 5, name: 'Builders', lead: { client: 'claude-code', model: 'opus' }, maxChildren: 3, isolation: 'shared',
    roles: [{ id: 'executor', name: 'Executor', member: { client: 'ambio-chat', model: 'm' } }, { id: 'reviewer', name: 'Reviewer', member: { client: 'claude-code' } }],
  })
  // Renamed, the lead now what its backup was, and the reviewer dropped.
  const change = { ...shown, name: 'Makers', lead: { client: 'claude-code', model: 'sonnet' }, roles: [shown.roles[0]] }
  assert.equal((await remote.run(phone, 'e2', 'team.save', { team: change })).ok, true)
  assert.equal(team.id, 't1')
  assert.equal(team.name, 'Makers')
  assert.equal(team.leadInstructions, 'Plan first.')
  assert.deepEqual(team.lead, [{ client: 'claude-code', model: 'sonnet' }])
  assert.deepEqual(team.roles, [{ id: 'executor', name: 'Executor', purpose: 'My own words.', candidates: [{ client: 'ambio-chat', model: 'm', connection: 'c1' }, { client: 'claude-code' }] }])

  // Changed since it was opened, gone, beyond this phone's limit, or without the grant: nothing is saved.
  assert.equal((await remote.run(phone, 'e3', 'team.save', { team: change })).error.code, 'conflict')
  // Conversations follow the change, so it brings in no agent beyond this phone's limit.
  assert.equal((await remote.run(phone, 'e3b', 'team.save', { team: { ...change, updatedAt: 6, lead: { client: 'codex' } } })).error.code, 'ceiling')
  assert.equal((await remote.run(phone, 'e4', 'team.get', { teamId: 'gone' })).error.code, 'not-found')
  assert.equal((await remote.run(phone, 'e5', 'team.save', { team: { ...change, id: 'gone' } })).error.code, 'not-found')
  clients = ['claude-code', 'codex']
  assert.equal((await remote.run(phone, 'e6', 'team.get', { teamId: 't1' })).error.code, 'not-found')
  assert.equal((await remote.run(phone, 'e7', 'team.save', { team: { ...change, updatedAt: 6 } })).error.code, 'not-found')
  current.grants = { ...current.grants, converse: false }
  assert.equal((await remote.run(phone, 'e8', 'team.get', { teamId: 't1' })).error.code, 'forbidden')
  assert.equal(team.updatedAt, 6)
})

test('a phone reads the to-do list a conversation shows, only in its own projects', async t => {
  const list = { items: [{ id: '1', text: 'Find it', state: 'active' }] }
  const { remote } = setup(t, undefined, { todos: (_workspaceId, conversationId) => (conversationId === 'thread' ? list : undefined) })
  assert.deepEqual((await remote.run(phone, 'd1', 'todo.list', { workspaceId: 'ws1', conversationId: 'thread' })).result, list)
  assert.equal((await remote.run(phone, 'd2', 'todo.list', { workspaceId: 'ws1', conversationId: 'other' })).result, null)
  assert.equal((await remote.run(phone, 'd3', 'todo.list', { workspaceId: 'ws2', conversationId: 'thread' })).ok, false)
})

test('a phone sees what an agent runs in the background and stops one task', async t => {
  const task = { id: 'b1', title: 'npm run dev', kind: 'command', state: 'running', stop: 'task', startedAt: 1 }
  const stopped = []
  const done = { ...task, id: 'b0', state: 'completed', endedAt: 2 }
  const tasks = {
    list: (workspaceId, conversationId, all) => (workspaceId === 'ws1' && conversationId === 'thread' ? all ? [done, task] : [task] : []),
    stop: async (...args) => { stopped.push(args) },
    output: async (_workspaceId, _conversationId, taskId) => (taskId === 'b1' ? 'ready on 5173' : ''),
  }
  const { remote, current } = setup(t, undefined, { tasks })
  const at = { workspaceId: 'ws1', conversationId: 'thread' }
  assert.deepEqual((await remote.run(phone, 'b1', 'task.list', at)).result, [task])
  // Ended ones too when asked, for the notes in the conversation; and what one printed.
  assert.deepEqual((await remote.run(phone, 'b1a', 'task.list', { ...at, all: true })).result, [done, task])
  assert.deepEqual((await remote.run(phone, 'b1b', 'task.output', { ...at, taskId: 'b1' })).result, { output: 'ready on 5173' })
  assert.equal((await remote.run(phone, 'b1c', 'task.output', { ...at, workspaceId: 'ws2', taskId: 'b1' })).ok, false)
  assert.equal((await remote.run(phone, 'b2', 'task.list', { ...at, workspaceId: 'ws2' })).ok, false)
  assert.equal((await remote.run(phone, 'b3', 'task.stop', { ...at, taskId: 'gone' })).error.code, 'not-found')
  assert.equal((await remote.run(phone, 'b4', 'task.stop', { ...at, taskId: 'b1' })).ok, true)
  // A phone that may only read cannot stop anything.
  current.grants = { ...current.grants, converse: false }
  assert.equal((await remote.run(phone, 'b5', 'task.stop', { ...at, taskId: 'b1' })).ok, false)
  assert.deepEqual(stopped, [['ws1', 'thread', 'b1']])
})

test('a phone reads its projects’ memory, and changes it only where it may edit files', async t => {
  const calls = []
  const record = (name, result) => (...args) => { calls.push([name, ...args]); return result }
  const note = { id: 'a.md', clientId: 'claude-code', title: 'A', text: 'one', hash: 'h1', updatedAt: 1 }
  const memory = {
    list: record('list', Promise.resolve({ clients: [], files: [] })), saved: record('saved', []), note: record('note', Promise.resolve(note)),
    file: record('file', Promise.resolve({ id: '~/.claude/CLAUDE.md', text: 'x', hash: 'h' })),
    save: record('save', Promise.resolve({ status: 'saved', note })), create: record('create', Promise.resolve(note)), remove: record('remove', Promise.resolve({ restore: 'token' })),
    undo: async () => { throw new Error('This note changed after the agent saved it.') }, saveFile: record('saveFile', Promise.resolve({ status: 'conflict', current: {} })),
  }
  const { remote, current } = setup(t, undefined, { memory })
  let n = 0
  const ask = (op, args) => remote.run(phone, `m${++n}`, op, { workspaceId: 'ws1', conversationId: 'c1', ...args })
  const reads = [['memory.list', { conversationId: 'c1' }], ['memory.saved', { conversationId: 'c1' }], ['memory.note', { clientId: 'claude-code', noteId: 'a.md' }], ['memory.file', { fileId: '~/.claude/CLAUDE.md' }]]
  const writes = [['memory.save', { clientId: 'claude-code', noteId: 'a.md', title: 'A', text: '', hash: 'h1' }], ['memory.create', { clientId: 'claude-code', title: 'B', text: 'two' }],
    ['memory.delete', { clientId: 'claude-code', noteId: 'a.md' }], ['memory.saveFile', { fileId: 'AGENTS.md', text: 'y', hash: 'h' }]]
  for (const [op, args] of [...reads, ...writes]) assert.equal((await ask(op, args)).ok, true, op)
  assert.deepEqual(calls.map(call => call[0]), ['list', 'saved', 'note', 'file', 'save', 'create', 'remove', 'saveFile'])
  assert.deepEqual(calls[4], ['save', 'ws1', 'claude-code', 'a.md', 'A', '', 'h1', 'c1'])
  // Each is about the checkout that conversation works in.
  assert.ok(calls.every(call => call.at(-1) === 'c1'))
  // Why an undo was refused reaches the phone.
  const undo = await ask('memory.undo', { run: 'r', noteId: 'a.md' })
  assert.match(undo.error.message, /changed after the agent saved it/)

  // Read only, or not allowed to converse: it still reads, and changes nothing.
  for (const [limits, code] of [[{ ceiling: 'read-only' }, 'ceiling'], [{ converse: false }, 'forbidden']]) {
    current.grants = { ...DEFAULT_GRANTS, projects: ['ws1'], ...limits }
    calls.length = 0
    for (const [op, args] of reads) assert.equal((await ask(op, args)).ok, true, op)
    for (const [op, args] of [...writes, ['memory.undo', { run: 'r', noteId: 'a.md' }]]) assert.equal((await ask(op, args)).error.code, code, op)
    assert.equal(calls.length, reads.length)
  }
  // Another project's memory is not this phone's to read.
  current.grants = { ...DEFAULT_GRANTS, projects: ['ws2'] }
  assert.equal((await ask('memory.list', {})).error.code, 'forbidden')
})

test('a list says which session started each one', async t => {
  const { remote, store, service } = setup(t, undefined, { startedBy: (workspaceId, id) => (workspaceId === 'ws1' && id !== parent ? parent : undefined) })
  let parent = ''
  parent = service.execute({ kind: 'desktop' }, 'r1', { op: 'send', effective: 'edits', ...sendArgs() }).result.conversationId
  const child = service.execute({ kind: 'desktop' }, 'r2', { op: 'send', effective: 'edits', ...sendArgs() }).result.conversationId
  const rows = remote.withUnread(phone, [store.summary(parent), store.summary(child)])
  assert.deepEqual(rows.map(row => row.parentId), [undefined, parent])
})
