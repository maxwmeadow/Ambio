import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationState, TurnState } from '@shared/remote/projection.ts'
import { useConnection } from '../remote/connection'

/** How many turns are drawn when a conversation opens, and how many more each time its top is near. */
const STEP = 12
const NONE: TurnState[] = []

/**
 * The turns a conversation's screen draws: the latest, then older ones as the
 * reader nears the top. Older turns come from what this phone keeps, and from
 * the computer once those run out.
 */
export function useOlderTurns(conversationId: string | undefined, state: ConversationState | undefined) {
  const { client, status } = useConnection()
  const online = status.kind === 'online'
  const all = state?.turns ?? NONE
  const [first, setFirst] = useState<string>()
  const [failed, setFailed] = useState(false)
  /** What to draw once it is here: a turn, or the next few older ones. */
  const [wanted, setWanted] = useState<{ turnId?: string }>()
  const found = all.findIndex(turn => turn.id === first)
  const from = found < 0 ? Math.max(0, all.length - STEP) : found
  const turns = useMemo(() => from ? all.slice(from) : all, [all, from])
  const start = all[from]?.id
  useEffect(() => { if (start && start !== first) setFirst(start) }, [start, first])
  useEffect(() => { setFailed(false) }, [online, conversationId])

  useEffect(() => {
    if (!wanted) return
    const at = wanted.turnId ? all.findIndex(turn => turn.id === wanted.turnId) : from ? Math.max(0, from - STEP) : -1
    if (at < 0) {
      // The whole conversation is here and that turn is not in it.
      if (wanted.turnId && all.length && !state?.earlier) setWanted(undefined)
      return
    }
    setWanted(undefined)
    if (at < from) setFirst(all[at]!.id)
  }, [wanted, all, from, state?.earlier])

  const reading = useRef(0)
  const read = useCallback(async (until?: (state: ConversationState) => boolean): Promise<boolean> => {
    if (!client || !conversationId) return false
    reading.current++
    setFailed(false)
    try {
      await client.loadEarlier(conversationId, until)
      return true
    } catch {
      setFailed(true)
      return false
    } finally {
      reading.current--
    }
  }, [client, conversationId])

  const earlier = state?.earlier ?? 0
  const more = useCallback(() => {
    if (from) setWanted(current => current ?? {})
    else if (earlier && online && !reading.current) void read().then(done => { if (done) setWanted({}) })
  }, [from, earlier, online, read])
  /** Draws a turn, reading back to it first when it is not here. */
  const show = useCallback((turnId: string) => {
    setWanted({ turnId })
    void read(current => current.turns.some(turn => turn.id === turnId))
  }, [read])
  /** Reads the whole conversation, for a search through it. */
  const readAll = useCallback(() => read(current => !current.earlier), [read])

  return { turns, before: earlier + from, failed, more, show, readAll }
}
