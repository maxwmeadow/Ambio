/**
 * What the phone keeps from each paired computer, so it opens with the last
 * conversation list and the conversations read recently, offline too: the
 * feed per computer and the recent conversations' state. Kept in the app's
 * caches folder (not backed up), dropped when the computer is forgotten. A
 * kept conversation resumes from its rev, so the computer sends only what
 * changed (RemoteClient.followConversation).
 */
import { Directory, File, Paths } from 'expo-file-system'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import type { ConversationState } from '@shared/remote/projection.ts'

/** Conversations kept per computer; the least recently opened go first. */
const KEEP = 40
const WRITE_AFTER_MS = 1200

const root = () => new Directory(Paths.cache, 'ambio-kept')
const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, char => `~${char.charCodeAt(0).toString(16)}`)
const folder = (hostId: string) => new Directory(root(), safe(hostId))
const fileOf = (hostId: string, name: string) => new File(folder(hostId), `${name}.json`)

async function read<T>(file: File): Promise<T | undefined> {
  try { return file.exists ? JSON.parse(await file.text()) as T : undefined } catch { return undefined }
}

async function writeNow(hostId: string, name: string, value: unknown) {
  try {
    const dir = folder(hostId)
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
    const file = fileOf(hostId, name)
    if (!file.exists) file.create()
    await file.write(JSON.stringify(value))
  } catch { /* a cache: the next write tries again */ }
}

/** Writes wait a moment, so a streaming turn is written once a second rather than on every change. */
interface Pending {
  value: unknown
  flush: () => void
  timer?: ReturnType<typeof setTimeout>
}
const waiting = new Map<string, Pending>()
function writeSoon(hostId: string, name: string, value: unknown) {
  const key = `${hostId}/${name}`
  const pending = waiting.get(key)
  if (pending) { pending.value = value; return }
  // Keep the newest snapshot available while native I/O is in flight. If
  // another update lands, write it afterwards so an old write can't win.
  const entry: Pending = { value, flush: () => {
    if (entry.timer === undefined) return
    clearTimeout(entry.timer)
    entry.timer = undefined
    const writing = entry.value
    void writeNow(hostId, name, writing).then(() => {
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
}

export const keptFeed = (hostId: string) => feeds.get(hostId)

export function keepFeed(hostId: string, conversations: ConversationSummary[]) {
  feeds.set(hostId, conversations)
  writeSoon(hostId, 'feed', conversations)
}

export async function keptConversation(hostId: string, workspaceId: string, conversationId: string) {
  const name = 'c-' + safe(conversationId)
  const pending = () => waiting.get(hostId + '/' + name)?.value as ConversationState | undefined
  const disk = pending() ?? await read<ConversationState>(fileOf(hostId, name))
  const state = pending() ?? disk
  if (state?.summary?.id !== conversationId || state.summary.workspaceId !== workspaceId ||
      !Number.isSafeInteger(state.rev) || !Array.isArray(state.turns) || !Array.isArray(state.attention)) return
  return state
}

/** Which conversations are kept, most recently opened first. */
const orders = new Map<string, Promise<string[]>>()
function orderOf(hostId: string) {
  let order = orders.get(hostId)
  if (!order) {
    order = read<string[]>(fileOf(hostId, 'kept')).then(list =>
      Array.isArray(list) ? list.filter(id => typeof id === 'string') : [])
    orders.set(hostId, order)
  }
  return order
}

export function keepConversation(hostId: string, conversationId: string, state: ConversationState) {
  writeSoon(hostId, `c-${safe(conversationId)}`, state)
  const kept = orderOf(hostId)
  void kept.then(order => {
    if (orders.get(hostId) !== kept || order[0] === conversationId) return
    const index = order.indexOf(conversationId)
    if (index >= 0) order.splice(index, 1)
    order.unshift(conversationId)
    for (const dropped of order.splice(KEEP)) {
      const key = hostId + '/c-' + safe(dropped)
      clearTimeout(waiting.get(key)?.timer)
      waiting.delete(key)
      try { const file = fileOf(hostId, `c-${safe(dropped)}`); if (file.exists) file.delete() } catch { /* already gone */ }
    }
    writeSoon(hostId, 'kept', [...order])
  })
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
  orders.delete(hostId)
  for (const [key, pending] of waiting) if (key.startsWith(`${hostId}/`)) { clearTimeout(pending.timer); waiting.delete(key) }
  try { const dir = folder(hostId); if (dir.exists) dir.delete() } catch { /* already gone */ }
}
