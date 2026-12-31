/**
 * The conversations a phone keeps from one computer, so one it has read opens
 * at once, offline too, and the computer sends only what changed since
 * (RemoteClient.followConversation). A conversation is a folder: its head,
 * one file per turn, and the images shown in it. A turn is written again only
 * when it changed, so following a long conversation writes its last turn.
 *
 * What is kept is bounded (KEPT_LIMITS): a conversation not opened for long,
 * and the least recently opened beyond the size, go with everything in their
 * folder, and are read from the computer again when wanted.
 */
import type { ConversationState, TurnState } from './projection.ts'

/** Files below one computer's folder, by a path with forward slashes. */
export interface KeptDisk {
  read(path: string): Promise<string | undefined>
  /** Whether it was written. */
  write(path: string, text: string): Promise<boolean>
  /** A file, or a folder with everything in it. */
  remove(path: string): void
}

export interface KeptLimits { conversations: number; bytes: number; ageMs: number }
export const KEPT_LIMITS: KeptLimits = { conversations: 200, bytes: 150 * 1024 * 1024, ageMs: 30 * 24 * 60 * 60_000 }

/** One kept conversation: when it was last open, and about how much room its turns and its images take. */
export interface KeptEntry { id: string; at: number; bytes: number; media: number }

/** Which entries (most recently open first) go. The most recent one always stays. */
export function beyondLimits(entries: readonly KeptEntry[], now: number, limits: KeptLimits = KEPT_LIMITS): KeptEntry[] {
  let bytes = 0, count = 0
  return entries.filter((entry, index) => {
    const size = entry.bytes + entry.media
    if (index && (now - entry.at > limits.ageMs || count >= limits.conversations || bytes + size > limits.bytes)) return true
    bytes += size
    count++
    return false
  })
}

/** The conversation without its turns, and which files they are in. */
type Head = Omit<ConversationState, 'turns'> & { v: 2; turns: [id: string, bytes: number][] }

const INDEX = 'kept.json'
/** How stale the index may get about when a conversation was open. */
const TOUCH_MS = 60 * 60_000
export const safeName = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, char => `~${char.charCodeAt(0).toString(16)}`)
const folderOf = (conversationId: string) => `c-${safeName(conversationId)}`
const turnFile = (conversationId: string, turnId: string) => `${folderOf(conversationId)}/t-${safeName(turnId)}.json`
/** Before turns had their own files, a conversation was one. */
const singleFile = (conversationId: string) => `${folderOf(conversationId)}.json`

function parse<T>(text: string | undefined): T | undefined {
  try { return text === undefined ? undefined : JSON.parse(text) as T } catch { return undefined }
}

export class KeptConversations {
  private readonly disk: KeptDisk
  private readonly now: () => number
  private readonly limits: KeptLimits
  private index?: Promise<KeptEntry[]>
  private closed = false
  /** What is in each folder now. Another object once the folder was dropped. */
  private readonly folders = new Map<string, { turns: Set<string> }>()
  /** Turns as they are on disk: a turn's object is replaced whenever it changes. */
  private readonly written = new WeakMap<TurnState, { folder: object; bytes: number }>()

  constructor(disk: KeptDisk, now: () => number = Date.now, limits: KeptLimits = KEPT_LIMITS) {
    this.disk = disk
    this.now = now
    this.limits = limits
  }

  async read(workspaceId: string, conversationId: string): Promise<ConversationState | undefined> {
    const head = parse<Head>(await this.disk.read(`${folderOf(conversationId)}/head.json`))
    if (head?.v !== 2) {
      const whole = parse<ConversationState>(await this.disk.read(singleFile(conversationId)))
      return whole && valid(whole, workspaceId, conversationId) ? whole : undefined
    }
    if (!valid(head, workspaceId, conversationId)) return undefined
    const read = await Promise.all(head.turns.map(async ([id]) => {
      const turn = parse<TurnState>(await this.disk.read(turnFile(conversationId, id)))
      return turn?.id === id && Array.isArray(turn.items) ? turn : undefined
    }))
    // The newest turns must all be there. What comes before a damaged one is read from the computer again.
    const from = read.lastIndexOf(undefined) + 1
    if (from === read.length && read.length) return undefined
    const turns = read.slice(from) as TurnState[]
    const folder = this.folder(conversationId)
    turns.forEach((turn, i) => {
      folder.turns.add(turn.id)
      this.written.set(turn, { folder, bytes: head.turns[from + i]![1] })
    })
    const { v: _, earlier = 0, ...rest } = head
    return { ...rest, turns, ...(earlier + from ? { earlier: earlier + from } : {}) }
  }

  /** Keeps a conversation as it is now. Writes to one conversation must not overlap. */
  async write(conversationId: string, state: ConversationState): Promise<void> {
    const folder = this.folder(conversationId)
    const sizes: Head['turns'] = []
    let total = 0
    // The turns first: a head never names what is not there, and changes read twice fold to the same.
    for (const turn of state.turns) {
      let known = this.written.get(turn)
      if (known?.folder !== folder) {
        const text = JSON.stringify(turn)
        if (this.closed || !await this.disk.write(turnFile(conversationId, turn.id), text)) return
        known = { folder, bytes: text.length }
        this.written.set(turn, known)
        folder.turns.add(turn.id)
      }
      sizes.push([turn.id, known.bytes])
      total += known.bytes
    }
    if (this.closed || !await this.disk.write(`${folderOf(conversationId)}/head.json`, JSON.stringify({ ...state, v: 2, turns: sizes } satisfies Head))) return
    this.disk.remove(singleFile(conversationId))
    const here = new Set(state.turns.map(turn => turn.id))
    for (const id of folder.turns) if (!here.has(id)) { this.disk.remove(turnFile(conversationId, id)); folder.turns.delete(id) }
    await this.touch(conversationId, entry => ({ ...entry, bytes: total }))
  }

  /** Where an image shown in a conversation is kept. It goes when the conversation does. */
  mediaPath(conversationId: string, name: string) { return `${folderOf(conversationId)}/media/${name}` }

  /** Counts an image just written to its mediaPath. */
  addMedia(conversationId: string, bytes: number) { return this.touch(conversationId, entry => ({ ...entry, media: entry.media + bytes })) }

  /** Drops what is beyond the limits now. */
  async sweep(): Promise<void> {
    const entries = await this.entries()
    const gone = new Set(beyondLimits(entries, this.now(), this.limits))
    if (!gone.size || this.closed) return
    entries.splice(0, entries.length, ...entries.filter(entry => !gone.has(entry)))
    for (const { id } of gone) {
      this.folders.delete(id)
      this.disk.remove(folderOf(id))
      this.disk.remove(singleFile(id))
    }
    await this.disk.write(INDEX, JSON.stringify(entries))
  }

  /** The computer was forgotten: nothing more is written. */
  close() { this.closed = true }

  private folder(conversationId: string) {
    let folder = this.folders.get(conversationId)
    if (!folder) this.folders.set(conversationId, folder = { turns: new Set() })
    return folder
  }

  private entries(): Promise<KeptEntry[]> {
    return this.index ??= this.disk.read(INDEX).then(text => {
      const list = parse<unknown[]>(text)
      // An older app kept only the ids.
      return (Array.isArray(list) ? list : []).flatMap((item): KeptEntry[] => typeof item === 'string' ? [{ id: item, at: this.now(), bytes: 0, media: 0 }]
        : item && typeof (item as KeptEntry).id === 'string' && [(item as KeptEntry).at, (item as KeptEntry).bytes, (item as KeptEntry).media].every(Number.isFinite) ? [item as KeptEntry] : [])
    })
  }

  private async touch(id: string, change: (entry: KeptEntry) => KeptEntry) {
    const entries = await this.entries()
    if (this.closed) return
    const index = entries.findIndex(entry => entry.id === id)
    const before = entries[index]
    const next = { ...change(before ?? { id, at: 0, bytes: 0, media: 0 }), at: this.now() }
    // A streaming answer grows by a little each second, which is not worth a write each time.
    const same = before && index === 0 && next.at - before.at < TOUCH_MS && next.media === before.media && Math.abs(next.bytes - before.bytes) <= before.bytes / 10
    if (same) return
    if (index >= 0) entries.splice(index, 1)
    entries.unshift(next)
    await this.disk.write(INDEX, JSON.stringify(entries))
    await this.sweep()
  }
}

function valid(state: Pick<ConversationState, 'summary' | 'rev' | 'attention'> & { turns: unknown }, workspaceId: string, conversationId: string) {
  return state.summary?.id === conversationId && state.summary.workspaceId === workspaceId &&
    Number.isSafeInteger(state.rev) && Array.isArray(state.turns) && Array.isArray(state.attention)
}
