import { useEffect, useRef, useState } from 'react'
import { useGraphStore } from '../store/graphStore'

/**
 * Whether Infrastructure has something to look at while its list is closed:
 * finds waiting to be confirmed, or something in use that looks wrong. A new
 * find pulses once, like a file arriving in Unsorted.
 */
export function useInfraNotice(): { alert: boolean; found: number; pulse: number } {
  const nodes = useGraphStore(s => s.infraNodes)
  const contents = useGraphStore(s => s.infraContents)
  const proposalKey = useGraphStore(s => s.infraProposalKey)
  const [pulse, setPulse] = useState(0)
  const seen = useRef(proposalKey)
  useEffect(() => {
    if (proposalKey === seen.current) return
    seen.current = proposalKey
    setPulse(proposalKey)
    const timer = window.setTimeout(() => setPulse(0), 1400)
    return () => window.clearTimeout(timer)
  }, [proposalKey])
  const wrong = new Set(contents.filter(item => typeof item.detail?.warning === 'string').map(item => item.infraId))
  return {
    alert: nodes.some(node => node.status !== 'dismissed' && node.status !== 'proposed' && wrong.has(node.id)),
    found: nodes.filter(node => node.status === 'proposed').length,
    pulse,
  }
}
