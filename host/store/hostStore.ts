/**
 * The host's own store: conversations as committed changes and their current
 * state, command receipts and the outbox, in one SQLite database
 * (docs/REMOTE_AND_MOBILE_PLAN.md §7.3, §7.4, §14.3). Everything a command
 * produces commits in one transaction, so a crash leaves either all of it or
 * none of it.
 *
 * It uses `node:sqlite`'s synchronous API. Electron 31's Node has no
 * `node:sqlite`, so loading the host in Electron main waits on
 * `release-electron-upgrade` (WORK.md); Electron 44 and later have it.
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type { Attention, CommittedChange, ConversationChange, ConversationSummary, TurnItem } from '../../src/shared/remote/changes.ts'
import type { ErrorCode } from '../../src/shared/remote/protocol.ts'
import type { ConversationPage, ConversationState, TurnState } from '../../src/shared/remote/projection.ts'

export const HOST_SCHEMA_VERSION = 3

export type EffectKind = 'save-work-order' | 'prepare-checkout' | 'launch' | 'steer' | 'stop' | 'open-desk-request' | 'decide' | 'push'
export type EffectState = 'pending' | 'running' | 'done' | 'failed' | 'retired'

export interface OutboxEffect {
  id: string
  /** Effects on one lane (a conversation) run one at a time, in order. */
  lane: string
  kind: EffectKind
  input: unknown
  idempotencyKey: string
  state: EffectState
  attempts: number
  result?: unknown
  createdAt: number
  updatedAt: number
}

export interface CommandReceipt {
  principal: string
  requestId: string
  fingerprint: string
  op: string
  workspaceId?: string
  conversationId?: string
  /** accepted: the intent is committed, not that its effects have finished. */
  outcome: 'accepted' | 'rejected' | 'conflict'
  result?: unknown
  error?: { code: ErrorCode; message: string }
  createdAt: number
}

/** What a reader gets from `open`: the changes since its cursor, or a snapshot when they are no longer kept. */
export type OpenResult =
  | { kind: 'tail'; rev: number; changes: CommittedChange[] }
  /** `changed`: the turns that changed since the reader's cursor, when they are known. */
  | { kind: 'snapshot'; rev: number; state: ConversationState; changed?: string[] }

/** How much of a conversation one answer carries. */
export interface PageLimits {
  /** Turns are added, latest first, up to this size; there is always one. */
  bytes: number
  /** A larger turn leaves out what its oldest tools read and wrote (TurnItem.cut). */
  turnBytes: number
  /** Changes since a cursor are sent one by one up to this size, and as the latest turns beyond it. */
  tailBytes: number
}

/** Each migration takes the store from the previous version to its own. */
const MIGRATIONS: Record<number, string> = {}

MIGRATIONS[1] = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  -- The lowest cursor a tail can still be served from; older cursors get a snapshot.
  floor_rev INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX conversations_workspace ON conversations (workspace_id, updated_at);
CREATE TABLE changes (
  conversation_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  change TEXT NOT NULL,
  PRIMARY KEY (conversation_id, rev)
) WITHOUT ROWID;
CREATE TABLE turns (
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  turn TEXT NOT NULL,
  PRIMARY KEY (conversation_id, turn_id)
) WITHOUT ROWID;
CREATE TABLE items (
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  item TEXT NOT NULL,
  PRIMARY KEY (conversation_id, turn_id, item_id)
) WITHOUT ROWID;
CREATE TABLE attention (
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  attention TEXT NOT NULL,
  PRIMARY KEY (conversation_id, id)
) WITHOUT ROWID;
CREATE TABLE receipts (
  principal TEXT NOT NULL,
  request_id TEXT NOT NULL,
  receipt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (principal, request_id)
) WITHOUT ROWID;
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  lane TEXT NOT NULL,
  kind TEXT NOT NULL,
  input TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX outbox_open ON outbox (state, lane, seq);
`

// Paired devices (plan §14.4).
MIGRATIONS[2] = `
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  record TEXT NOT NULL,
  paired_at INTEGER NOT NULL
);
`

// What each reader has seen of each conversation (plan §5.2, unread).
MIGRATIONS[3] = `
CREATE TABLE reads (
  reader TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (reader, conversation_id)
);
`

const parse = <T>(text: string | null | undefined): T | undefined => (text == null ? undefined : (JSON.parse(text) as T))
type Row = Record<string, unknown>

export class HostStore {
  readonly db: DatabaseSync
  private readonly options: { replayWindow?: number }
  private depth = 0

  /** Opens (creating if needed) the store at `file`, or in memory for ':memory:'. */
  constructor(file: string, options: { replayWindow?: number } = {}) {
    this.options = options
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  close() {
    this.db.close()
  }

  private migrate() {
    const hasMeta = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()
    const version = hasMeta ? Number((this.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as Row | undefined)?.value ?? 0) : 0
    if (version > HOST_SCHEMA_VERSION) throw new Error(`The host store is schema ${version}, newer than this Ambio (${HOST_SCHEMA_VERSION})`)
    if (version === HOST_SCHEMA_VERSION) return
    this.transaction(() => {
      for (let next = version + 1; next <= HOST_SCHEMA_VERSION; next++) this.db.exec(MIGRATIONS[next])
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(HOST_SCHEMA_VERSION))
    })
  }

  /** Runs `work` in one transaction; nested calls join the outer one. */
  transaction<T>(work: () => T): T {
    if (this.depth > 0) {
      this.depth++
      try { return work() } finally { this.depth-- }
    }
    this.db.exec('BEGIN IMMEDIATE')
    this.depth = 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.depth = 0
    }
  }

  // Conversations

  summary(conversationId: string): ConversationSummary | undefined {
    const row = this.db.prepare('SELECT summary FROM conversations WHERE id = ?').get(conversationId) as Row | undefined
    return parse<ConversationSummary>(row?.summary as string)
  }

  rev(conversationId: string): number {
    const row = this.db.prepare('SELECT rev FROM conversations WHERE id = ?').get(conversationId) as Row | undefined
    return Number(row?.rev ?? 0)
  }

  openAttention(conversationId: string): Attention[] {
    const rows = this.db.prepare('SELECT attention FROM attention WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]
    return rows.map(row => JSON.parse(row.attention as string) as Attention)
  }

  /** The conversations, in any project, with something open for a person. */
  withAttention(): string[] {
    return (this.db.prepare('SELECT DISTINCT conversation_id AS id FROM attention').all() as Row[]).map(row => row.id as string)
  }

  turn(conversationId: string, turnId: string): Omit<TurnState, 'items'> | undefined {
    const row = this.db.prepare('SELECT turn FROM turns WHERE conversation_id = ? AND turn_id = ?').get(conversationId, turnId) as Row | undefined
    return parse(row?.turn as string)
  }

  item(conversationId: string, turnId: string, itemId: string): TurnItem | undefined {
    const row = this.db.prepare('SELECT item FROM items WHERE conversation_id = ? AND turn_id = ? AND item_id = ?').get(conversationId, turnId, itemId) as Row | undefined
    return parse(row?.item as string)
  }

  /** Conversations with a turn under way, for recovery. */
  activeConversations(): ConversationSummary[] {
    const rows = this.db.prepare("SELECT summary FROM conversations WHERE json_extract(summary, '$.status') != 'idle'").all() as Row[]
    return rows.map(row => JSON.parse(row.summary as string) as ConversationSummary)
  }

  /** When a reader last saw each conversation it has opened. */
  seen(reader: string): Map<string, number> {
    const rows = this.db.prepare('SELECT conversation_id, seen_at FROM reads WHERE reader = ?').all(reader) as Row[]
    return new Map(rows.map(row => [row.conversation_id as string, Number(row.seen_at)]))
  }

  /** A reader saw a conversation as it stood at `at`; an earlier mark never moves it back. */
  markSeen(reader: string, conversationId: string, at: number) {
    this.db.prepare('INSERT INTO reads (reader, conversation_id, seen_at) VALUES (?, ?, ?) ON CONFLICT (reader, conversation_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)')
      .run(reader, conversationId, at)
  }

  /** When a device was paired: what ended before then counts as seen by it. */
  devicePairedAt(id: string): number | undefined {
    const row = this.db.prepare('SELECT paired_at FROM devices WHERE id = ?').get(id) as Row | undefined
    return row ? Number(row.paired_at) : undefined
  }

  listConversations(workspaceId: string): ConversationSummary[] {
    const rows = this.db.prepare('SELECT summary FROM conversations WHERE workspace_id = ? ORDER BY updated_at DESC').all(workspaceId) as Row[]
    return rows.map(row => JSON.parse(row.summary as string) as ConversationSummary)
  }

  /**
   * Commits changes to one conversation: each gets the next rev, goes into the
   * change log and updates the conversation's state tables. Call inside a
   * transaction with whatever else the command produced.
   */
  appendChanges(conversationId: string, changes: ConversationChange[], at: number): CommittedChange[] {
    const committed: CommittedChange[] = []
    let rev = this.rev(conversationId)
    for (const change of changes) {
      rev++
      this.project(conversationId, change, rev, at)
      this.db.prepare('INSERT INTO changes (conversation_id, rev, at, change) VALUES (?, ?, ?, ?)').run(conversationId, rev, at, JSON.stringify(change))
      committed.push({ conversationId, rev, at, change })
    }
    if (committed.length) this.trim(conversationId, rev)
    return committed
  }

  private project(conversationId: string, change: ConversationChange, rev: number, at: number) {
    const db = this.db
    const nextSeq = (table: string) => Number((db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM ${table} WHERE conversation_id = ?`).get(conversationId) as Row).seq)
    switch (change.kind) {
      case 'conversation.created': {
        if (change.summary.id !== conversationId) throw new Error('conversation.created names another conversation')
        db.prepare('INSERT INTO conversations (id, workspace_id, rev, summary, updated_at) VALUES (?, ?, ?, ?, ?)')
          .run(conversationId, change.summary.workspaceId, rev, JSON.stringify(change.summary), at)
        return
      }
      case 'conversation.updated': {
        const summary = this.summary(conversationId)
        if (!summary) throw new Error(`No conversation ${conversationId}`)
        const next = { ...summary, ...change.patch, updatedAt: at }
        db.prepare('UPDATE conversations SET summary = ?, rev = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), rev, at, conversationId)
        return
      }
      case 'turn.started': {
        const { kind: _kind, turnId, ...rest } = change
        db.prepare('INSERT INTO turns (conversation_id, turn_id, seq, turn) VALUES (?, ?, ?, ?)')
          .run(conversationId, turnId, nextSeq('turns'), JSON.stringify({ id: turnId, ...rest }))
        break
      }
      case 'turn.launched': {
        const turn = this.turn(conversationId, change.turnId)
        if (!turn) throw new Error(`No turn ${change.turnId} in ${conversationId}`)
        db.prepare('UPDATE turns SET turn = ? WHERE conversation_id = ? AND turn_id = ?').run(JSON.stringify({ ...turn, rootPath: change.rootPath }), conversationId, change.turnId)
        break
      }
      case 'item.settled': {
        const updated = db.prepare('UPDATE items SET item = ? WHERE conversation_id = ? AND turn_id = ? AND item_id = ?')
          .run(JSON.stringify(change.item), conversationId, change.turnId, change.item.id)
        if (!Number(updated.changes)) {
          db.prepare('INSERT INTO items (conversation_id, turn_id, item_id, seq, item) VALUES (?, ?, ?, ?, ?)')
            .run(conversationId, change.turnId, change.item.id, nextSeq('items'), JSON.stringify(change.item))
        }
        break
      }
      case 'attention.opened':
        db.prepare('DELETE FROM attention WHERE conversation_id = ? AND id = ?').run(conversationId, change.attention.id)
        db.prepare('INSERT INTO attention (conversation_id, id, seq, attention) VALUES (?, ?, ?, ?)')
          .run(conversationId, change.attention.id, nextSeq('attention'), JSON.stringify(change.attention))
        break
      case 'attention.closed':
        db.prepare('DELETE FROM attention WHERE conversation_id = ? AND id = ?').run(conversationId, change.id)
        break
      case 'turn.ended': {
        const turn = this.turn(conversationId, change.turnId)
        if (!turn) throw new Error(`No turn ${change.turnId} in ${conversationId}`)
        const { kind: _kind, turnId: _turnId, ...ended } = change
        db.prepare('UPDATE turns SET turn = ? WHERE conversation_id = ? AND turn_id = ?').run(JSON.stringify({ ...turn, ended }), conversationId, change.turnId)
        break
      }
    }
    db.prepare('UPDATE conversations SET rev = ?, updated_at = ? WHERE id = ?').run(rev, at, conversationId)
  }

  /** Keeps a bounded replay window of changes per conversation; the state tables are the conversation. */
  private trim(conversationId: string, rev: number) {
    const window = this.options.replayWindow ?? 5000
    const floor = rev - window
    if (floor <= 0) return
    const current = Number((this.db.prepare('SELECT floor_rev FROM conversations WHERE id = ?').get(conversationId) as Row).floor_rev)
    if (floor <= current) return
    this.db.prepare('DELETE FROM changes WHERE conversation_id = ? AND rev <= ?').run(conversationId, floor)
    this.db.prepare('UPDATE conversations SET floor_rev = ? WHERE id = ?').run(floor, conversationId)
  }

  /** The conversation's current state, assembled from its tables. */
  snapshot(conversationId: string): ConversationState | undefined {
    const row = this.db.prepare('SELECT rev, summary FROM conversations WHERE id = ?').get(conversationId) as Row | undefined
    if (!row) return undefined
    const turns = (this.db.prepare('SELECT turn_id, turn FROM turns WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[])
      .map(turn => ({ ...(JSON.parse(turn.turn as string) as Omit<TurnState, 'items'>), items: [] as TurnState['items'] }))
    const byId = new Map(turns.map(turn => [turn.id, turn]))
    for (const item of this.db.prepare('SELECT turn_id, item FROM items WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]) {
      byId.get(item.turn_id as string)?.items.push(JSON.parse(item.item as string))
    }
    return { summary: JSON.parse(row.summary as string), rev: Number(row.rev), turns, attention: this.openAttention(conversationId) }
  }

  /** The conversation's current state with its latest turns only, as many as fit. */
  private latest(conversationId: string, limits: PageLimits): ConversationState | undefined {
    const page = this.page(conversationId, limits)
    if (!page) return undefined
    return {
      summary: this.summary(conversationId)!, rev: page.rev, turns: page.turns,
      ...(page.earlier ? { earlier: page.earlier } : {}), attention: this.openAttention(conversationId),
    }
  }

  /** The turns just before `before` (the latest without it), as many as fit. Reads only those. */
  page(conversationId: string, limits: Pick<PageLimits, 'bytes' | 'turnBytes'>, before?: string): ConversationPage | undefined {
    const row = this.db.prepare('SELECT rev FROM conversations WHERE id = ?').get(conversationId) as Row | undefined
    if (!row) return undefined
    const ids = (this.db.prepare('SELECT turn_id FROM turns WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]).map(turn => turn.turn_id as string)
    let start = before === undefined ? ids.length : ids.indexOf(before)
    if (start < 0) return undefined
    const turns: TurnState[] = []
    for (let size = 0; start > 0; start--) {
      const next = this.sizedTurn(conversationId, ids[start - 1], limits.turnBytes)
      if (turns.length && size + next.bytes > limits.bytes) break
      size += next.bytes
      turns.unshift(next.turn)
    }
    return { rev: Number(row.rev), turns, earlier: start }
  }

  /** One turn with its items. Past `limit`, its oldest tools say what they did without what they read and wrote. */
  private sizedTurn(conversationId: string, turnId: string, limit: number): { turn: TurnState; bytes: number } {
    const head = (this.db.prepare('SELECT turn FROM turns WHERE conversation_id = ? AND turn_id = ?').get(conversationId, turnId) as Row).turn as string
    const rows = (this.db.prepare('SELECT item FROM items WHERE conversation_id = ? AND turn_id = ? ORDER BY seq').all(conversationId, turnId) as Row[]).map(row => row.item as string)
    let bytes = rows.reduce((sum, row) => sum + Buffer.byteLength(row), Buffer.byteLength(head))
    const items = rows.map((row): TurnItem => {
      const item = JSON.parse(row) as TurnItem
      if (bytes <= limit || !item.tool || !(item.tool.input || item.tool.output || item.tool.diff)) return item
      const { input: _input, output: _output, diff: _diff, ...tool } = item.tool
      const short: TurnItem = { ...item, tool, cut: true }
      bytes -= Buffer.byteLength(row) - Buffer.byteLength(JSON.stringify(short))
      return short
    })
    return { turn: { ...(JSON.parse(head) as Omit<TurnState, 'items'>), items }, bytes }
  }

  /**
   * Everything a reader at `afterRev` has not seen: the committed changes since
   * then (updates to old items included), or a snapshot when the cursor is
   * older than the replay window or missing.
   */
  open(conversationId: string, afterRev?: number, limits?: PageLimits): OpenResult | undefined {
    const row = this.db.prepare('SELECT rev, floor_rev FROM conversations WHERE id = ?').get(conversationId) as Row | undefined
    if (!row) return undefined
    const rev = Number(row.rev)
    if (afterRev === undefined || afterRev < Number(row.floor_rev) || afterRev > rev) {
      return { kind: 'snapshot', rev, state: limits ? this.latest(conversationId, limits)! : this.snapshot(conversationId)! }
    }
    if (limits) {
      const { size } = this.db.prepare('SELECT coalesce(sum(length(CAST(change AS BLOB))), 0) AS size FROM changes WHERE conversation_id = ? AND rev > ?').get(conversationId, afterRev) as Row
      if (Number(size) > limits.tailBytes) {
        const changed = this.db.prepare("SELECT DISTINCT json_extract(change, '$.turnId') AS turn_id FROM changes WHERE conversation_id = ? AND rev > ? AND json_extract(change, '$.turnId') IS NOT NULL").all(conversationId, afterRev) as Row[]
        return { kind: 'snapshot', rev, state: this.latest(conversationId, limits)!, changed: changed.map(row => row.turn_id as string) }
      }
    }
    const rows = this.db.prepare('SELECT rev, at, change FROM changes WHERE conversation_id = ? AND rev > ? ORDER BY rev').all(conversationId, afterRev) as Row[]
    return { kind: 'tail', rev, changes: rows.map(change => ({ conversationId, rev: Number(change.rev), at: Number(change.at), change: JSON.parse(change.change as string) })) }
  }

  // Receipts

  receipt(principal: string, requestId: string): CommandReceipt | undefined {
    const row = this.db.prepare('SELECT receipt FROM receipts WHERE principal = ? AND request_id = ?').get(principal, requestId) as Row | undefined
    return parse<CommandReceipt>(row?.receipt as string)
  }

  saveReceipt(receipt: CommandReceipt) {
    this.db.prepare('INSERT INTO receipts (principal, request_id, receipt, created_at) VALUES (?, ?, ?, ?)')
      .run(receipt.principal, receipt.requestId, JSON.stringify(receipt), receipt.createdAt)
  }

  // Meta: small host-wide values

  meta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined
    return row?.value as string | undefined
  }

  deleteMeta(key: string) {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key)
  }

  setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  // Devices

  devices<T>(): T[] {
    return (this.db.prepare('SELECT record FROM devices ORDER BY paired_at').all() as Row[]).map(row => JSON.parse(row.record as string) as T)
  }

  device<T>(id: string): T | undefined {
    const row = this.db.prepare('SELECT record FROM devices WHERE id = ?').get(id) as Row | undefined
    return parse<T>(row?.record as string)
  }

  saveDevice(id: string, record: unknown, pairedAt: number) {
    this.db.prepare('INSERT INTO devices (id, record, paired_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET record = excluded.record').run(id, JSON.stringify(record), pairedAt)
  }

  deleteDevice(id: string) {
    this.db.prepare('DELETE FROM devices WHERE id = ?').run(id)
  }

  // Outbox

  addEffect(effect: Omit<OutboxEffect, 'state' | 'attempts' | 'updatedAt' | 'result'>): OutboxEffect {
    const existing = this.db.prepare('SELECT id FROM outbox WHERE idempotency_key = ?').get(effect.idempotencyKey) as Row | undefined
    if (existing) return this.effect(existing.id as string)!
    const seq = Number((this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM outbox').get() as Row).seq)
    this.db.prepare('INSERT INTO outbox (id, seq, lane, kind, input, idempotency_key, state, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(effect.id, seq, effect.lane, effect.kind, JSON.stringify(effect.input), effect.idempotencyKey, 'pending', effect.createdAt, effect.createdAt)
    return this.effect(effect.id)!
  }

  effect(id: string): OutboxEffect | undefined {
    const row = this.db.prepare('SELECT * FROM outbox WHERE id = ?').get(id) as Row | undefined
    return row ? toEffect(row) : undefined
  }

  /** The durable input to the original send survives upload expiry and host restarts. */
  savedRequest(conversationId: string, turnId: string): unknown {
    const row = this.db.prepare("SELECT input FROM outbox WHERE lane = ? AND kind = 'save-work-order' AND idempotency_key = ?")
      .get(conversationId, `${turnId}:save-work-order`) as Row | undefined
    return parse(row?.input as string)
  }

  effects(state?: EffectState): OutboxEffect[] {
    const rows = (state
      ? this.db.prepare('SELECT * FROM outbox WHERE state = ? ORDER BY seq').all(state)
      : this.db.prepare('SELECT * FROM outbox ORDER BY seq').all()) as Row[]
    return rows.map(toEffect)
  }

  /** The next effect to run on each lane that has nothing running: one per lane, oldest first. */
  runnableEffects(): OutboxEffect[] {
    const rows = this.db.prepare(`
      SELECT o.* FROM outbox o
      WHERE o.state = 'pending'
        AND o.seq = (SELECT MIN(seq) FROM outbox p WHERE p.lane = o.lane AND p.state IN ('pending', 'running'))
      ORDER BY o.seq`).all() as Row[]
    return rows.map(toEffect)
  }

  setEffectState(id: string, state: EffectState, at: number, result?: unknown) {
    const attempts = state === 'running' ? ', attempts = attempts + 1' : ''
    this.db.prepare(`UPDATE outbox SET state = ?, result = ?, updated_at = ?${attempts} WHERE id = ?`)
      .run(state, result === undefined ? null : JSON.stringify(result), at, id)
  }
}

function toEffect(row: Row): OutboxEffect {
  return {
    id: row.id as string,
    lane: row.lane as string,
    kind: row.kind as EffectKind,
    input: JSON.parse(row.input as string),
    idempotencyKey: row.idempotency_key as string,
    state: row.state as EffectState,
    attempts: Number(row.attempts),
    result: parse(row.result as string | null),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}
