/**
 * Images agents put in their replies, read from the computer they are on
 * (src/shared/remote/replyImages.ts). One cache per computer, kept by path.
 */
import { useEffect, useState } from 'react'
import { ReplyImageCache, type LoadedReplyImage, type ReplyImageChunk } from '@shared/remote/replyImages.ts'
import { useConnection } from './connection'

type Client = NonNullable<ReturnType<typeof useConnection>['client']>

const caches = new WeakMap<Client, ReplyImageCache>()

function cacheFor(client: Client): ReplyImageCache {
  let cache = caches.get(client)
  if (!cache) {
    cache = new ReplyImageCache(request => client.request<ReplyImageChunk>('image.read', request))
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
    if (!online) return
    let current = true
    setLoaded(undefined)
    void cache.load(path, { conversationId, turnId, src }).then(result => { if (current) setLoaded(result) })
    return () => { current = false }
  }, [client, online, path, src, conversationId, turnId])
  return loaded
}
