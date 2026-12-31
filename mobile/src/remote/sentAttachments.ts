import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { base64Bytes, REMOTE_ATTACHMENT_MAX_BYTES, UPLOAD_CHUNK_BYTES, type SentAttachmentChunk } from '@shared/remote/attachments.ts'
import type { RemoteClient } from '@shared/remote/client/remoteClient.ts'
import { keepFile, keptFile } from './cache'

/** A position on a sent message is stable even when two photos have the same name. */
export interface Address { conversationId: string; turnId: string; position: number }
const keyOf = ({ conversationId, turnId, position }: Address) => JSON.stringify([conversationId, turnId, position])

// Keep URIs, never base64, per paired computer. The OS may evict a cached file.
const caches = new WeakMap<RemoteClient, Map<string, File>>()
const pending = new WeakMap<RemoteClient, Map<string, Promise<File>>>()

function remember(client: RemoteClient, address: Address, file: File) {
  let files = caches.get(client)
  if (!files) caches.set(client, files = new Map())
  files.set(keyOf(address), file)
  if (files.size > 100) files.delete(files.keys().next().value!)
}

/** The picker already gave us a local copy. Show it as soon as send succeeds. */
export function rememberSent(client: RemoteClient, conversationId: string, turnId: string, items: readonly { uri: string }[]) {
  items.forEach(({ uri }, position) => remember(client, { conversationId, turnId, position }, new File(uri)))
}

export function cachedFile(client: RemoteClient, address: Address, name: string) {
  const file = caches.get(client)?.get(keyOf(address))
  if (file?.exists) return file
  // Its name is kept, with the extension Open In needs.
  const kept = keptFile(client.hostId, address.conversationId, keyOf(address), name)
  return kept.exists ? kept : undefined
}

async function part(client: RemoteClient, address: Address, index: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.request<SentAttachmentChunk>('attachment.read', { ...address, index })
    } catch (error) {
      if ((error as { code?: string })?.code !== 'rate-limited' || attempt >= 4) throw error
      await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
    }
  }
}

// A long transcript mounts many thumbnails at once. Leave the connection free for chat.
const waiting: (() => void)[] = []
let active = 0

async function download(client: RemoteClient, address: Address, name: string) {
  if (active < 3) active++
  else await new Promise<void>(resume => waiting.push(resume))
  try {
    return cachedFile(client, address, name) ?? await readFile(client, address, name)
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

async function readFile(client: RemoteClient, address: Address, name: string) {
  const kept = keptFile(client.hostId, address.conversationId, keyOf(address), name)
  const folder = new Directory(Paths.cache, 'sent-' + randomUUID())
  const file = new File(folder, 'part')
  folder.create()
  try {
    let size: number | undefined
    for (let index = 0; ; index++) {
      const chunk = await part(client, address, index)
      size ??= chunk.size
      const left = size - index * UPLOAD_CHUNK_BYTES
      if (!Number.isSafeInteger(size) || size < 0 || size > REMOTE_ATTACHMENT_MAX_BYTES || chunk.size !== size ||
          chunk.index !== index || base64Bytes(chunk.data) !== Math.min(left, UPLOAD_CHUNK_BYTES)) {
        throw new Error('Incomplete attachment')
      }
      await file.write(chunk.data, { encoding: 'base64', append: index > 0 })
      if (left <= UPLOAD_CHUNK_BYTES) break
    }
    if (file.size !== size) throw new Error('Incomplete attachment')
    await keepFile(client.hostId, address.conversationId, file, kept)
    remember(client, address, kept)
    return kept
  } finally {
    folder.delete()
  }
}

/** The thumbnail and full-screen viewer share the same transfer. */
export function fetchFile(client: RemoteClient, address: Address, name: string): Promise<File> {
  const cached = cachedFile(client, address, name)
  if (cached) return Promise.resolve(cached)
  let loads = pending.get(client)
  if (!loads) pending.set(client, loads = new Map())
  const key = keyOf(address)
  const underway = loads.get(key)
  if (underway) return underway
  const task = download(client, address, name).finally(() => loads.delete(key))
  loads.set(key, task)
  return task
}
