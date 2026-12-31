/**
 * Images agents put in their replies, read from the computer they are on
 * (src/shared/remote/replyImages.ts). One cache per computer, kept by path,
 * and on the phone with the conversation, so each is read once.
 */
import { randomUUID } from 'expo-crypto'
import { File, Paths } from 'expo-file-system'
import { useEffect, useState } from 'react'
import { ReplyImageCache, type LoadedReplyImage, type ReplyImageChunk } from '@shared/remote/replyImages.ts'
import { keepFile, keptFile } from './cache'
import { useConnection } from './connection'

type Client = NonNullable<ReturnType<typeof useConnection>['client']>

const caches = new WeakMap<Client, ReplyImageCache>()

const fileFor = (client: Client, { conversationId, turnId, src }: { conversationId: string; turnId: string; src: string }) =>
  keptFile(client.hostId, conversationId, JSON.stringify([turnId, src]), src.split(/[\\/]/).pop() || 'image')

function cacheFor(client: Client): ReplyImageCache {
  let cache = caches.get(client)
  if (!cache) {
    cache = new ReplyImageCache(request => client.request<ReplyImageChunk>('image.read', request), {
      find: async request => { const file = fileFor(client, request); return file.exists ? file.uri : undefined },
      keep: async (request, _type, data) => {
        const part = new File(Paths.cache, `image-${randomUUID()}`)
        const file = fileFor(client, request)
        try {
          part.create()
          await part.write(data, { encoding: 'base64' })
          await keepFile(client.hostId, request.conversationId, part, file)
          return file.uri
        } finally {
          // Moved away when it was kept.
          const left = new File(part.uri)
          if (left.exists && left.uri !== file.uri) left.delete()
        }
      },
    })
    caches.set(client, cache)
  }
  return cache
}

/** Where the image a reply names stands: loading (undefined), ready, missing or failed. */
export function useReplyImage(path: string, src: string, conversationId: string, turnId: string): LoadedReplyImage | undefined {
  const { client, status } = useConnection()
  const online = status.kind === 'online'
  const [loaded, setLoaded] = useState<LoadedReplyImage | undefined>(() => (client ? cacheFor(client).peek(path) : undefined))
  useEffect(() => {
    if (!client) return
    const cache = cacheFor(client)
    const known = cache.peek(path)
    if (known) { setLoaded(known); return }
    if (!online) {
      // Kept from before, it shows without the computer too.
      const file = fileFor(client, { conversationId, turnId, src })
      if (file.exists) setLoaded({ state: 'ready', uri: file.uri, name: file.name })
      return
    }
    let current = true
    setLoaded(undefined)
    void cache.load(path, { conversationId, turnId, src }).then(result => { if (current) setLoaded(result) })
    return () => { current = false }
  }, [client, online, path, src, conversationId, turnId])
  return loaded
}
