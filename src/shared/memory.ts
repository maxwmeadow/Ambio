// What each client remembers and which files instruct it, as the Memory panel
// and the phone show them (docs/ARCHITECTURE.md, "Clients' own memory").

/** One thing a client remembers. The id is its file, relative to the client's memory folder. */
export interface MemoryNote {
  id: string
  title: string
  updatedAt: number
  /** The client writes this file itself and would overwrite an edit. */
  readOnly?: boolean
  /** The client uses it in every project, where its other notes are for this one. */
  everyProject?: boolean
}

export interface MemoryNoteText extends MemoryNote {
  clientId: string
  text: string
  /** The client's own index or summary file, which has no title to change. */
  fixedTitle?: boolean
  /** The file as it was read; a save against another version is refused. */
  hash: string
}

export interface ClientMemory {
  clientId: string
  /** 'elsewhere' is kept by the client's own service, at `url`. */
  state: 'on' | 'off' | 'elsewhere'
  url?: string
  /** Whose service that is. */
  keeper?: string
  /** These notes are files in the project, shared with everyone who works on it. */
  inProject?: boolean
  /** Ambio turns this client's memory on or off for the sessions it starts. */
  canSwitch?: boolean
  /** The client uses these notes in every project. */
  everyProject?: boolean
  notes: MemoryNote[]
}

export interface InstructionFile {
  /** Its path from the project, or from the home folder as ~/…; what the panel lists and the phone asks for. */
  id: string
  path: string
  /** Inside the open project's own folder; anything else opens as a file of its own. */
  inProject: boolean
  scope: 'project' | 'folder' | 'user'
  /** The folder it applies to, for scope 'folder'. */
  folder?: string
  /** Clients on this computer that read it. */
  readers: string[]
  /** A client reported loading it in the conversation asked about. */
  loaded?: boolean
}

export interface MemoryView {
  clients: ClientMemory[]
  files: InstructionFile[]
}

export interface InstructionFileText { id: string; text: string; hash: string }

export type MemorySaveResult =
  | { status: 'saved'; note: MemoryNoteText }
  | { status: 'conflict'; current: MemoryNoteText | null }

export type InstructionSaveResult =
  | { status: 'saved'; file: InstructionFileText }
  | { status: 'conflict'; current: InstructionFileText }

/** A note an agent saved, changed or removed during a turn, kept on the turn's receipt. */
export interface SavedNote {
  id: string
  title: string
  change: 'added' | 'changed' | 'removed'
  undone?: boolean
}

export const MAX_NOTE_TITLE = 200
export const MAX_NOTE_TEXT = 100_000

/** The notes one turn of a conversation saved, as a phone reads them. */
export interface TurnSavedNotes {
  turnId: string
  /** The turn's run, for Undo. */
  run: string
  clientId: string
  client: string
  notes: SavedNote[]
}

/** What a saved note's row says before the title. */
export function savedNoteLabel(note: SavedNote, client: string): string {
  if (note.undone) return 'Undone'
  return note.change === 'added' ? `Saved for ${client} only` : note.change === 'changed' ? `Updated for ${client} only` : `Removed from ${client}`
}

export function memoryFileScope(file: InstructionFile): string {
  if (file.loaded) return 'Read in this conversation'
  return file.scope === 'user' ? 'All your projects' : file.scope === 'folder' ? `When working in ${file.folder}` : 'This project'
}

export function clientMemoryState(memory: ClientMemory): string {
  if (memory.state === 'elsewhere') return `Kept by ${memory.keeper}`
  if (memory.state === 'off') return 'Off'
  const count = memory.notes.length
  return `${count || 'No'} ${count === 1 ? 'note' : 'notes'}${memory.inProject ? ' in the project' : ''}`
}

/** What a note's row says after its title. */
export function noteDetail(note: MemoryNote, now = Date.now()): string {
  const age = noteAge(note.updatedAt, now)
  return note.everyProject ? `All projects, ${age.replace('Just', 'just')}` : age
}

/** What a client's switch does. */
export const memorySwitchLabel = (memory: ClientMemory) => memory.everyProject ? 'Remember across all your projects' : 'Remember between conversations'

/** When a note last changed. */
export function noteAge(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`
  const day = new Date(at)
  return day.toLocaleDateString([], { month: 'short', day: 'numeric', ...(day.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })
}

/** A CLI's name without the word that only tells it from the vendor's app. */
export const memoryClientName = (label: string) => label.replace(/ CLI$/, '')

/** A run's saved notes from another process or an older version; anything unreadable is left out. */
export function readSavedNotes(value: unknown): SavedNote[] {
  return (Array.isArray(value) ? value : []).filter((note): note is SavedNote =>
    !!note && typeof note.id === 'string' && typeof note.title === 'string' && ['added', 'changed', 'removed'].includes(note.change))
}

// ─── The parts of an instruction file Ambio writes ──────────────────────────

const AMBIO_BLOCK = /<!-- ambio:(draw-first|muse-context):[\s\S]*?<!-- \/ambio:\1 -->/g

/** Where Ambio's own text is in a file. Editing it would stop Ambio from keeping it up to date. */
export function ambioBlocks(text: string): Array<{ from: number; to: number }> {
  return [...text.matchAll(AMBIO_BLOCK)].map(match => ({ from: match.index, to: match.index + match[0].length }))
}

/** A file in order: the person's text, and the parts Ambio wrote. A person's part stands before, between and after Ambio's. */
export function instructionParts(text: string): Array<{ text: string; ambio: boolean }> {
  const parts: Array<{ text: string; ambio: boolean }> = []
  let at = 0
  for (const { from, to } of ambioBlocks(text)) {
    parts.push({ text: text.slice(at, from), ambio: false }, { text: text.slice(from, to), ambio: true })
    at = to
  }
  return [...parts, { text: text.slice(at), ambio: false }]
}

/** Whether an edit left everything Ambio wrote as it was. */
export function keepsAmbioBlocks(before: string, after: string): boolean {
  const blocks = (text: string) => ambioBlocks(text).map(({ from, to }) => text.slice(from, to).replace(/\r\n/g, '\n')).join('\0')
  return blocks(before) === blocks(after)
}

// ─── A note as a file ───────────────────────────────────────────────────────

export function splitFrontmatter(source: string): { head: string; body: string } {
  const match = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)
  return match ? { head: match[0], body: source.slice(match[0].length) } : { head: '', body: source }
}

/** One top-level frontmatter value, unquoted. */
export function frontmatterValue(head: string, key: string): string {
  const raw = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'm').exec(head)?.[1] ?? ''
  if (raw.startsWith('"')) try { return String(JSON.parse(raw)) } catch { /* as written */ }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length > 1) return raw.slice(1, -1).replace(/''/g, "'")
  return raw
}

export function noteSlug(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'note'
}

/** Words from a file name: "no-git-stash.md" is "No git stash". */
export function titleFromFile(id: string): string {
  const name = (id.split('/').pop() ?? id).replace(/\.md$/i, '').replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/, '').replace(/[-_]+/g, ' ').trim()
  return name ? name[0].toUpperCase() + name.slice(1) : id
}

// ─── The index: one line per note, "- [Title](file.md) — what it is about" ──

const INDEX_LINE = /^(\s*[-*+]\s+\[)((?:\\.|[^\]\\])*)(\]\()([^)\s]+)(\).*)$/

const linkTarget = (raw: string) => { try { return decodeURIComponent(raw).replace(/^\.\//, '') } catch { return raw.replace(/^\.\//, '') } }
const lines = (index: string) => index.split(/(?<=\n)/)
const bare = (line: string) => line.replace(/\r?\n$/, '')

export function indexTitles(index: string): Map<string, string> {
  const titles = new Map<string, string>()
  for (const line of lines(index)) {
    const match = INDEX_LINE.exec(bare(line))
    if (match) titles.set(linkTarget(match[4]), match[2].replace(/\\([[\]\\])/g, '$1'))
  }
  return titles
}

export function indexLine(index: string, id: string): string | null {
  const found = lines(index).find(line => { const match = INDEX_LINE.exec(bare(line)); return !!match && linkTarget(match[4]) === id })
  return found === undefined ? null : bare(found)
}

/** The index with this note's line replaced, added at the end, or removed (null). */
export function withIndexLine(index: string, id: string, line: string | null): string {
  const all = lines(index)
  const at = all.findIndex(item => { const match = INDEX_LINE.exec(bare(item)); return !!match && linkTarget(match[4]) === id })
  if (at >= 0) {
    if (line === null) all.splice(at, 1)
    else all[at] = line + all[at].slice(bare(all[at]).length)
    return all.join('')
  }
  if (line === null) return index
  const eol = index.includes('\r\n') ? '\r\n' : '\n'
  return `${index}${index && !index.endsWith('\n') ? eol : ''}${line}${eol}`
}

/** This note's line under a new title, keeping what follows the link. */
export function titledIndexLine(index: string, id: string, title: string): string {
  const safe = title.replace(/([[\]\\])/g, '\\$1')
  const match = INDEX_LINE.exec(indexLine(index, id) ?? '')
  return match ? `${match[1]}${safe}${match[3]}${match[4]}${match[5]}` : `- [${safe}](${id.replace(/[ ()]/g, encodeURIComponent)})`
}

/** Text in an index that is not a heading or a link to a note: something the client remembers there. */
export function indexHasProse(index: string): boolean {
  return splitFrontmatter(index).body.split(/\r?\n/).some(line => line.trim() && !/^\s*(#|<!--)/.test(line) && !INDEX_LINE.test(line))
}

// ─── Two versions of a note ─────────────────────────────────────────────────

/** `after` in pieces, those with words that `before` does not have marked. */
export function changedWords(before: string, after: string): Array<{ text: string; changed: boolean }> {
  const old = before.split(/(\s+)/), next = after.split(/(\s+)/)
  if (old.length * next.length > 4_000_000) return [{ text: after, changed: false }]
  const width = next.length + 1
  const common = new Uint32Array((old.length + 1) * width)
  for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--) {
    common[i * width + j] = old[i] === next[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1])
  }
  const parts: Array<{ text: string; changed: boolean }> = []
  const say = (text: string, changed: boolean) => {
    const last = parts.at(-1)
    if (last?.changed === changed) last.text += text
    else if (text) parts.push({ text, changed })
  }
  for (let i = 0, j = 0; j < next.length;) {
    if (i < old.length && old[i] === next[j]) { say(next[j], false); i++; j++ }
    else if (i < old.length && common[(i + 1) * width + j] >= common[i * width + j + 1]) i++
    else { say(next[j], !!next[j].trim()); j++ }
  }
  return parts
}
