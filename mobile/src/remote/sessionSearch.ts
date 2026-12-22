import { useEffect, useState } from 'react'
import type { ConversationHit } from '@shared/conversationSearch.ts'
import { SEARCH_QUERY_MAX } from '@shared/conversationSearch.ts'
import type { HostHit } from '@shared/remote/sessionSearch.ts'
import { useComputers } from './connection'

/**
 * What the connected computers find in their conversations' messages. One that
 * cannot answer (not connected, or an Ambio from before message search) adds
 * nothing, and its conversations are still found by title.
 */
export function useMessageSearch(query: string): { hits: HostHit[]; searching: boolean } {
  const { computers } = useComputers()
  const asked = query.trim().slice(0, SEARCH_QUERY_MAX)
  const online = computers.filter(entry => entry.client && entry.state.status.kind === 'online')
  const hosts = online.map(entry => entry.paired.host.id).join('\n')
  const [found, setFound] = useState<{ asked: string; hosts: string; hits: HostHit[] }>({ asked: '', hosts: '', hits: [] })
  useEffect(() => {
    if (!asked) return
    let current = true
    const timer = setTimeout(() => {
      void Promise.all(online.map(({ paired, client }) => client!.request<{ hits: ConversationHit[] }>('conversation.search', { query: asked })
        .then(result => result.hits.map(hit => ({ ...hit, hostId: paired.host.id })), () => [])))
        .then(hits => { if (current) setFound({ asked, hosts, hits: hits.flat() }) })
    }, 120)
    return () => { current = false; clearTimeout(timer) }
    // The computers are described by `hosts`.
  }, [asked, hosts])
  const settled = found.asked === asked && found.hosts === hosts
  return { hits: asked && settled ? found.hits : [], searching: !!asked && !settled }
}
