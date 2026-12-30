import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { sessionNewsItems, sessionNewsParts, turnNotice, type SessionLink, type SessionSender } from '../../shared/agentSessions'
import { isResumeMessage } from '../../shared/agentResume'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useConversationPreferences } from '../store/conversationPreferences'
import { useGraphStore } from '../store/graphStore'
import { AgentMessageContent } from './AgentMessageContent'
import { Chevron } from './ui/Chevron'
import '../styles/sessionNews.css'

/** The panel and the list know an Ambio chat conversation by its bare id. */
export const rowId = (hostId: string) => hostId.startsWith('chat:') ? hostId.slice('chat:'.length) : hostId

/** Which session started each one in this project, by the ids the list uses. */
export function useSessionLinks(workspaceId: string | undefined): ReadonlyMap<string, { parentId: string; client?: string }> {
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
  return useMemo(() => new Map(links.map(link => [rowId(link.id), { parentId: rowId(link.parentId), client: link.client }])), [links])
}

/** Opens another conversation of this project by its host's id, where the list has it. */
function useOpenSession(): (hostId: string) => (() => void) | undefined {
  const sessions = useAgentSessionStore(s => s.sessions)
  const workspaceId = useGraphStore(s => s.currentProject?.id)
  const here = useAgentSessionStore(s => s.currentId)
  return hostId => {
    const id = rowId(hostId)
    return workspaceId && id !== here && sessions.some(session => session.id === id || session.team?.some(task => task.rowId === id))
      ? () => useConversationPreferences.setState({ requested: { workspaceId, threadId: id } }) : undefined
  }
}

/** What another agent, a session or a team's lead, wrote to this one: its name, which opens its conversation, and its words, set apart from the person's own. */
export function AgentLetter({ text, from, tools, children }: { text: string; from?: SessionSender; tools?: ReactNode; children?: ReactNode }) {
  const open = useOpenSession()(from?.id ?? '')
  const [whole, setWhole] = useState(false)
  const [long, setLong] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = body.current
    if (!element || whole) return
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 2)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, whole])
  const name = from ? <><span>From</span><strong>{from.title}</strong></> : <span>From the lead</span>
  return <section className="ambio-letter" aria-label={from ? `Message from ${from.title}` : 'Message from the lead'}>
    <header>
      {open ? <button type="button" className="ambio-letter__from" title={`Open ${from!.title}`} onClick={open}>{name}<Chevron size={10} /></button>
        : <span className="ambio-letter__from" title={from?.title}>{name}</span>}
      {tools}
    </header>
    <div ref={body} className="ambio-letter__body" data-folded={!whole || undefined} data-long={long || undefined}><AgentMessageContent text={text} mapLinks={false} /></div>
    {(long || whole) && <button type="button" className="ambio-letter__more" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? 'Show less' : 'Show all'}</button>}
    {children}
  </section>
}

/** A turn or message nobody wrote: a finished background task, or what became of other sessions, each opening its conversation. */
export function TurnNotice({ text }: { text: string }) {
  const openSession = useOpenSession()
  // Usage reset and it goes on: the new turn says that by itself.
  if (isResumeMessage(text)) return null
  const news = sessionNewsItems(text)
  if (!news.length) return <p className="ambio-inbox__notice">{turnNotice(text)}</p>
  return <div className="ambio-session-news">{news.map(item => {
    const open = openSession(item.id)
    const { before, title, after } = sessionNewsParts(item)
    const words = <><span>{before}</span><span className="ambio-session-news__name"><strong>{title}</strong><span>{after}</span></span></>
    return open
      ? <button key={item.id} type="button" title={`Open ${item.title}`} onClick={open}>{words}<Chevron size={10} /></button>
      : <p key={item.id}>{words}</p>
  })}</div>
}
