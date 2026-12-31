/**
 * What the phone keeps from each paired computer, so it opens with the last
 * conversation list and the conversations read recently, offline too: the
 * feed per computer and the recent conversations with their images
 * (keptConversations.ts, which also says how much and how long). Kept in the
 * app's caches folder (not backed up), dropped when the computer is
 * forgotten. A kept conversation resumes from its rev, so the computer sends
 * only what changed (RemoteClient.followConversation).
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { Directory, File, Paths } from 'expo-file-system'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { KeptConversations, safeName as safe, type KeptDisk } from '@shared/remote/keptConversations.ts'
import type { ConversationState } from '@shared/remote/projection.ts'

const WRITE_AFTER_MS = 1200

const root = () => new Directory(Paths.cache, 'ambio-kept')
const folder = (hostId: string) => new Directory(root(), safe(hostId))
const fileOf = (hostId: string, name: string) => new File(folder(hostId), `${name}.json`)

async function read<T>(file: File): Promise<T | undefined> {
  try { return file.exists ? JSON.parse(await file.text()) as T : undefined } catch { return undefined }
}

async function writeNow(file: File, text: string): Promise<boolean> {
  try {
    const dir = file.parentDirectory
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
    if (!file.exists) file.create()
    await file.write(text)
    return true
  } catch { return false /* a cache: the next write tries again */ }
}

/** The conversations kept from each computer. */
const stores = new Map<string, KeptConversations>()
function storeOf(hostId: string) {
  let store = stores.get(hostId)
  if (!store) {
    const at = (path: string) => new File(folder(hostId), ...path.split('/'))
    const disk: KeptDisk = {
      read: async path => { try { const file = at(path); return file.exists ? await file.text() : undefined } catch { return undefined } },
      write: (path, text) => writeNow(at(path), text),
      remove: path => {
        try {
          const file = at(path)
          if (file.exists) file.delete()
          else { const dir = new Directory(folder(hostId), ...path.split('/')); if (dir.exists) dir.delete() }
        } catch { /* already gone */ }
      },
    }
    stores.set(hostId, store = new KeptConversations(disk))
  }
  return store
}

/** Writes wait a moment, so a streaming turn is written once a second rather than on every change. */
interface Pending {
  value: unknown
  write: (value: unknown) => Promise<unknown>
  flush: () => void
  timer?: ReturnType<typeof setTimeout>
}
const waiting = new Map<string, Pending>()
function writeSoon<T>(hostId: string, name: string, value: T, write: (value: T) => Promise<unknown>) {
  const key = `${hostId}/${name}`
  const pending = waiting.get(key)
  if (pending) { pending.value = value; return }
  // Keep the newest snapshot available while native I/O is in flight. If
  // another update lands, write it afterwards so an old write can't win.
  const entry: Pending = { value, write: write as Pending['write'], flush: () => {
    if (entry.timer === undefined) return
    clearTimeout(entry.timer)
    entry.timer = undefined
    const writing = entry.value
    void entry.write(writing).catch(() => {}).then(() => {
      if (waiting.get(key) !== entry) return
      if (entry.value === writing) waiting.delete(key)
      else entry.timer = setTimeout(entry.flush, WRITE_AFTER_MS)
    })
  } }
  entry.timer = setTimeout(entry.flush, WRITE_AFTER_MS)
  waiting.set(key, entry)
}

export function flushKept(hostId: string) {
  for (const [key, entry] of waiting) if (key.startsWith(hostId + '/')) entry.flush()
}

/** Each computer's conversation list as last received, read once at start. */
const feeds = new Map<string, ConversationSummary[]>()

export async function loadKeptFeeds(hostIds: string[]) {
  await Promise.all(hostIds.map(async hostId => {
    const kept = await read<ConversationSummary[]>(fileOf(hostId, 'feed'))
    if (Array.isArray(kept)) feeds.set(hostId, kept)
  }))
  // What was not opened for long goes now, without holding up the start.
  for (const hostId of hostIds) void storeOf(hostId).sweep().catch(() => {})
}

export const keptFeed = (hostId: string) => feeds.get(hostId)

export function keepFeed(hostId: string, conversations: ConversationSummary[]) {
  feeds.set(hostId, conversations)
  writeSoon(hostId, 'feed', conversations, value => writeNow(fileOf(hostId, 'feed'), JSON.stringify(value)))
}

const slot = (conversationId: string) => `c-${safe(conversationId)}`

export async function keptConversation(hostId: string, workspaceId: string, conversationId: string): Promise<ConversationState | undefined> {
  // A write still waiting is newer than the disk, also when it came during the read.
  const pending = () => {
    const state = waiting.get(`${hostId}/${slot(conversationId)}`)?.value as ConversationState | undefined
    return state?.summary.workspaceId === workspaceId ? state : undefined
  }
  if (pending()) return pending()
  const kept = await storeOf(hostId).read(workspaceId, conversationId).catch(() => undefined)
  return pending() ?? kept
}

export function keepConversation(hostId: string, conversationId: string, state: ConversationState) {
  writeSoon(hostId, slot(conversationId), state, value => storeOf(hostId).write(conversationId, value))
}

/**
 * Where an image or file shown in a conversation is kept, so it is read from
 * the computer once. `key` says which one it is; the file keeps its own name.
 */
export function keptFile(hostId: string, conversationId: string, key: string, name: string): File {
  const own = name.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-100).replace(/^[. ]+|[. ]+$/g, '') || 'file'
  const path = storeOf(hostId).mediaPath(conversationId, bytesToHex(sha256(utf8ToBytes(key))).slice(0, 32))
  return new File(folder(hostId), ...path.split('/'), own)
}

/** Moves a file that was read whole to its place. */
export async function keepFile(hostId: string, conversationId: string, from: File, to: File) {
  const dir = to.parentDirectory
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
  if (to.exists) to.delete()
  await from.move(to)
  void storeOf(hostId).addMedia(conversationId, to.size).catch(() => {})
}

/** Text drafts share the computer's private cache and its forget lifecycle.
 * Flush synchronously on navigation/background so an immediate reopen sees the edit. */
export function readDraft(host: string, key: string): string | undefined {
  try {
    const file = fileOf(host, key)
    if (file.exists) return file.textSync()
  } catch { /* unavailable cache */ }
  return undefined
}

export function writeDraft(host: string, key: string, text: string | undefined) {
  try {
    const dir = folder(host)
    const file = fileOf(host, key)
    if (text === undefined) {
      if (file.exists) file.delete()
      return
    }
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
    if (!file.exists) file.create()
    file.writeSync(text)
  } catch { /* keep the draft on screen when storage is unavailable */ }
}

/** Forgetting a computer drops what was kept from it. */
export function dropKept(hostId: string) {
  feeds.delete(hostId)
  stores.get(hostId)?.close()
  stores.delete(hostId)
  for (const [key, pending] of waiting) if (key.startsWith(`${hostId}/`)) { clearTimeout(pending.timer); waiting.delete(key) }
  try { const dir = folder(hostId); if (dir.exists) dir.delete() } catch { /* already gone */ }
}
