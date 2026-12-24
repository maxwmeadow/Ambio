/**
 * The full-text index over every conversation Ambio keeps, in its own SQLite
 * file beside the host store. It holds nothing of its own: every row comes
 * from the host store, archd, a saved agent run or an Ambio chat transcript
 * (conversationIndexer.ts), so a damaged or older file is deleted and built
 * again.
 *
 * A row's id comes from when its turn was sent, so newest first is the
 * index's own order whatever order history was read in, and a search stops
 * once it has the newest conversations instead of reading every match.
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { findMatches, foldText, searchSnippet, searchTerms, type ConversationHit, type SearchPart } from '../../src/shared/conversationSearch.ts'

export const SEARCH_INDEX_VERSION = 1
/** Longest text kept for one message. */
const TEXT_MAX = 64_000
/** Ids per millisecond of turn time: room for a turn's messages, and still a safe integer until 2041. */
const IDS_PER_MS = 4000
/** How long one search looks through messages before it answers with what it has. */
const SEARCH_MS = 150
/** The newest messages read when a query is too short for the index. */
const SCAN_ROWS = 20_000

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE conversations (
  key INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  -- The first request, which names a conversation that has no title.
  opening TEXT NOT NULL DEFAULT '',
  opening_at INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  -- The host store's revision this has read up to; 0 when only history has it.
  rev INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX conversations_workspace ON conversations (workspace_id);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  conversation INTEGER NOT NULL,
  turn_id TEXT NOT NULL,
  part TEXT NOT NULL,
  at INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE UNIQUE INDEX messages_part ON messages (conversation, turn_id, part);
-- Conversations the person deleted, so reading history again does not bring them back.
CREATE TABLE forgotten (id TEXT PRIMARY KEY) WITHOUT ROWID;
-- Only which messages have three letters in a row, not where: a third smaller,
-- and a search reads the message itself to check a match.
CREATE VIRTUAL TABLE words USING fts5(text, content='', contentless_delete=1, tokenize='trigram', detail=none);
-- Chinese, Japanese and Korean words are often two characters, which trigrams cannot find.
CREATE VIRTUAL TABLE pairs USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0', detail=none);
`

type Row = Record<string, unknown>
interface ConversationRow { key: number; id: string; workspaceId: string; client: string; title: string; opening: string; lastAt: number }
interface MessageRow { conversation: number; turnId: string; part: string; at: number; text: string }

const CJK = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]+$/
const CJK_RUNS = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]{2,}/g

/** Every two neighbouring CJK characters in a text, as words. */
function cjkPairs(text: string): string {
  const pairs = new Set<string>()
  for (const [run] of text.matchAll(CJK_RUNS)) for (let at = 0; at < run.length - 1; at++) pairs.add(run.slice(at, at + 2))
  return [...pairs].join(' ')
}

/**
 * What the index must have for a message to hold these terms. A long term
 * asks for every third trigram, which already covers all its letters: each
 * one asked for costs time, and the message is checked anyway.
 */
function trigrams(terms: string[]): string {
  const wanted = new Set<string>()
  for (const term of terms) {
    const letters = [...term]
    const step = letters.length > 8 ? 3 : 1
    for (let at = 0; at < letters.length - 3; at += step) wanted.add(letters.slice(at, at + 3).join(''))
    wanted.add(letters.slice(-3).join(''))
  }
  return [...wanted].map(quoted).join(' AND ')
}

const quoted = (term: string) => `"${term.replaceAll('"', '""')}"`
const partOf = (part: string): SearchPart => (part === 'request' ? 'request' : part.startsWith('reply') ? 'reply' : 'step')

/** The first line with words on it: how a conversation without a title is named, here as on the desktop. */
const firstLine = (text: string) => text.split(/\r?\n/).map(line => line.trim()).find(Boolean)?.slice(0, 200) ?? ''

export class SearchIndex {
  private db: DatabaseSync
  private depth = 0

  constructor(file: string) {
    try {
      this.db = open(file)
    } catch (error) {
      if (file === ':memory:') throw error
      // Everything in it can be read again.
      for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
      this.db = open(file)
    }
  }

  close() { this.db.close() }

  transaction<T>(work: () => T): T {
    if (this.depth) return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.depth = 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally { this.depth = 0 }
  }

  meta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined)?.value as string | undefined
  }

  setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  /** The host revision a conversation has been read up to. */
  rev(id: string): number {
    return Number((this.db.prepare('SELECT rev FROM conversations WHERE id = ?').get(id) as Row | undefined)?.rev ?? 0)
  }

  /** Records what is known about a conversation; what is left out stays as it was. */
  describe(id: string, workspaceId: string, about: { client?: string; title?: string; at?: number; rev?: number } = {}) {
    if (this.isForgotten(id)) return
    this.db.prepare(`INSERT INTO conversations (id, workspace_id, client, title, last_at, rev) VALUES (:id, :workspace, :client, :title, :at, :rev)
      ON CONFLICT (id) DO UPDATE SET client = CASE WHEN :client = '' THEN client ELSE :client END, title = CASE WHEN :title = '' THEN title ELSE :title END,
        last_at = MAX(last_at, :at), rev = MAX(rev, :rev)`)
      .run({ id, workspace: workspaceId, client: about.client ?? '', title: about.title ?? '', at: about.at ?? 0, rev: about.rev ?? 0 })
  }

  /** The project a conversation belongs to. */
  workspaceOf(id: string): string | undefined {
    return (this.db.prepare('SELECT workspace_id FROM conversations WHERE id = ?').get(id) as Row | undefined)?.workspace_id as string | undefined
  }

  has(id: string, turnId: string, part?: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM messages WHERE conversation = (SELECT key FROM conversations WHERE id = ?) AND turn_id = ?${part ? ' AND part = ?' : ''} LIMIT 1`)
      .get(...[id, turnId, ...(part ? [part] : [])])
  }

  /** Keeps one message of a described conversation, in place of what that part said before. */
  put(id: string, turnId: string, part: string, at: number, original: string) {
    const conversation = this.db.prepare('SELECT key, opening_at FROM conversations WHERE id = ?').get(id) as Row | undefined
    if (!conversation) return
    const text = original.trim().slice(0, TEXT_MAX)
    const key = Number(conversation.key)
    const existing = this.db.prepare('SELECT id, text FROM messages WHERE conversation = ? AND turn_id = ? AND part = ?').get(key, turnId, part) as Row | undefined
    if (existing?.text === text) return
    if (existing) this.remove(Number(existing.id))
    if (!text) return
    const row = existing ? Number(existing.id) : this.freeId(at)
    this.db.prepare('INSERT INTO messages (id, conversation, turn_id, part, at, text) VALUES (?, ?, ?, ?, ?, ?)').run(row, key, turnId, part, at, text)
    const folded = foldText(text).text
    this.db.prepare('INSERT INTO words (rowid, text) VALUES (?, ?)').run(row, folded)
    const pairs = cjkPairs(folded)
    if (pairs) this.db.prepare('INSERT INTO pairs (rowid, text) VALUES (?, ?)').run(row, pairs)
    if (part === 'request') {
      const opened = Number(conversation.opening_at)
      if (!opened || at <= opened) this.db.prepare('UPDATE conversations SET opening = ?, opening_at = ? WHERE key = ?').run(firstLine(text), at, key)
    }
    this.db.prepare('UPDATE conversations SET last_at = MAX(last_at, ?) WHERE key = ?').run(at, key)
  }

  /** Removes the steps of a turn that say the same as its reply: the reply is shown once. */
  dropRepeats(id: string, turnId: string, reply: string) {
    const rows = this.db.prepare("SELECT id FROM messages WHERE conversation = (SELECT key FROM conversations WHERE id = ?) AND turn_id = ? AND part NOT IN ('request', 'reply') AND text = ?")
      .all(id, turnId, reply.trim().slice(0, TEXT_MAX)) as Row[]
    for (const row of rows) this.remove(Number(row.id))
  }

  private remove(row: number) {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(row)
    this.db.prepare('DELETE FROM words WHERE rowid = ?').run(row)
    this.db.prepare('DELETE FROM pairs WHERE rowid = ?').run(row)
  }

  private freeId(at: number): number {
    const base = Math.min(Math.max(0, Math.floor(at)), 2_250_000_000_000) * IDS_PER_MS
    const last = (this.db.prepare('SELECT MAX(id) AS id FROM messages WHERE id >= ? AND id < ?').get(base, base + IDS_PER_MS) as Row).id
    let id = last === null ? base : Number(last) + 1
    // A turn with thousands of steps runs on into the next milliseconds.
    while (this.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(id)) id++
    return id
  }

  /** The person deleted a conversation: it is gone from search, for good. */
  forget(id: string) {
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO forgotten (id) VALUES (?)').run(id)
      const row = this.db.prepare('SELECT key FROM conversations WHERE id = ?').get(id) as Row | undefined
      if (!row) return
      for (const message of this.db.prepare('SELECT id FROM messages WHERE conversation = ?').all(Number(row.key)) as Row[]) this.remove(Number(message.id))
      this.db.prepare('DELETE FROM conversations WHERE key = ?').run(Number(row.key))
    })
  }

  isForgotten(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM forgotten WHERE id = ?').get(id)
  }

  /**
   * The conversations that match, one hit each: those whose title matches,
   * then those that say the query as typed, then those with all its words in
   * one message, each newest first. `accept` leaves conversations or turns out.
   */
  search(workspaceIds: readonly string[], query: string, limit: number, accept: (conversationId: string, turnId?: string) => boolean = () => true): ConversationHit[] {
    const { phrase, words } = searchTerms(query)
    const cjk = CJK.test(phrase)
    if (!workspaceIds.length || limit < 1 || (phrase.length < 2 && !cjk)) return []
    const scope = new Map((this.db.prepare(`SELECT key, id, workspace_id AS workspaceId, client, title, opening, last_at AS lastAt FROM conversations
      WHERE workspace_id IN (${workspaceIds.map(() => '?').join(', ')}) ORDER BY last_at DESC`).all(...workspaceIds) as unknown as ConversationRow[])
      .filter(row => accept(row.id)).map(row => [row.key, row]))
    const titled = [...scope.values()].filter(row => findMatches(row.title, query).length).slice(0, limit)
    const wanted = new Set(titled.map(row => row.key))
    const found = new Map<number, MessageRow>()

    const until = performance.now() + SEARCH_MS

    const collect = (rows: Iterable<unknown>, matches: (message: MessageRow) => boolean) => {
      let others = 0
      for (const key of found.keys()) if (!wanted.has(key)) others++
      for (const value of rows) {
        const row = value as MessageRow
        const conversation = scope.get(row.conversation)
        if (conversation && !found.has(row.conversation) && accept(conversation.id, row.turnId) && matches(row)) {
          found.set(row.conversation, row)
          if (!wanted.has(row.conversation)) others++
        }
        if (others >= limit - titled.length || performance.now() > until) break
      }
    }
    const matching = (table: 'words' | 'pairs', match: string) => this.db.prepare(`SELECT m.id, m.conversation, m.turn_id AS turnId, m.part, m.at
      FROM ${table} JOIN messages m ON m.id = ${table}.rowid WHERE ${table} MATCH ? ORDER BY ${table}.rowid DESC`).iterate(match)
    const full = () => [...found.keys()].filter(key => !wanted.has(key)).length >= limit - titled.length

    if ([...phrase].length >= 3) {
      if (!full()) collect(matching('words', trigrams([phrase])), message => findMatches(this.text(message), query).some(ranges => ranges.length === 1))
      const long = words.filter(word => [...word].length >= 3)
      if (words.length > 1 && long.length && !full()) collect(matching('words', trigrams(long)), message => findMatches(this.text(message), query).length > 0)
    } else if (cjk && phrase.length === 2) {
      if (!full()) collect(matching('pairs', quoted(phrase)), () => true)
    } else if (!full()) {
      collect(this.db.prepare(`SELECT id, conversation, turn_id AS turnId, part, at FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ${SCAN_ROWS})
        WHERE instr(lower(text), ?) > 0`).iterate(phrase), () => true)
    }

    const hit = (conversation: ConversationRow, message: MessageRow | undefined): ConversationHit => ({
      workspaceId: conversation.workspaceId, conversationId: conversation.id, client: conversation.client,
      title: conversation.title || conversation.opening, at: message?.at ?? conversation.lastAt,
      ...(message ? { turnId: message.turnId } : {}), part: message ? partOf(message.part) : 'title',
      snippet: message ? searchSnippet(this.text(message), query) : conversation.title ? searchSnippet(conversation.opening, '') : '',
    })
    // A title that matches still opens at a message that does, when it has one.
    const inside = (conversation: ConversationRow) => found.get(conversation.key)
      ?? (this.db.prepare('SELECT id, conversation, turn_id AS turnId, part, at, text FROM messages WHERE conversation = ? ORDER BY id DESC LIMIT 200').all(conversation.key) as unknown as MessageRow[])
        .find(row => accept(conversation.id, row.turnId) && findMatches(row.text, query).length)
    const said = [...found.entries()].filter(([key]) => !wanted.has(key)).slice(0, limit - titled.length)
    return [...titled.map(row => hit(row, inside(row))), ...said.map(([key, message]) => hit(scope.get(key)!, message))]
  }

  private text(row: MessageRow & { id?: number }): string {
    return row.text ?? String((this.db.prepare('SELECT text FROM messages WHERE id = ?').get(row.id!) as Row).text)
  }
}

function open(file: string): DatabaseSync {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
    const made = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'meta'").get()
    if (!made) {
      db.exec(`BEGIN; ${SCHEMA} INSERT INTO meta VALUES ('version', '${SEARCH_INDEX_VERSION}'); COMMIT;`)
    } else if (Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as Row | undefined)?.value) !== SEARCH_INDEX_VERSION) {
      throw new Error('The search index was made by another version')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
