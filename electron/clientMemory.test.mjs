import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  TurnMemory, claudeMemoryFolder, clientMemories, codexMemoryFolder, codexMemoryRefused, createNote, deleteNote, instructionFiles, readInstructionFile,
  readNote, restoreNote, saveInstructionFile, saveNote, undoTurnNote,
} from './clientMemory.ts'
import { ambioBlocks, clientMemoryState, indexHasProse, keepsAmbioBlocks, savedNoteLabel, withIndexLine } from '../src/shared/memory.ts'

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
  assert.deepEqual(clientMemories(at, ['claude-code'], true)[0].notes.map(note => note.title), ['Git stash is shared'])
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
  const memory = clientMemories(at, ['codex', 'copilot-cli'], true)
  assert.deepEqual(memory[0].notes.map(note => [note.title, !!note.readOnly]), [['Summary of past conversations', true], ['Use pnpm', false]])
  assert.deepEqual(memory.map(clientMemoryState), ['2 notes', 'Kept by GitHub'])
  assert.throws(() => saveNote(at, 'codex', 'memory_summary.md', 'a', 'b', readNote(at, 'codex', 'memory_summary.md').hash))
  assert.throws(() => deleteNote(at, 'codex', 'memory_summary.md'))
  assert.equal(saveNote(at, 'codex', made.id, 'Use bun', 'Not npm.', made.hash).note.title, 'Use bun')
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
