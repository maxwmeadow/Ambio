import { useEffect, useMemo, useRef } from 'react'
import { useAgentPermissionStore } from '../store/agentPermissionStore'
import { allAsks, askActions, askingAgent, askWords, openAsk, useAgentAskStore } from '../store/agentAskStore'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useGraphStore } from '../store/graphStore'
import { raiseDecision, resolveInterruption } from '../store/interruptionStore'

const NOTICE = (id: string) => `agent-ask:${id}`

/**
 * An agent that waits on the person is asked about where the person is: on
 * its cursor when that is on the map in front, in its conversation when that
 * is open, and otherwise here, as a "needs you" notice. Renders nothing.
 */
export function AgentAskNotices({ mapInFront }: { mapInFront: boolean }) {
  const published = useAgentAskStore(state => state.asks)
  const onCursor = useAgentAskStore(state => state.onCursor)
  const requests = useAgentPermissionStore(state => state.requests)
  const reading = useAgentSessionStore(state => state.panelOpen ? state.currentId : null)
  const asks = useMemo(() => allAsks(published, requests), [published, requests])

  // Its cursor stays on the map, or comes back to it, for as long as it asks.
  useEffect(() => {
    useGraphStore.getState().showAgentsWaiting(asks.flatMap(ask => ask.rowId ? { threadId: ask.rowId, client: ask.agent, rootPath: ask.rootPath } : []))
  }, [asks])

  const raised = useRef(new Set<string>())
  useEffect(() => {
    const wanted = asks.filter(ask => !(mapInFront && onCursor.has(ask.id)) && !(ask.rowId && ask.rowId === reading))
    const ids = new Set(wanted.map(ask => ask.id))
    for (const id of raised.current) if (!ids.has(id)) { resolveInterruption(NOTICE(id)); raised.current.delete(id) }
    // The cursor takes a moment to be drawn: a notice that would only flash is not raised.
    const timer = setTimeout(() => {
      for (const ask of wanted) {
        if (raised.current.has(ask.id)) continue
        raised.current.add(ask.id)
        const { text, code } = askWords(ask)
        raiseDecision(NOTICE(ask.id), `${askingAgent(ask)} is asking: ${text}`, ask.conversation, askActions(ask), {
          agent: ask.agent, code, createdAt: ask.request?.askedAt,
          ...(ask.rowId ? { open: { label: 'Open the conversation', run: () => openAsk(ask) } } : {}),
        })
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [asks, onCursor, mapInFront, reading])
  useEffect(() => () => { for (const id of raised.current) resolveInterruption(NOTICE(id)); raised.current.clear() }, [])
  return null
}
