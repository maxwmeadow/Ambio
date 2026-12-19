import { useIsFocused } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { newBoundary, type ReadCursor } from '@shared/remote/readMarker.ts'
import type { ConversationState } from '@shared/remote/projection.ts'
import { readDraft, writeDraft } from './cache'
import { useConnection } from './connection'

/** Freeze one boundary per visit. A cached snapshot may predate the reply. */
export function useReadMarker(id: string | undefined, state: ConversationState | undefined, stale: boolean, covered: boolean, away: boolean) {
  const { client, paired, status } = useConnection()
  const focused = useIsFocused()
  const [active, setActive] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', value => setActive(value === 'active'))
    return () => sub.remove()
  }, [])
  const host = paired?.host.id
  const visible = focused && active && !covered
  const key = useMemo(() => id && 'read-' + bytesToHex(sha256(utf8ToBytes(id))), [id])
  const latest = state?.turns.at(-1)
  const ready = !!latest && !stale && status.kind === 'online' && visible && state?.summary.id === id
  const [visit, setVisit] = useState<{ key: string; host: string; marker: ReturnType<typeof newBoundary> }>()
  useEffect(() => {
    if (!visible) { setVisit(undefined); return }
    if (!ready || !host || !key || !state || (visit?.key === key && visit.host === host)) return
    let seen: ReadCursor | undefined
    try { seen = JSON.parse(readDraft(host, key) ?? 'null') } catch { /* no cursor */ }
    setVisit({ key, host, marker: newBoundary(state.turns, seen) })
  }, [visible, ready, host, key, state, visit])

  const lastId = latest?.id
  const ended = !!latest?.ended
  const endedAt = state?.summary.lastEndedAt
  useEffect(() => {
    if (!ready || !host || !key || !lastId || away || !client) return
    // Allow layout and keyboard changes to settle before advancing read state.
    const timer = setTimeout(() => {
      writeDraft(host, key, JSON.stringify({ id: lastId, ended }))
      if (endedAt) client.request('conversation.read', { conversationId: id, endedAt }).catch(() => {})
    }, 350)
    return () => clearTimeout(timer)
  }, [ready, away, client, host, key, id, lastId, ended, endedAt])
  return visit && visit.host === host && visit.key === key ? visit.marker : undefined
}
