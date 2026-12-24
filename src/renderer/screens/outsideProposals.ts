import { useCallback, useEffect, useRef, useState } from 'react'
import { archdApi } from '../archdEndpoint.ts'

/** What the setup screen needs to know about a proposed map. */
export interface ProposedMap {
  id: string
  round?: { systems?: Array<{ decision: string }> }
}

const POLL_MS = 4000

/** A map someone still has to decide on. */
export const awaitsReview = (proposal: ProposedMap) => !!proposal.round?.systems?.some(system => system.decision === 'pending')

/**
 * Sorts proposed maps by whether they were here when the person started
 * looking: a new one is the map they just asked an agent for, an older one is
 * only worth mentioning.
 */
export function sortProposedMaps(proposals: readonly ProposedMap[], known: ReadonlySet<string>): { arrived?: ProposedMap; waiting?: ProposedMap } {
  const open = proposals.filter(awaitsReview)
  return { arrived: open.find(proposal => !known.has(proposal.id)), waiting: open.find(proposal => known.has(proposal.id)) }
}

/**
 * Maps drafted by an agent Ambio did not start, in a terminal or another app.
 * Nothing here launched it, so its proposal arriving is the only sign.
 * Off while Ambio follows a mapping of its own, whose record says when it is
 * finished.
 */
export function useOutsideProposals(workspaceId: string, active: boolean) {
  const [found, setFound] = useState<{ arrived?: ProposedMap; waiting?: ProposedMap }>({})
  const known = useRef<Set<string>>()
  useEffect(() => {
    setFound({}); known.current = undefined
    if (!active) return
    let current = true
    const refresh = async () => {
      try {
        const response = await fetch(`${archdApi()}/api/architecture-proposals?workspace=${encodeURIComponent(workspaceId)}`)
        if (!response.ok) return
        const proposals = await response.json() as ProposedMap[]
        if (!current) return
        known.current ??= new Set(proposals.map(proposal => proposal.id))
        const next = sortProposedMaps(proposals, known.current)
        setFound(previous => previous.arrived?.id === next.arrived?.id && previous.waiting?.id === next.waiting?.id ? previous : next)
      } catch { /* the daemon may be starting; the next poll retries */ }
    }
    const now = () => { void refresh() }
    now()
    const timer = setInterval(now, POLL_MS)
    window.addEventListener('ambio:proposal', now)
    return () => { current = false; clearInterval(timer); window.removeEventListener('ambio:proposal', now) }
  }, [workspaceId, active])
  /** The person went back from it: it stays offered, without taking the screen again. */
  const setAside = useCallback(() => setFound(({ arrived, waiting }) => {
    if (arrived) known.current?.add(arrived.id)
    return { waiting: arrived ?? waiting }
  }), [])
  return { ...found, setAside }
}
