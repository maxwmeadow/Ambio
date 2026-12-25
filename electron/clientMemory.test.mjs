import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  TurnMemory, claudeMemoryFolder, clientMemories, codexMemoryFolder, codexMemoryRefused, createNote, deleteNote, grokMemoryRefused, grokWorkspace, instructionFiles, readInstructionFile,
  readNote, restoreNote, saveInstructionFile, saveNote, undoTurnNote,
} from './clientMemory.ts'
import { ambioBlocks, clientMemoryState, noteDetail, indexHasProse, keepsAmbioBlocks, savedNoteLabel, withIndexLine } from '../src/shared/memory.ts'

function place(t, name = 'project') {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-memory-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, name)
  fs.mkdirSync(path.join(root, '.git'), { recursive: true })
  return { root, home, env: {} }
}
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const claude = (at, id = '') => path.join(claudeMemoryFolder(at), id)
const NOTE = '---\nname: stash\ndescription: "Do not stash"\nmetadata:\n  node_type: memory\n  type: feedback\n---\n\nMake a commit instead.\n'
const INDEX = '# Memory\n\n- [Git stash is shared](stash.md) — use commits\n- [Other](other.md) — more\n'

test('every worktree of a repository opens the memory of its main checkout', t => {
  const at = place(t)
  const worktree = path.join(at.home, 'elsewhere')
  fs.mkdirSync(path.join(at.root, '.git', 'worktrees', 'w'), { recursive: true })
  write(path.join(worktree, '.git'), `gitdir: ${path.join(at.root, '.git', 'worktrees', 'w')}\n`)
  const folder = claudeMemoryFolder(at)
  assert.equal(path.basename(path.dirname(folder)), at.root.replace(/[^a-zA-Z0-9]/g, '-'))
  assert.equal(claudeMemoryFolder({ ...at, root: worktree }), folder)
  assert.equal(claudeMemoryFolder({ ...at, env: { CLAUDE_CONFIG_DIR: path.join(at.home, 'other') } }), path.join(at.home, 'other', 'projects', path.basename(path.dirname(folder)), 'memory'))
  write(path.join(at.home, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/kept' }))
  assert.equal(claudeMemoryFolder(at), path.join(at.home, 'kept'))
})

test('an edit keeps what Claude Code wrote around a note and its line in the index', t => {
  const at = place(t)
  write(claude(at, 'stash.md'), NOTE); write(claude(at, 'MEMORY.md'), INDEX)
  assert.deepEqual(clientMemories(at, ['claude-code'], { codex: true, grok: true })[0].notes.map(note => note.title), ['Git stash is shared'])
  const note = readNote(at, 'claude-code', 'stash.md')
  assert.deepEqual([note.title, note.text], ['Git stash is shared', 'Make a commit instead.'])
  const saved = saveNote(at, 'claude-code', 'stash.md', 'Never [stash]', 'Commit.', note.hash)
  assert.equal(saved.note.title, 'Never [stash]')
  assert.equal(fs.readFileSync(claude(at, 'stash.md'), 'utf8'), NOTE.replace('Make a commit instead.', 'Commit.'))
  assert.equal(fs.readFileSync(claude(at, 'MEMORY.md'), 'utf8'), INDEX.replace('Git stash is shared', 'Never \\[stash\\]'))
  assert.equal(saveNote(at, 'claude-code', 'stash.md', 'Mine', 'Mine', note.hash).status, 'conflict')
  assert.equal(readNote(at, 'claude-code', 'stash.md').text, 'Commit.')
})

test('a new note is one Claude Code would have made, and a deleted one comes back whole', t => {
  const at = place(t)
  const made = createNote(at, 'claude-code', 'Ship on: Friday', 'Not before.')
  assert.equal(made.id, 'ship-on-friday.md')
  assert.equal(createNote(at, 'claude-code', 'Ship on Friday', 'x').id, 'ship-on-friday-2.md')
  assert.equal(readNote(at, 'claude-code', made.id).title, 'Ship on: Friday')
  const index = fs.readFileSync(claude(at, 'MEMORY.md'), 'utf8')
  const { restore } = deleteNote(at, 'claude-code', made.id)
  assert.equal(readNote(at, 'claude-code', made.id), null)
  assert.ok(!fs.readFileSync(claude(at, 'MEMORY.md'), 'utf8').includes('(ship-on-friday.md)'))
  restoreNote(restore)
  assert.equal(readNote(at, 'claude-code', made.id).text, 'Not before.')
  assert.deepEqual(fs.readFileSync(claude(at, 'MEMORY.md'), 'utf8').split('\n').sort(), index.split('\n').sort())
  assert.throws(() => restoreNote(restore))
  assert.throws(() => createNote(at, 'claude-code', '  ', 'x'))
})

test('a note is only ever a file of the client’s own folder', t => {
  const at = place(t)
  write(claude(at, 'stash.md'), NOTE)
  write(path.join(path.dirname(claude(at)), 'outside.md'), 'x')
  for (const id of ['../outside.md', path.join(path.dirname(claude(at)), 'outside.md'), 'stash.txt', '', '.hidden.md', '.git/x.md']) assert.throws(() => readNote(at, 'claude-code', id), id)
  assert.throws(() => readNote(at, 'grok', 'stash.md'))
})

test('an index that holds its own text is a note; one that only lists notes is not', () => {
  assert.equal(indexHasProse(INDEX), false)
  assert.equal(indexHasProse(`${INDEX}\nAlways run the linter.\n`), true)
  assert.equal(withIndexLine('- [A](a.md)\r\n', 'b.md', '- [B](b.md)'), '- [A](a.md)\r\n- [B](b.md)\r\n')
})

test('Codex’s own summaries are read only; notes added for it can be edited', t => {
  const at = place(t)
  assert.equal(path.basename(codexMemoryFolder(at)), 'memories_v2')
  const made = createNote(at, 'codex', 'Use pnpm', 'Not npm.')
  assert.match(made.id, /^extensions\/ad_hoc\/notes\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-use-pnpm\.md$/)
  write(path.join(codexMemoryFolder(at), 'memory_summary.md'), 'Learned.')
  const memory = clientMemories(at, ['codex', 'copilot-cli'], { codex: true, grok: true })
  assert.deepEqual(memory[0].notes.map(note => [note.title, !!note.readOnly]), [['Summary of past conversations', true], ['Use pnpm', false]])
  assert.deepEqual(memory.map(clientMemoryState), ['2 notes', 'Kept by GitHub'])
  assert.throws(() => saveNote(at, 'codex', 'memory_summary.md', 'a', 'b', readNote(at, 'codex', 'memory_summary.md').hash))
  assert.throws(() => deleteNote(at, 'codex', 'memory_summary.md'))
  assert.equal(saveNote(at, 'codex', made.id, 'Use bun', 'Not npm.', made.hash).note.title, 'Use bun')
  // What Codex wrote above a note's heading stays there.
  const own = 'extensions/ad_hoc/notes/2026-12-22T10-00-00-tests.md'
  write(path.join(codexMemoryFolder(at), own), '---\nsource: chat\n---\n\n# Tests\n\nRun make test.\n')
  const note = readNote(at, 'codex', own)
  assert.deepEqual([note.title, note.text], ['Tests', 'Run make test.'])
  saveNote(at, 'codex', own, 'Tests', 'Run make check.', note.hash)
  assert.equal(fs.readFileSync(path.join(codexMemoryFolder(at), own), 'utf8'), '---\nsource: chat\n---\n\n# Tests\n\nRun make check.\n')
  fs.mkdirSync(path.join(at.home, '.codex', 'memories'))
  assert.equal(path.basename(codexMemoryFolder(at)), 'memories')
})

test('memory turned off in Codex’s own config is respected', t => {
  const at = place(t)
  const config = path.join(at.home, '.codex', 'config.toml')
  assert.equal(codexMemoryRefused(at), false)
  for (const [text, refused] of [['[features]\nmemories = false # no\n', true], ['features.memories = false\n', true], ['features = { memories = false }\n', true],
    ['[features]\nmemories = true\n', false], ['[other]\nmemories = false\n', false], ['# [features]\n# memories = false\n', false]]) {
    write(config, text); assert.equal(codexMemoryRefused(at), refused, text)
  }
})

test('a turn reports the notes it wrote, and each can be put back until it changes again', t => {
  const at = place(t)
  write(claude(at, 'stash.md'), NOTE); write(claude(at, 'gone.md'), 'Old.\n'); write(claude(at, 'MEMORY.md'), `${INDEX}- [Gone](gone.md)\n`)
  const turn = new TurnMemory(at, 'claude-code')
  for (const id of ['MEMORY.md', 'new.md', 'stash.md', 'gone.md']) turn.editing(claude(at, id))
  turn.editing(path.join(at.root, 'README.md'))
  write(claude(at, 'new.md'), 'New.\n'); write(claude(at, 'stash.md'), NOTE.replace('Make', 'Always make')); fs.rmSync(claude(at, 'gone.md'))
  write(claude(at, 'theirs.md'), 'Another conversation.\n')
  write(claude(at, 'MEMORY.md'), `${INDEX}- [A new one](new.md)\n`)
  const { notes, kept } = turn.finish(() => false)
  assert.deepEqual(notes.map(note => [note.title, note.change]), [['A new one', 'added'], ['Git stash is shared', 'changed'], ['Gone', 'removed']])
  assert.equal(savedNoteLabel(notes[0], 'Claude Code'), 'Saved for Claude Code only')
  undoTurnNote('claude-code', 'new.md', kept); undoTurnNote('claude-code', 'gone.md', kept)
  assert.equal(fs.existsSync(claude(at, 'new.md')), false)
  assert.equal(fs.readFileSync(claude(at, 'MEMORY.md'), 'utf8'), `${INDEX}- [Gone](gone.md)\n`)
  write(claude(at, 'stash.md'), 'The person’s own.\n')
  assert.throws(() => undoTurnNote('claude-code', 'stash.md', kept), /changed again/)
  assert.equal(fs.readFileSync(claude(at, 'stash.md'), 'utf8'), 'The person’s own.\n')
})

test('a Codex turn counts only the notes its own steps name', t => {
  const at = place(t)
  const turn = new TurnMemory(at, 'codex')
  const mine = createNote(at, 'codex', 'Mine', 'x'), other = createNote(at, 'codex', 'Other', 'x')
  const { notes, kept } = turn.finish(name => mine.id.endsWith(name))
  assert.deepEqual(notes, [{ id: mine.id, title: 'Mine', change: 'added' }])
  undoTurnNote('codex', mine.id, kept)
  assert.equal(readNote(at, 'codex', mine.id), null)
  assert.ok(readNote(at, 'codex', other.id))
})

test('instruction files are listed for the clients that read them', async t => {
  const at = place(t)
  fs.rmSync(path.join(at.root, '.git'), { recursive: true })
  execFileSync('git', ['init', '-q', at.root])
  write(path.join(at.root, 'AGENTS.md'), 'Rules'); write(path.join(at.root, 'CLAUDE.md'), '@AGENTS.md\nand `@not.md`\n'); write(path.join(at.root, 'not.md'), 'x')
  write(path.join(at.root, 'mobile', 'AGENTS.md'), 'Phone'); write(path.join(at.root, '.gitignore'), 'node_modules\n')
  write(path.join(at.root, 'node_modules', 'x', 'AGENTS.md'), 'no')
  write(path.join(at.root, '.claude', 'rules', 'ambio-draw-first.md'), 'Ambio’s'); write(path.join(at.root, '.claude', 'rules', 'style.md'), 'Mine')
  write(path.join(at.home, '.claude', 'CLAUDE.md'), 'Everywhere')
  const files = await instructionFiles(at, at.root, ['claude-code', 'codex'], [path.join(at.root, 'AGENTS.md')])
  assert.deepEqual(files.map(file => [file.id, file.scope, file.readers, !!file.loaded, file.inProject]), [
    ['AGENTS.md', 'project', ['claude-code', 'codex'], true, true],
    ['CLAUDE.md', 'project', ['claude-code'], false, true],
    ['.claude/rules/style.md', 'project', ['claude-code'], false, true],
    ['mobile/AGENTS.md', 'folder', ['codex'], false, true],
    ['~/.claude/CLAUDE.md', 'user', ['claude-code'], false, false],
  ])
})

test('with no client on the computer the project still shows its own instruction files', async t => {
  const at = place(t)
  write(path.join(at.root, 'AGENTS.md'), 'Rules')
  write(path.join(at.home, '.claude', 'CLAUDE.md'), 'Everywhere')
  assert.deepEqual((await instructionFiles(at, at.root, [])).map(file => [file.id, file.readers]), [['AGENTS.md', []]])
})

test('what Ambio wrote in an instruction file stays as it is', async t => {
  const at = place(t)
  const block = '<!-- ambio:draw-first:v1 sha256=00 -->\nUse Ambio.\n<!-- /ambio:draw-first -->'
  write(path.join(at.root, 'AGENTS.md'), `Mine.\r\n\r\n${block.replace(/\n/g, '\r\n')}\r\n`)
  const [file] = await instructionFiles(at, at.root, ['codex'])
  const { text, hash } = readInstructionFile(file)
  assert.equal(ambioBlocks(text).length, 1)
  assert.throws(() => saveInstructionFile(file, text.replace('Use Ambio', 'Skip Ambio'), hash), /Ambio wrote/)
  assert.throws(() => saveInstructionFile(file, 'Mine.', hash), /Ambio wrote/)
  const saved = saveInstructionFile(file, text.replace(/\r\n/g, '\n').replace('Mine.', 'Yours.'), hash)
  assert.equal(saved.file.text, text.replace('Mine.', 'Yours.'))
  assert.equal(saveInstructionFile(file, text, hash).status, 'conflict')
  assert.equal(keepsAmbioBlocks('a', 'b'), true)
})

const remote = (at, url) => write(path.join(at.root, '.git', 'config'), `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://x.test/other/one.git\n[remote "origin"]\n\turl = ${url}\n`)

test('Grok Build’s folder for a project is the same for every clone and worktree', t => {
  const at = place(t, 'My Project')
  assert.match(grokWorkspace(at.root), /^my-project-[0-9a-f]{8}$/)
  const names = ['git@github.com:acme/widgets.git', 'https://github.com/acme/widgets', 'ssh://git@github.com/acme/widgets.git/'].map(url => { remote(at, url); return grokWorkspace(at.root) })
  assert.deepEqual(new Set(names.slice(0, 2)).size, 1)
  assert.match(names[0], /^widgets-[0-9a-f]{8}$/)
  const worktree = path.join(at.home, 'elsewhere')
  remote(at, 'git@github.com:acme/widgets.git')
  write(path.join(worktree, '.git'), `gitdir: ${path.join(at.root, '.git', 'worktrees', 'w')}\n`)
  assert.equal(grokWorkspace(worktree), names[0])
})

test('Grok Build’s topics are edited in place, and what it rewrites or keeps for other projects is not', t => {
  const at = place(t)
  remote(at, 'git@github.com:acme/widgets.git')
  const folder = path.join(at.home, '.grok', 'memory-v2'), own = `workspaces/${grokWorkspace(at.root)}`
  write(path.join(folder, own, 'MEMORY.md'), '# Workspace memory index\n'); write(path.join(folder, own, 'topics', 'testing.md'), '# Testing\n\nRun make check.\n')
  write(path.join(folder, own, 'observations', '_inbox', 'a.md'), '---\ntype: project\n---\n\n# Ports are fixed\n')
  write(path.join(folder, 'global', 'topics', 'style.md'), 'Tabs.\n'); write(path.join(folder, 'workspaces', 'other-00000000', 'topics', 'secret.md'), '# Other\n')
  const [memory] = clientMemories(at, ['grok'], { codex: true, grok: true })
  assert.equal(clientMemoryState(memory), '3 notes')
  assert.deepEqual(memory.notes.map(note => [note.title, !!note.readOnly, !!note.everyProject]).sort(), [['Ports are fixed', true, false], ['Style', false, true], ['Testing', false, false]])
  assert.match(noteDetail(memory.notes.find(note => note.everyProject)), /^All projects, just now$/)
  const note = readNote(at, 'grok', `${own}/topics/testing.md`)
  assert.equal(saveNote(at, 'grok', note.id, 'Tests', 'Run make test.', note.hash).status, 'saved')
  assert.equal(fs.readFileSync(path.join(folder, note.id), 'utf8'), '# Tests\n\nRun make test.\n')
  assert.throws(() => readNote(at, 'grok', 'workspaces/other-00000000/topics/secret.md'), /not a note/)
  assert.throws(() => readNote(at, 'grok', `${own}/MEMORY.md`), /not a note/)
  assert.throws(() => deleteNote(at, 'grok', `${own}/observations/_inbox/a.md`), /writes this note itself/)
  assert.equal(createNote(at, 'grok', 'Ship on Friday', 'Not before.').id, `${own}/topics/ship-on-friday.md`)
})

test('Grok Build’s earlier memory is one file for the project and one for all of them', t => {
  const at = place(t)
  const folder = path.join(at.home, '.grok', 'memory'), own = grokWorkspace(at.root)
  write(path.join(folder, 'MEMORY.md'), '## Preferences\n\n- Tabs\n'); write(path.join(folder, own, 'sessions', '2026-12-01-fix-login-abcd1234.md'), 'Log.\n')
  write(path.join(folder, 'other-00000000', 'MEMORY.md'), 'Not this project’s.\n')
  assert.deepEqual(clientMemories(at, ['grok'], { codex: true, grok: true })[0].notes.map(note => note.title).sort(), ['Fix login', 'For all your projects'])
  const made = createNote(at, 'grok', 'Testing', 'Run make check.')
  createNote(at, 'grok', 'Ports', '7743')
  assert.equal(made.id, `${own}/MEMORY.md`); assert.equal(made.fixedTitle, true)
  assert.equal(fs.readFileSync(path.join(folder, own, 'MEMORY.md'), 'utf8'), '## Testing\n\nRun make check.\n\n## Ports\n\n7743\n')
  assert.throws(() => readNote(at, 'grok', 'other-00000000/MEMORY.md'), /not a note/)
})

test('memory turned off in Grok Build’s own config or environment is respected', t => {
  const at = place(t), config = path.join(at.home, '.grok', 'config.toml')
  assert.equal(grokMemoryRefused(at), false)
  for (const [text, refused] of [['[memory]\nenabled = false\n', true], ['[memory]\nenabled = true\n', false], ['memory = { enabled = false }\n', true], ['[memory.dream]\nenabled = false\n', false],
    ['[memory]\nenabled = false\n[memory_v2]\nenabled = true\n', false]]) { write(config, text); assert.equal(grokMemoryRefused(at), refused, text) }
  assert.equal(grokMemoryRefused({ ...at, env: { GROK_MEMORY: '0' } }), true)
})

test('Muse Code’s project notes keep their index in step, and a turn’s note can be undone', t => {
  const at = place(t)
  const folder = path.join(at.root, '.agents', 'memory')
  write(path.join(folder, 'testing.md'), 'Run make check.\n'); write(path.join(folder, 'MEMORY.md'), '- [How to test](testing.md)\n')
  const [memory] = clientMemories(at, ['muse'], { codex: true, grok: true })
  assert.equal(clientMemoryState(memory), '1 note in the project')
  assert.equal(memory.notes[0].title, 'How to test')
  const turn = new TurnMemory(at, 'muse')
  write(path.join(folder, 'ports.md'), '# Ports\n\n7743\n'); write(path.join(folder, 'theirs.md'), '# Theirs\n'); write(path.join(folder, 'MEMORY.md'), '- [How to test](testing.md)\n- [Ports](ports.md)\n')
  const { notes, kept } = turn.finish(name => name === 'ports.md')
  assert.deepEqual(notes, [{ id: 'ports.md', title: 'Ports', change: 'added' }])
  undoTurnNote('muse', 'ports.md', kept)
  assert.equal(fs.readFileSync(path.join(folder, 'MEMORY.md'), 'utf8'), '- [How to test](testing.md)\n')
  const note = readNote(at, 'muse', 'testing.md')
  assert.equal(saveNote(at, 'muse', 'testing.md', 'How to test', 'Run make test.', note.hash).status, 'saved')
  assert.equal(fs.readFileSync(path.join(folder, 'testing.md'), 'utf8'), 'Run make test.\n')
})

test('memory a client keeps in its own service is a link that names the service', t => {
  const rows = clientMemories(place(t), ['copilot-cli', 'devin-cli', 'cursor-cli', 'antigravity-cli'], { codex: true, grok: true })
  assert.deepEqual(rows.map(row => [row.clientId, clientMemoryState(row)]), [['copilot-cli', 'Kept by GitHub'], ['devin-cli', 'Kept by Devin']])
  assert.ok(rows.every(row => row.url.startsWith('https://')))
})

test('every client is listed beside the instruction files it reads', async t => {
  const at = place(t)
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.cursor/rules/style.mdc', '.cursor/rules/ambio-draw-first.mdc', '.windsurf/rules/a.md']) write(path.join(at.root, file), 'x')
  write(path.join(at.home, '.gemini', 'config', 'rules', 'mine.md'), 'x'); write(path.join(at.home, '.gemini', 'config', 'AGENTS.md'), 'x'); write(path.join(at.home, '.grok', 'rules', 'mine.md'), 'x')
  const all = ['claude-code', 'copilot-cli', 'codex', 'grok', 'muse', 'cursor-cli', 'devin-cli', 'antigravity-cli', '@chat']
  const readers = async () => Object.fromEntries((await instructionFiles(at, at.root, all)).map(file => [file.id, file.readers]))
  let files = await readers()
  assert.deepEqual(files['AGENTS.md'], all.filter(id => id !== 'claude-code'))
  assert.deepEqual(files['CLAUDE.md'], ['claude-code', 'copilot-cli', 'grok', 'cursor-cli', 'devin-cli'])
  assert.deepEqual(files['.cursor/rules/style.mdc'], ['grok', 'cursor-cli', 'devin-cli'])
  assert.equal(files['.cursor/rules/ambio-draw-first.mdc'], undefined)
  assert.deepEqual(files['.windsurf/rules/a.md'], ['devin-cli'])
  assert.deepEqual([files['~/.gemini/config/rules/mine.md'], files['~/.grok/rules/mine.md']], [['antigravity-cli'], ['grok']])
  // Where Antigravity's /learn saves what holds in every project.
  assert.deepEqual(files['~/.gemini/config/AGENTS.md'], ['antigravity-cli'])
  // Muse Code and Ambio chat read CLAUDE.md only where there is no AGENTS.md.
  fs.rmSync(path.join(at.root, 'AGENTS.md')); files = await readers()
  assert.ok(files['CLAUDE.md'].includes('muse') && files['CLAUDE.md'].includes('@chat'))
})
