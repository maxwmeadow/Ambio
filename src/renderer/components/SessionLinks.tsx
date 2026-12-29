import { useEffect, useMemo, useState } from 'react'
import { sessionNewsItems, sessionNewsWords, turnNotice, type SessionLink, type SessionSender } from '../../shared/agentSessions'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useConversationPreferences } from '../store/conversationPreferences'
import { useGraphStore } from '../store/graphStore'
import { Chevron } from './ui/Chevron'
import '../styles/sessionNews.css'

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

/** A turn or message nobody wrote: a finished background task, or what became of other sessions, each opening its conversation. */
export function TurnNotice({ text }: { text: string }) {
  const sessions = useAgentSessionStore(s => s.sessions)
  const workspaceId = useGraphStore(s => s.currentProject?.id)
  const news = sessionNewsItems(text)
  if (!news.length) return <p className="ambio-inbox__notice">{turnNotice(text)}</p>
  return <div className="ambio-session-news">{news.map(item => {
    const id = rowId(item.id), known = !!workspaceId && sessions.some(session => session.id === id || session.team?.some(task => task.rowId === id))
    const words = <><span>Update from</span><span className="ambio-session-news__name"><strong>{item.title}</strong>:</span><span>{sessionNewsWords(item)}</span></>
    return known
      ? <button key={item.id} type="button" title={`Open ${item.title}`} onClick={() => useConversationPreferences.setState({ requested: { workspaceId, threadId: id } })}>{words}<Chevron size={10} /></button>
      : <p key={item.id}>{words}</p>
  })}</div>
}
