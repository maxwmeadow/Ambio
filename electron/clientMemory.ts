import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { blake3Short } from './blake3.ts'
import { CHAT_DELIVERY } from '../src/shared/agentDelivery.ts'
import { MAX_EDITOR_FILE_BYTES, editorPathKey } from '../src/shared/editorFiles.ts'
import {
  MAX_NOTE_TEXT, MAX_NOTE_TITLE, frontmatterValue, indexHasProse, indexLine, indexTitles, keepsAmbioBlocks, noteSlug, splitFrontmatter,
  titleFromFile, titledIndexLine, withIndexLine, type ClientMemory, type InstructionFile, type InstructionFileText, type InstructionSaveResult,
  type MemoryNote, type MemoryNoteText, type MemorySaveResult, type SavedNote,
} from '../src/shared/memory.ts'

/**
 * What each client remembers, read and written where that client keeps it.
 * Ambio adds no store of its own: a note made here is the client's note.
 */
export interface MemoryPlace {
  /** The checkout the conversation works in. */
  root: string
  home: string
  env: NodeJS.ProcessEnv
}

const INDEX = 'MEMORY.md'
const CODEX_NOTES = 'extensions/ad_hoc/notes'
/** What Codex writes for itself from past conversations. It rewrites both. */
const CODEX_LEARNED: Array<[string, string]> = [['memory_summary.md', 'Summary of past conversations'], [INDEX, 'Details from past conversations']]
export const COPILOT_MEMORY_URL = 'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/copilot-memory'
export const DEVIN_MEMORY_URL = 'https://app.devin.ai/customize?tab=memory'
const MAX_NOTES = 1000

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const readText = (path: string): string | null => {
  try { return fs.statSync(path).size > MAX_EDITOR_FILE_BYTES ? null : fs.readFileSync(path, 'utf8') } catch { return null }
}
/** In one step, so a client never reads half a note. */
function writeText(path: string, text: string): void {
  fs.mkdirSync(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.tmp`)
  const mode = fs.statSync(path, { throwIfNoEntry: false })?.mode ?? 0o600
  try { fs.writeFileSync(temporary, text, { mode }); fs.renameSync(temporary, path) }
  catch (error) { fs.rmSync(temporary, { force: true }); throw error }
}
const real = (path: string) => { try { return fs.realpathSync.native(path) } catch { return resolve(path) } }
const inside = (folder: string, path: string) => {
  const from = relative(folder, path)
  return !!from && from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)
}
const slashed = (path: string) => path.replace(/\\/g, '/')
const expand = (path: string, home: string) => path === '~' || /^~[\\/]/.test(path) ? join(home, path.slice(1)) : path

/** The repository's main checkout: Claude Code gives every worktree of it one memory. */
export function mainCheckout(root: string): string {
  for (let at = real(root); ; at = dirname(at)) {
    const git = join(at, '.git')
    const stat = fs.statSync(git, { throwIfNoEntry: false })
    if (stat?.isDirectory()) return at
    if (stat) {
      const folder = /^gitdir:\s*(.+?)\s*$/m.exec(readText(git) ?? '')?.[1]
      const worktree = folder && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(resolve(at, folder))
      return worktree ? real(worktree[1]) : at
    }
    if (dirname(at) === at) return real(root)
  }
}

const claudeHome = ({ env, home }: MemoryPlace) => env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude')
export const codexHome = ({ env, home }: Pick<MemoryPlace, 'env' | 'home'>) => env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex')

function claudeSettings(place: MemoryPlace): Array<Record<string, unknown>> {
  return [join(place.root, '.claude', 'settings.local.json'), join(claudeHome(place), 'settings.json')].flatMap(path => {
    try { const value = JSON.parse(readText(path) ?? ''); return value && typeof value === 'object' ? [value] : [] } catch { return [] }
  })
}

export function claudeMemoryFolder(place: MemoryPlace): string {
  const moved = claudeSettings(place).map(settings => settings.autoMemoryDirectory).find(value => typeof value === 'string' && value) as string | undefined
  if (moved && isAbsolute(expand(moved, place.home))) return resolve(expand(moved, place.home))
  const projects = join(claudeHome(place), 'projects')
  const name = mainCheckout(place.root).replace(/[^a-zA-Z0-9]/g, '-')
  if (name.length <= 200) return join(projects, name, 'memory')
  // Claude Code shortens a long name and ends it with a checksum of its own.
  const start = `${name.slice(0, 200)}-`
  try { return join(projects, fs.readdirSync(projects).find(entry => entry.startsWith(start)) ?? name.slice(0, 200), 'memory') } catch { return join(projects, name.slice(0, 200), 'memory') }
}

function claudeMemoryOn(place: MemoryPlace): boolean {
  if (/^(1|true|yes|on)$/i.test(place.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? '')) return false
  return claudeSettings(place).map(settings => settings.autoMemoryEnabled).find(value => typeof value === 'boolean') !== false
}

export function codexMemoryFolder(place: Pick<MemoryPlace, 'env' | 'home'>): string {
  const older = join(codexHome(place), 'memories')
  return fs.existsSync(older) ? older : join(codexHome(place), 'memories_v2')
}

/** The person turned Codex's memory off in its own config; Ambio leaves it off unless they switch it on here. */
export function codexMemoryRefused(place: Pick<MemoryPlace, 'env' | 'home'>): boolean {
  return tomlSwitch(readText(join(codexHome(place), 'config.toml')) ?? '', 'features', 'memories') === false
}

/** A true or false in a TOML file, written in any of the ways the format allows. */
function tomlSwitch(source: string, name: string, key: string): boolean | undefined {
  let table = ''
  for (const line of source.split(/\r?\n/)) {
    const header = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line)
    if (header) { table = header[1]; continue }
    const value = table === name ? new RegExp(`^\\s*"?${key}"?\\s*=\\s*(true|false)\\b`).exec(line)
      : table ? null : new RegExp(`^\\s*${name}\\s*(?:\\.\\s*${key}|=\\s*\\{(?:.*[\\s,])?${key})\\s*=\\s*(true|false)\\b`).exec(line)
    if (value) return value[1] === 'true'
  }
}

export const grokHome = ({ env, home }: Pick<MemoryPlace, 'env' | 'home'>) => env.GROK_HOME ? resolve(env.GROK_HOME) : join(home, '.grok')
const grokSwitch = (place: Pick<MemoryPlace, 'env' | 'home'>, table: string) => tomlSwitch(readText(join(grokHome(place), 'config.toml')) ?? '', table, 'enabled')

/** The person turned Grok's memory off in its own config or environment. */
export function grokMemoryRefused(place: Pick<MemoryPlace, 'env' | 'home'>): boolean {
  if (/^(0|false|no|off)$/i.test(place.env.GROK_MEMORY ?? '')) return true
  return grokSwitch(place, 'memory') === false && grokSwitch(place, 'memory_v2') !== true
}

/** The checkout's own folder, and the config every worktree of it shares. */
function repository(root: string): { top: string; config: string } | null {
  for (let at = real(root); ; at = dirname(at)) {
    if (fs.existsSync(join(at, '.git'))) return { top: at, config: readText(join(mainCheckout(at), '.git', 'config')) ?? '' }
    if (dirname(at) === at) return null
  }
}

/** The owner and name in a remote's address, as Grok Build reads them. */
function repositoryName(url: string): string | null {
  const colon = url.indexOf(':')
  if (colon < 0) return null
  const host = url.slice(0, colon)
  const path = host.includes('@') && !host.includes('/') ? url.slice(colon + 1) : /^[^/]*\/(.*)$/.exec(url.split('//')[1] ?? '')?.[1]
  const name = path?.replace(/(?:\.git)+$/, '').replace(/\/+$/, '').replace(/^\/+/, '')
  return name?.includes('/') ? name : null
}

/** What Grok Build calls this project's folder: every clone and worktree of a repository has one. */
export function grokWorkspace(root: string): string {
  let remote = ''
  const url = repository(root)?.config.split(/\r?\n/).map(line => {
    const header = /^\s*\[\s*(.+?)\s*\]/.exec(line)
    if (header) remote = header[1]
    return remote === 'remote "origin"' ? /^\s*url\s*=\s*"?(.+?)"?\s*$/.exec(line)?.[1] : undefined
  }).find(Boolean)
  const name = url ? repositoryName(url) : null
  const from = name ?? real(root)
  const slug = (name ? name.split('/').pop()! : basename(from)).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '')
  return `${slug || 'workspace'}-${blake3Short(from).slice(0, 8)}`
}

function markdownFiles(folder: string, under = ''): string[] {
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(join(folder, under), { withFileTypes: true }) } catch { return [] }
  return entries.flatMap(entry => {
    const id = under ? `${under}/${entry.name}` : entry.name
    if (entry.name.startsWith('.')) return []
    if (entry.isDirectory()) return under.split('/').length > 3 ? [] : markdownFiles(folder, id)
    return entry.isFile() && /\.md$/i.test(entry.name) ? [id] : []
  }).slice(0, MAX_NOTES)
}

/** A Codex note's title is its heading; the rest is its text. */
function headed(source: string): { title: string; text: string } | null {
  const match = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/.exec(source)
  return match ? { title: match[1], text: source.slice(match[0].length).trim() } : null
}

interface Store {
  folder: string
  list(): MemoryNote[]
  parse(id: string, source: string): { title: string; text: string }
  /** The file for this title and text, over the file there now. */
  compose(source: string | null, title: string, text: string, id: string): string
  newId(title: string): string
  readOnly(id: string): boolean
  /** Notes elsewhere in the folder belong to other projects. */
  holds?(id: string): boolean
  /** A new note goes into this file, after what is there. */
  appends?(source: string, title: string, text: string): string
  indexed: boolean
}

const updatedAt = (path: string) => fs.statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0

function claudeStore(place: MemoryPlace): Store {
  const folder = claudeMemoryFolder(place)
  const index = () => readText(join(folder, INDEX)) ?? ''
  const titleOf = (id: string, source: string, titles: Map<string, string>) =>
    titles.get(id) || (id === INDEX ? 'Kept in the index' : '') || frontmatterValue(splitFrontmatter(source).head, 'title') || titleFromFile(id)
  return {
    folder, indexed: true,
    readOnly: () => false,
    list: () => {
      const all = index(), titles = indexTitles(all)
      return markdownFiles(folder).filter(id => id !== INDEX || indexHasProse(all)).map(id => {
        const path = join(folder, id)
        return { id, title: titleOf(id, titles.has(id) ? '' : readText(path) ?? '', titles), updatedAt: updatedAt(path) }
      })
    },
    parse: (id, source) => ({ title: titleOf(id, source, indexTitles(index())), text: id === INDEX ? source : splitFrontmatter(source).body.replace(/^(?:\r?\n)+/, '').trimEnd() }),
    compose: (source, title, text, id) => {
      if (id === INDEX) return text
      if (source === null) return `---\nname: ${id.replace(/\.md$/, '')}\ndescription: ${JSON.stringify(title)}\n---\n\n${text}\n`
      const { head } = splitFrontmatter(source)
      const eol = source.includes('\r\n') ? '\r\n' : '\n'
      return `${head}${head ? eol : ''}${text.replace(/\r?\n/g, eol)}${eol}`
    },
    newId: title => {
      const slug = noteSlug(title)
      for (let n = 1; ; n++) { const id = `${slug}${n > 1 ? `-${n}` : ''}.md`; if (id.toLowerCase() !== 'memory.md' && !fs.existsSync(join(folder, id))) return id }
    },
  }
}

function codexStore(place: MemoryPlace): Store {
  const folder = codexMemoryFolder(place)
  const learned = new Map(CODEX_LEARNED)
  const own = (id: string) => id.startsWith(`${CODEX_NOTES}/`)
  const parse = (id: string, source: string) => learned.has(id) ? { title: learned.get(id)!, text: source.trimEnd() }
    : headed(splitFrontmatter(source).body) ?? { title: titleFromFile(id), text: splitFrontmatter(source).body.trim() }
  return {
    folder, indexed: false, parse,
    readOnly: id => !own(id),
    list: () => [
      ...CODEX_LEARNED.map(([id]) => id).filter(id => (readText(join(folder, id)) ?? '').trim()),
      ...markdownFiles(folder, CODEX_NOTES),
    ].map(id => ({ id, title: parse(id, readText(join(folder, id)) ?? '').title, updatedAt: updatedAt(join(folder, id)), ...(own(id) ? {} : { readOnly: true }) })),
    compose: (source, title, text, id) => composeHeaded(source, title, text, titleFromFile(id)),
    newId: title => {
      // The name Codex requires of a note added for it.
      const at = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
      for (let n = 1; ; n++) { const id = `${CODEX_NOTES}/${at}-${noteSlug(title)}${n > 1 ? `-${n}` : ''}.md`; if (!fs.existsSync(join(folder, id))) return id }
    },
  }
}

/** A name no note in the folder has yet. */
function freeId(folder: string, under: string, title: string): string {
  const slug = noteSlug(title)
  for (let n = 1; ; n++) { const id = `${under}${slug}${n > 1 ? `-${n}` : ''}.md`; if (basename(id).toLowerCase() !== 'memory.md' && !fs.existsSync(join(folder, id))) return id }
}

/** A note whose title is its heading, with whatever frontmatter the client wrote kept. */
function composeHeaded(source: string | null, title: string, text: string, untitled: string): string {
  const { head, body } = splitFrontmatter(source ?? '')
  const eol = source?.includes('\r\n') ? '\r\n' : '\n'
  const heading = source !== null && !headed(body) && title === untitled ? '' : `# ${title}${eol}${eol}`
  return `${head}${head ? eol : ''}${heading}${text.replace(/\r?\n/g, eol)}${eol}`
}

function grokStore(place: MemoryPlace): Store {
  const root = grokHome(place), workspace = grokWorkspace(place.root)
  // Grok Build moved to topics; a server setting can choose them too, and then only the folder shows it.
  const topics = grokSwitch(place, 'memory_v2') ?? fs.existsSync(join(root, 'memory-v2'))
  const parse = (id: string, source: string) => {
    const body = splitFrontmatter(source).body
    return headed(body) ?? { title: titleFromFile(id), text: body.trim() }
  }
  const listed = (folder: string, ids: string[], store: Pick<Store, 'parse' | 'readOnly'>, everywhere: string) => ids.map(id => ({
    id, title: store.parse(id, readText(join(folder, id)) ?? '').title, updatedAt: updatedAt(join(folder, id)),
    ...(store.readOnly(id) ? { readOnly: true } : {}), ...(id.startsWith(everywhere) ? { everyProject: true } : {}),
  }))
  if (topics) {
    const folder = join(root, 'memory-v2'), own = `workspaces/${workspace}/`
    const parts = ['global/', own].flatMap(scope => [`${scope}topics/`, `${scope}observations/_inbox/`])
    const readOnly = (id: string) => id.includes('/observations/')
    const flat = (under: string) => markdownFiles(folder, under.slice(0, -1)).filter(id => !id.slice(under.length).includes('/'))
    return {
      folder, indexed: false, parse, readOnly,
      holds: id => parts.some(part => slashed(id).startsWith(part)),
      list: () => listed(folder, parts.flatMap(flat), { parse, readOnly }, 'global/'),
      compose: (source, title, text, id) => composeHeaded(source, title, text, titleFromFile(id)),
      newId: title => freeId(folder, `${own}topics/`, title),
    }
  }
  const folder = join(root, 'memory'), own = `${workspace}/${INDEX}`, sessions = `${workspace}/sessions`
  // One file for this project and one for all of them, each with a heading per subject.
  const titled = (id: string, source: string) => id === INDEX ? { title: 'For all your projects', text: source.trimEnd() }
    : id === own ? { title: 'For this project', text: source.trimEnd() }
      : { title: titleFromFile(id.replace(/\/(\d{4}-\d{2}-\d{2})-(.+)-[^-]+\.md$/, '/$2.md')), text: splitFrontmatter(source).body.trim() }
  const readOnly = (id: string) => id !== INDEX && id !== own
  return {
    folder, indexed: false, parse: titled, readOnly,
    holds: id => id === INDEX || id === own || slashed(id).startsWith(`${sessions}/`),
    list: () => listed(folder, [...[INDEX, own].filter(id => (readText(join(folder, id)) ?? '').trim()), ...markdownFiles(folder, sessions)], { parse: titled, readOnly }, INDEX),
    compose: (_source, _title, text) => `${text}\n`,
    newId: () => own,
    appends: (source, title, text) => `${source.trimEnd()}${source.trim() ? '\n\n' : ''}## ${title}\n\n${text}\n`,
  }
}

/** The notes Muse Code keeps in the repository. It does not say where its private ones are. */
function museStore(place: MemoryPlace): Store {
  const folder = join(repository(place.root)?.top ?? real(place.root), '.agents', 'memory')
  const index = () => readText(join(folder, INDEX)) ?? ''
  const untitled = (id: string) => indexTitles(index()).get(id) || titleFromFile(id)
  const parse = (id: string, source: string) => {
    if (id === INDEX) return { title: 'Kept in the index', text: source.trimEnd() }
    const body = splitFrontmatter(source).body
    return headed(body) ?? { title: untitled(id), text: body.trim() }
  }
  return {
    folder, indexed: true, parse, readOnly: () => false,
    list: () => markdownFiles(folder).filter(id => id !== INDEX || indexHasProse(index()))
      .map(id => ({ id, title: parse(id, readText(join(folder, id)) ?? '').title, updatedAt: updatedAt(join(folder, id)) })),
    compose: (source, title, text, id) => id === INDEX ? `${text}\n` : composeHeaded(source, title, text, untitled(id)),
    newId: title => freeId(folder, '', title),
  }
}

function store(place: MemoryPlace, clientId: string): Store {
  if (clientId === 'claude-code') return claudeStore(place)
  if (clientId === 'codex') return codexStore(place)
  if (clientId === 'grok') return grokStore(place)
  if (clientId === 'muse') return museStore(place)
  throw new Error('Ambio cannot open this client’s memory.')
}

/** Only a note's own file, and never through a link out of the folder. */
function notePath(from: Store, id: string): string {
  const path = resolve(from.folder, id)
  if (typeof id !== 'string' || !/\.md$/i.test(id) || id.includes('\0') || id.split(/[\\/]/).some(part => part.startsWith('.')) || !inside(from.folder, path) || from.holds?.(slashed(relative(from.folder, path))) === false) throw new Error('That is not a note.')
  if (fs.existsSync(path) && (!inside(real(from.folder), real(path)) || fs.lstatSync(path).isSymbolicLink())) throw new Error('That is not a note.')
  return path
}

function checked(title: unknown, text: unknown): { title: string; text: string } {
  const named = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
  if (!named || named.length > MAX_NOTE_TITLE) throw new Error(`Give the note a title of up to ${MAX_NOTE_TITLE} characters.`)
  if (typeof text !== 'string' || text.length > MAX_NOTE_TEXT || text.includes('\0')) throw new Error('That note is too long.')
  return { title: named, text: text.trimEnd() }
}

export function clientMemories(place: MemoryPlace, installed: readonly string[], on: { codex: boolean; grok: boolean }): ClientMemory[] {
  const recent = (notes: MemoryNote[]) => notes.sort((a, b) => Number(!!b.readOnly) - Number(!!a.readOnly) || b.updatedAt - a.updatedAt)
  const has = (id: string) => installed.includes(id)
  return [
    ...(has('claude-code') ? [{ clientId: 'claude-code', state: claudeMemoryOn(place) ? 'on' as const : 'off' as const, notes: recent(claudeStore(place).list()) }] : []),
    ...(has('codex') ? [{ clientId: 'codex', state: on.codex ? 'on' as const : 'off' as const, canSwitch: true, everyProject: true, notes: recent(codexStore(place).list()) }] : []),
    ...(has('copilot-cli') ? [{ clientId: 'copilot-cli', state: 'elsewhere' as const, keeper: 'GitHub', url: COPILOT_MEMORY_URL, notes: [] }] : []),
    ...(has('grok') ? [{ clientId: 'grok', state: on.grok ? 'on' as const : 'off' as const, canSwitch: true, notes: recent(grokStore(place).list()) }] : []),
    ...(has('muse') ? [{ clientId: 'muse', state: 'on' as const, inProject: true, notes: recent(museStore(place).list()) }] : []),
    ...(has('devin-cli') ? [{ clientId: 'devin-cli', state: 'elsewhere' as const, keeper: 'Devin', url: DEVIN_MEMORY_URL, notes: [] }] : []),
  ]
}

export function readNote(place: MemoryPlace, clientId: string, id: string): MemoryNoteText | null {
  const from = store(place, clientId)
  const path = notePath(from, id)
  const source = readText(path)
  if (source === null) return null
  return { clientId, id, ...from.parse(id, source), hash: digest(source), updatedAt: updatedAt(path), ...(from.readOnly(id) ? { readOnly: true } : {}), ...(basename(id) === INDEX ? { fixedTitle: true } : {}) }
}

function setIndexLine(from: Store, id: string, line: (index: string) => string | null): void {
  if (!from.indexed || id === INDEX) return
  const path = join(from.folder, INDEX)
  const index = readText(path)
  if (index === null && fs.existsSync(path)) throw new Error('The memory index is too large to edit here.')
  const next = withIndexLine(index ?? '', id, line(index ?? ''))
  if (next !== (index ?? '')) writeText(path, next)
}

export function createNote(place: MemoryPlace, clientId: string, title: string, text: string): MemoryNoteText {
  const from = store(place, clientId)
  const note = checked(title, text)
  const id = from.newId(note.title)
  const path = notePath(from, id)
  const there = from.appends ? readText(path) : null
  if (from.appends && there === null && fs.existsSync(path)) throw new Error('That note is too large to add to here.')
  writeText(path, from.appends ? from.appends(there ?? '', note.title, note.text) : from.compose(null, note.title, note.text, id))
  setIndexLine(from, id, index => titledIndexLine(index, id, note.title))
  return readNote(place, clientId, id)!
}

export function saveNote(place: MemoryPlace, clientId: string, id: string, title: string, text: string, baseHash: string): MemorySaveResult {
  const from = store(place, clientId)
  const path = notePath(from, id)
  if (from.readOnly(id)) throw new Error('This client writes this note itself.')
  const note = checked(title, text)
  const source = readText(path)
  if (source === null || digest(source) !== baseHash) return { status: 'conflict', current: readNote(place, clientId, id) }
  const was = from.parse(id, source)
  writeText(path, from.compose(source, note.title, note.text, id))
  if (note.title !== was.title) setIndexLine(from, id, index => titledIndexLine(index, id, note.title))
  return { status: 'saved', note: readNote(place, clientId, id)! }
}

/** What a deleted note was, kept until it is put back or Ambio closes. */
const deleted = new Map<string, { path: string; source: string; line: string | null; from: Store; id: string }>()

export function deleteNote(place: MemoryPlace, clientId: string, id: string): { restore: string } {
  const from = store(place, clientId)
  const path = notePath(from, id)
  if (from.readOnly(id)) throw new Error('This client writes this note itself.')
  const source = readText(path)
  if (source === null) throw new Error('That note is already gone.')
  const line = from.indexed ? indexLine(readText(join(from.folder, INDEX)) ?? '', id) : null
  const restore = randomUUID()
  if (deleted.size >= 100) deleted.delete(deleted.keys().next().value!)
  deleted.set(restore, { path, source, line, from, id })
  fs.rmSync(path)
  setIndexLine(from, id, () => null)
  return { restore }
}

export function restoreNote(token: string): void {
  const kept = deleted.get(token)
  if (!kept) throw new Error('That note can no longer be put back.')
  if (fs.existsSync(kept.path)) throw new Error('A new note has taken its place.')
  writeText(kept.path, kept.source)
  if (kept.line) setIndexLine(kept.from, kept.id, () => kept.line)
  deleted.delete(token)
}

// ─── What an agent saved during a turn ──────────────────────────────────────

/** A turn's notes as they were before and after it, kept beside its receipt for Undo. */
export interface TurnNotes { [id: string]: { path: string; before: string | null; after: string | null; line: string | null } }

/**
 * Follows one turn's edits to its client's memory. Only files that turn itself
 * wrote count: another conversation may be saving to the same folder.
 */
export class TurnMemory {
  private readonly from: Store | null
  private readonly clientId: string
  private readonly before = new Map<string, string | null>()
  private readonly existing: Set<string>
  /** Grok Build and Muse Code do not say when they are about to write, so their notes are read first. */
  private readonly start = new Map<string, string | null>()
  private index: string | null = null
  constructor(place: MemoryPlace, clientId: string) {
    this.clientId = clientId
    this.from = ['claude-code', 'codex', 'grok', 'muse'].includes(clientId) ? store(place, clientId) : null
    this.existing = new Set(clientId === 'codex' ? markdownFiles(this.from!.folder, CODEX_NOTES) : [])
    if (this.from && (clientId === 'grok' || clientId === 'muse')) {
      if (this.from.indexed) this.index = readText(join(this.from.folder, INDEX)) ?? ''
      for (const { id, readOnly } of this.from.list()) if (!readOnly) this.start.set(id, readText(join(this.from.folder, id)))
    }
  }

  /** A tool is about to write this file. */
  editing(path: string): void {
    if (!this.from || !isAbsolute(path) || !/\.md$/i.test(path)) return
    const folder = real(this.from.folder)
    const target = fs.existsSync(path) ? real(path) : join(real(dirname(path)), basename(path))
    if (!inside(folder, target)) return
    if (this.index === null) this.index = readText(join(folder, INDEX)) ?? ''
    const id = slashed(relative(folder, target))
    if (!this.before.has(id)) this.before.set(id, readText(target))
  }

  /** What the turn did to the client's memory. `said` answers whether the turn's own steps name a file. */
  finish(said: (name: string) => boolean): { notes: SavedNote[]; kept: TurnNotes } {
    const notes: SavedNote[] = [], kept: TurnNotes = {}
    if (!this.from) return { notes, kept }
    if (this.clientId === 'codex') for (const id of markdownFiles(this.from.folder, CODEX_NOTES)) if (!this.existing.has(id) && said(basename(id))) this.before.set(id, null)
    if (this.clientId === 'grok' || this.clientId === 'muse') {
      const now = this.from.list().filter(note => !note.readOnly).map(note => note.id)
      for (const id of new Set([...this.start.keys(), ...now])) if (said(basename(id))) this.before.set(id, this.start.get(id) ?? null)
    }
    for (const [id, before] of this.before) {
      if (this.from.indexed && id === INDEX) continue
      const path = join(this.from.folder, id)
      const after = readText(path)
      if (after === before) continue
      const line = this.from.indexed ? indexLine(this.index ?? '', id) : null
      const title = after === null ? indexTitles(this.index ?? '').get(id) ?? this.from.parse(id, before!).title : this.from.parse(id, after).title
      notes.push({ id, title, change: before === null ? 'added' : after === null ? 'removed' : 'changed' })
      kept[id] = { path, before, after: after === null ? null : digest(after), line }
    }
    return { notes, kept }
  }
}

/** Puts one note back as it was before the turn, unless it changed again since. */
export function undoTurnNote(clientId: string, id: string, kept: TurnNotes): void {
  const note = kept[id]
  if (!note) throw new Error('This note can no longer be undone.')
  const now = readText(note.path)
  if ((now === null ? null : digest(now)) !== note.after) throw new Error('This note was changed again since, so it was left as it is.')
  if (note.before === null) fs.rmSync(note.path, { force: true })
  else writeText(note.path, note.before)
  if (clientId === 'claude-code' || clientId === 'muse') setIndexLine({ folder: note.path.slice(0, note.path.length - id.length - 1), indexed: true } as Store, id, index => note.before === null ? null : note.line ?? indexLine(index, id))
}

// ─── Instruction files ──────────────────────────────────────────────────────

const AGENTS_MD_READERS = ['codex', 'copilot-cli', 'antigravity-cli', 'grok', 'devin-cli', 'cursor-cli']
/** Which clients read a project file, by its name in the folder it sits in. Only what each vendor documents. */
const PROJECT_FILES: Array<{ path: string; readers: string[]; nested?: string[] }> = [
  { path: 'AGENTS.md', readers: AGENTS_MD_READERS, nested: ['codex', 'devin-cli', 'grok'] },
  { path: 'AGENTS.override.md', readers: ['codex'], nested: ['codex'] },
  { path: 'AGENTS.local.md', readers: ['devin-cli'] },
  { path: 'AGENT.md', readers: ['grok', 'devin-cli'] },
  { path: 'CLAUDE.md', readers: ['claude-code', 'copilot-cli', 'grok', 'devin-cli', 'cursor-cli'], nested: ['claude-code', 'devin-cli', 'grok'] },
  { path: 'CLAUDE.local.md', readers: ['claude-code', 'grok'], nested: ['claude-code', 'grok'] },
  { path: '.claude/CLAUDE.md', readers: ['claude-code', 'copilot-cli', 'grok'] },
  { path: 'GEMINI.md', readers: ['antigravity-cli', 'copilot-cli'] },
  { path: '.agents/AGENTS.md', readers: ['antigravity-cli'] },
  { path: '.agents/GEMINI.md', readers: ['antigravity-cli'] },
  { path: '.github/copilot-instructions.md', readers: ['copilot-cli'] },
  { path: '.windsurfrules', readers: ['devin-cli'] },
  { path: '.devin/global_rules.md', readers: ['devin-cli'] },
  { path: '.windsurf/global_rules.md', readers: ['devin-cli'] },
]
/** These clients read only the first of their files that is there. */
const FIRST_FILE: Array<{ reader: string; paths: string[] }> = [
  { reader: 'muse', paths: ['AGENTS.md', 'CLAUDE.md', '.agents/AGENTS.md', '.claude/CLAUDE.md'] },
  { reader: CHAT_DELIVERY, paths: ['AGENTS.md', 'CLAUDE.md', 'CONTEXT.md'] },
]
const RULE_FOLDERS: Array<{ path: string; match: RegExp; readers: string[] }> = [
  { path: '.claude/rules', match: /\.md$/i, readers: ['claude-code', 'grok'] },
  { path: '.agents/rules', match: /\.md$/i, readers: ['antigravity-cli'] },
  { path: '.cursor/rules', match: /\.mdc$/i, readers: ['cursor-cli', 'devin-cli', 'grok'] },
  { path: '.cursor/rules', match: /\.md$/i, readers: ['devin-cli', 'grok'] },
  { path: '.grok/rules', match: /\.md$/i, readers: ['grok'] },
  { path: '.devin/rules', match: /\.md$/i, readers: ['devin-cli'] },
  { path: '.windsurf/rules', match: /\.md$/i, readers: ['devin-cli'] },
  { path: '.github/instructions', match: /\.instructions\.md$/i, readers: ['copilot-cli'] },
]
/** Files Ambio's setup writes whole and keeps up to date. */
const AMBIO_FILES = /^ambio-draw-first\.mdc?$/

const filesUnder = (folder: string, match: RegExp, depth = 0): string[] => {
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? depth < 4 ? filesUnder(join(folder, entry.name), match, depth + 1) : []
      : entry.isFile() && match.test(entry.name) && !AMBIO_FILES.test(entry.name) ? [join(folder, entry.name)] : [])
  } catch { return [] }
}

/** The files a CLAUDE.md brings in with @path, as Claude Code follows them. */
function claudeImports(path: string, home: string, depth = 0): string[] {
  if (depth >= 4) return []
  const source = (readText(path) ?? '').replace(/^(`{3,}|~{3,})[\s\S]*?^\1.*$/gm, '').replace(/`[^`\n]*`/g, '')
  return [...source.matchAll(/(?:^|\s)@((?:\\ |[^\s`])+)/g)].flatMap(match => {
    const named = expand(match[1].replace(/\\ /g, ' '), home)
    const target = resolve(dirname(path), named)
    return fs.statSync(target, { throwIfNoEntry: false })?.isFile() ? [target, ...claudeImports(target, home, depth + 1)] : []
  })
}

async function nestedInstructionFiles(root: string): Promise<string[]> {
  const names = PROJECT_FILES.filter(file => file.nested).map(file => file.path)
  try {
    const { stdout } = await promisify(execFile)('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...names.map(name => `:(glob)*/**/${name}`)],
      { windowsHide: true, timeout: 10000, maxBuffer: 8 << 20 })
    return [...new Set(stdout.split('\0').filter(Boolean))].filter(path => fs.existsSync(join(root, path))).slice(0, 200)
  } catch { return [] }
}

/**
 * The files that instruct the clients on this computer when they work in this
 * checkout. `loaded` are the paths a client reported reading in the open
 * conversation; the panel claims nothing about the rest. With no client here
 * yet, the project's own files are listed for the first one that arrives.
 */
export async function instructionFiles(place: MemoryPlace, projectRoot: string, installed: readonly string[], loaded: readonly string[] = []): Promise<InstructionFile[]> {
  const root = real(place.root), project = real(projectRoot), home = real(place.home)
  const read = new Set(loaded.map(path => editorPathKey(real(path))))
  const found = new Map<string, InstructionFile>()
  const add = (path: string, scope: InstructionFile['scope'], readers: string[], folder?: string) => {
    if (!fs.statSync(path, { throwIfNoEntry: false })?.isFile()) return
    const target = real(path), key = editorPathKey(target)
    const existing = found.get(key)
    if (existing) { existing.readers = [...new Set([...existing.readers, ...readers])]; return }
    const id = inside(root, target) ? slashed(relative(root, target)) : inside(home, target) ? `~/${slashed(relative(home, target))}` : slashed(target)
    found.set(key, { id, path: target, inProject: inside(project, target), scope, ...(folder ? { folder } : {}), readers: [...readers], ...(read.has(key) ? { loaded: true } : {}) })
  }
  for (const file of PROJECT_FILES) add(join(root, file.path), 'project', file.readers)
  for (const { reader, paths } of FIRST_FILE) {
    const path = paths.map(name => join(root, name)).find(path => fs.statSync(path, { throwIfNoEntry: false })?.isFile())
    if (path) add(path, 'project', [reader])
  }
  for (const rules of RULE_FOLDERS) for (const path of filesUnder(join(root, rules.path), rules.match)) add(path, 'project', rules.readers)
  for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']) for (const path of claudeImports(join(root, name), place.home)) add(path, inside(root, real(path)) ? 'project' : 'user', ['claude-code'])
  for (const path of await nestedInstructionFiles(root)) {
    const folder = slashed(dirname(path))
    if (folder === '.' || folder.split('/').some(part => part.startsWith('.'))) continue
    add(join(root, path), 'folder', PROJECT_FILES.find(file => file.path === basename(path))?.nested ?? [], folder)
    if (/^CLAUDE(\.local)?\.md$/.test(basename(path))) for (const target of claudeImports(join(root, path), place.home)) if (inside(root, real(target))) add(target, 'folder', ['claude-code'], folder)
  }
  const claude = claudeHome(place)
  add(join(claude, 'CLAUDE.md'), 'user', ['claude-code', ...(place.env.CLAUDE_CONFIG_DIR ? [] : ['devin-cli', 'grok'])])
  for (const path of claudeImports(join(claude, 'CLAUDE.md'), place.home)) add(path, 'user', ['claude-code'])
  for (const path of filesUnder(join(claude, 'rules'), /\.md$/i)) add(path, 'user', ['claude-code', ...(place.env.CLAUDE_CONFIG_DIR ? [] : ['grok'])])
  const codex = codexHome(place)
  add(existsWithText(join(codex, 'AGENTS.override.md')) ? join(codex, 'AGENTS.override.md') : join(codex, 'AGENTS.md'), 'user', ['codex'])
  add(join(place.home, '.copilot', 'copilot-instructions.md'), 'user', ['copilot-cli'])
  add(join(place.home, '.gemini', 'AGENTS.md'), 'user', ['antigravity-cli'])
  add(join(place.home, '.gemini', 'GEMINI.md'), 'user', ['antigravity-cli'])
  for (const name of ['AGENTS.md', 'GEMINI.md']) add(join(place.home, '.gemini', 'config', name), 'user', ['antigravity-cli'])
  for (const path of filesUnder(join(place.home, '.gemini', 'config', 'rules'), /\.md$/i)) add(path, 'user', ['antigravity-cli'])
  for (const name of ['AGENTS.md', 'AGENT.md', 'CLAUDE.md']) add(join(grokHome(place), name), 'user', ['grok'])
  for (const path of filesUnder(join(grokHome(place), 'rules'), /\.md$/i)) add(path, 'user', ['grok'])
  add(join(place.home, '.devin', 'global_rules.md'), 'user', ['devin-cli'])
  for (const path of filesUnder(join(place.home, '.devin', 'rules'), /\.md$/i)) add(path, 'user', ['devin-cli'])
  add(process.platform === 'win32' && place.env.APPDATA ? join(place.env.APPDATA, 'devin', 'AGENTS.md') : join(place.home, '.config', 'devin', 'AGENTS.md'), 'user', ['devin-cli'])
  const order = { project: 0, folder: 1, user: 2 }
  return [...found.values()].map(file => ({ ...file, readers: installed.filter(reader => file.readers.includes(reader)) }))
    .filter(file => file.readers.length || (!installed.length && file.scope === 'project'))
    .sort((a, b) => order[a.scope] - order[b.scope] || a.id.split('/').length - b.id.split('/').length || a.id.localeCompare(b.id))
}

const existsWithText = (path: string) => !!readText(path)?.trim()

export function readInstructionFile(file: InstructionFile): InstructionFileText {
  const text = readText(file.path)
  if (text === null) throw new Error('This file could not be read.')
  return { id: file.id, text, hash: digest(text) }
}

export function saveInstructionFile(file: InstructionFile, text: string, baseHash: string): InstructionSaveResult {
  const current = readInstructionFile(file)
  if (current.hash !== baseHash) return { status: 'conflict', current }
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > MAX_EDITOR_FILE_BYTES) throw new Error('That is too long to save.')
  // A phone's keyboard writes plain line breaks; the file keeps its own.
  const kept = current.text.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text
  if (!keepsAmbioBlocks(current.text, kept)) throw new Error('Leave the part Ambio wrote as it is. Ambio keeps it up to date.')
  writeText(file.path, kept)
  return { status: 'saved', file: readInstructionFile(file) }
}
