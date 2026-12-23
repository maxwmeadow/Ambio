import { useMemo, useState, useSyncExternalStore } from 'react'
import { archiveStamp, sessionKey, type Placement, type Session } from '@shared/remote/liveInbox.ts'
import type { RemoteClient } from '@shared/remote/client/remoteClient.ts'
import { readDraft, writeDraft } from './cache'

/** This phone's filing choices live beside each computer's drafts and disappear on unpair. */
export function useFiling(hosts: string[]) {
  const [revision, refresh] = useState(0)
  const ids = JSON.stringify(hosts)
  const current = useMemo(() => load(JSON.parse(ids)), [ids, revision])
  function file(item: Session, value?: Placement) {
    const entries = current.get(item.hostId)
    if (!entries) return
    const next = { ...entries }
    if (value) next[sessionKey(item)] = value === 'pinned' ? value : archiveStamp(item)
    else delete next[sessionKey(item)]
    writeDraft(item.hostId, 'inbox', JSON.stringify(next))
    refresh(n => n + 1)
  }
  function placement(item: Session): Placement | undefined {
    const saved = current.get(item.hostId)?.[sessionKey(item)]
    return saved === 'pinned' ? saved : saved === archiveStamp(item) ? 'archived' : undefined
  }
  return { file, placement }
}

function load(hosts: string[]) {
  const byHost = new Map<string, Record<string, string>>()
  for (const host of hosts) {
    let entries: Record<string, string> = {}
    try {
      const saved = JSON.parse(readDraft(host, 'inbox') ?? '{}')
      if (saved && typeof saved === 'object') entries = saved
    } catch { /* Ignore incomplete writes. */ }
    byHost.set(host, entries)
  }
  return byHost
}

// The host closes an answered request without echoing its contents. Keep a small
// receipt for this connection, only after the host has accepted the answer.
export interface Receipt { conversationId: string; turnId: string; id: string; question: string; text: string; /** The agent carried on without it: shown until the conversation itself says it arrived. */ pinned?: { about?: string } }
const receipts = new WeakMap<RemoteClient, Receipt[]>()
const changes = new Set<() => void>()
function subscribe(callback: () => void) {
  changes.add(callback)
  return () => { changes.delete(callback) }
}
export function rememberAnswer(client: RemoteClient, receipt: Receipt) {
  receipts.set(client, [...(receipts.get(client) ?? []).slice(-49), receipt])
  for (const callback of changes) callback()
}
export function useAnswers(client?: RemoteClient) {
  return useSyncExternalStore(subscribe, () => client ? receipts.get(client) : undefined)
}
