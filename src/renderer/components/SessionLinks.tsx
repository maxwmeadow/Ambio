import { useEffect, useMemo, useState } from 'react'
import type { SessionLink, SessionSender } from '../../shared/agentSessions'

/** The panel and the list know an Ambio chat conversation by its bare id. */
export const rowId = (hostId: string) => hostId.startsWith('chat:') ? hostId.slice('chat:'.length) : hostId

/** Which session started each one in this project, by the ids the list uses. */
export function useSessionLinks(workspaceId: string | undefined): ReadonlyMap<string, string> {
  const [links, setLinks] = useState<SessionLink[]>([])
  useEffect(() => {
    setLinks([])
    if (!workspaceId || !window.ambio?.sessionLinks) return
    let live = true
    let told = false
    const unsubscribe = window.ambio.onSessionLinksChanged(change => { if (live && change.workspaceId === workspaceId) { told = true; setLinks(change.links) } })
    void window.ambio.sessionLinks(workspaceId).then(items => { if (live && !told) setLinks(items) }, () => {})
    return () => { live = false; unsubscribe() }
  }, [workspaceId])
  return useMemo(() => new Map(links.map(link => [rowId(link.id), rowId(link.parentId)])), [links])
}

/** Who wrote a message: the person, the session that sent it, or the lead whose task this is. */
export function Sender({ from, lead }: { from?: SessionSender; lead?: boolean }) {
  if (lead) return <>FROM THE LEAD</>
  return from ? <span className="ambio-inbox__sender" title={from.title}>{from.title}</span> : <>YOU</>
}
