import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useCheckoutStore } from '../store/checkoutStore'
import { useBranchMapStore } from '../store/branchMapStore'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { SESSION_STRIP_ACTIONS } from '../../shared/appMenu'
import { ContextMenu } from './ContextMenu'
import { useGraphStore } from '../store/graphStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { cursorActivity } from '../canvas/agentCursors'
import {
  buildStripSessions, plainLine, sessionPlace, sessionSentence, sessionStateWord, sessionStatus, sessionTime, visibleSessions, type StripSession,
} from './sessionStripModel'
import { branchLabel } from './branchMapModel'
import { ConnectorLogo } from './ConnectorLogo'
import '../styles/sessionStrip.css'

/** Asks the toolbar to fold the agent panel away. */
export const CLOSE_AGENT_PANEL = 'ambio:close-agent-panel'

/**
 * One square per conversation, beside the map (layout B). It stays when the
 * panel folds away, so the map can take the window and every session is
 * still in view. A square opens its conversation and, for a session on
 * another branch, shows that branch's map.
 */
export function SessionStrip() {
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const projectRoot = useGraphStore(s => s.currentProject?.rootPath ?? '')
  const cursors = useGraphStore(s => s.agentCursors)
  // The strip belongs to the map: in Code it would sit over the editor.
  const codeOpen = useSourcePreviewStore(s => s.visible && s.workspaceId === workspaceId)
  const published = useAgentSessionStore(s => s.workspaceId === workspaceId ? s.sessions : null)
  const currentId = useAgentSessionStore(s => s.currentId)
  const panelOpen = useAgentSessionStore(s => s.panelOpen)
  const hover = useAgentSessionStore(s => s.hover)
  const checkouts = useCheckoutStore(s => s.snapshot?.checkouts)
  const switching = useBranchMapStore(s => s.switching)
  const choices = useConversationPreferences(s => s.items)
  const setRail = useConversationPreferences(s => s.setRail)
  const [card, setCard] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  // Elapsed times tick each second while a card is open, otherwise slowly.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), card ? 1000 : 30_000)
    return () => clearInterval(timer)
  }, [card])
  const sessions = useMemo(
    () => published ? buildStripSessions(published, checkouts ?? [], projectRoot, now, id => choices[conversationKey(workspaceId, id)]) : [],
    [published, checkouts, projectRoot, now, choices, workspaceId],
  )
  const { shown, more } = visibleSessions(sessions)
  // A session that starts needing the person says so once, with a nudge.
  const previous = useRef(new Map<string, StripSession['state']>())
  const [alerting, setAlerting] = useState<Set<string>>(new Set())
  useEffect(() => {
    const raised: string[] = []
    for (const session of sessions) {
      const was = previous.current.get(session.id)
      if (session.state === 'needs-you' && was && was !== 'needs-you') raised.push(session.id)
    }
    previous.current = new Map(sessions.map(session => [session.id, session.state]))
    if (!raised.length) return
    setAlerting(current => new Set([...current, ...raised]))
    const timer = setTimeout(() => setAlerting(current => new Set([...current].filter(id => !raised.includes(id)))), 1400)
    return () => clearTimeout(timer)
  }, [sessions])
  useEffect(() => () => hover(null), [hover])
  // The map's own top-right controls (minimap, view) make room for the strip.
  const visible = !!workspaceId && sessions.length > 0 && !codeOpen
  useLayoutEffect(() => {
    if (!visible) return
    const style = document.documentElement.style
    style.setProperty('--session-strip-space', '70px')
    return () => { style.removeProperty('--session-strip-space') }
  }, [visible])

  if (!visible) return null

  const open = (session: StripSession) => {
    if (panelOpen && currentId === session.id) {
      window.dispatchEvent(new Event(CLOSE_AGENT_PANEL))
      return
    }
    if (!session.onFloor && session.rootId && session.branch) void useBranchMapStore.getState().showCheckout(workspaceId, session.rootId, session.branch)
    useConversationPreferences.setState({ requested: { workspaceId, threadId: session.id } })
  }
  const openMore = () => {
    const hidden = sessions.filter(session => !shown.includes(session)).sort((a, b) => b.lastAt - a.lastAt)[0]
    if (hidden) useConversationPreferences.setState({ requested: { workspaceId, threadId: hidden.id } })
  }
  const describe = (session: StripSession) => `${session.agentName}, ${session.title}. ${sessionSentence(session)}. ${sessionPlace(session)}.`
  const showMenu = (session: StripSession, x: number, y: number) => { setCard(null); setMenu({ id: session.id, x, y }) }
  const menuSession = menu && sessions.find(session => session.id === menu.id)
  const activityOf = (session: StripSession) => {
    const cursor = cursors[`thread:${session.id}`]
    return cursor && cursor.verb !== 'done' ? cursorActivity(cursor) : undefined
  }

  return (
    <nav className="ambio-session-strip nodrag nowheel" aria-label="Agent sessions" data-panel-open={panelOpen || undefined}>
      <span className="ambio-session-strip__heading" aria-hidden="true">Agents</span>
      {shown.map(session => {
        const selected = panelOpen && currentId === session.id
        const arriving = !!switching && switching.branch === session.branch && !switching.arrivedAt && !session.onFloor
        const status = sessionStatus(session, activityOf(session))
        const time = sessionTime(session, now)
        const preview = status ? '' : plainLine(session.reply, 160)
        const word = sessionStateWord(session.state)
        return (
          <div key={session.id} className="ambio-session-strip__slot" data-session={session.id} style={{ '--agent-ink': session.color } as React.CSSProperties}
            onPointerEnter={() => { setCard(session.id); hover(session.id) }}
            onPointerLeave={() => { setCard(current => current === session.id ? null : current); hover(null) }}>
            <button type="button" className="ambio-session-strip__square"
              data-state={session.state} data-floor={session.onFloor ? 'here' : 'elsewhere'}
              data-selected={selected || undefined} data-alert={alerting.has(session.id) || undefined}
              data-switching={arriving || undefined} data-pinned={session.pinned || undefined}
              aria-label={`${describe(session)}${session.pinned ? ' Pinned.' : ''}`} aria-pressed={selected}
              onContextMenu={event => { event.preventDefault(); showMenu(session, event.clientX, event.clientY) }}
              onKeyDown={event => {
                if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
                  event.preventDefault()
                  const box = event.currentTarget.getBoundingClientRect()
                  showMenu(session, box.left, box.bottom)
                }
              }}
              onFocus={() => { setCard(session.id); hover(session.id) }}
              onBlur={() => { setCard(current => current === session.id ? null : current); hover(null) }}
              onClick={() => open(session)}>
              <ConnectorLogo clientId={session.agent} className="ambio-session-strip__glyph" />
              {session.pinned && <span className="ambio-session-strip__tack" aria-hidden="true" />}
              {session.state === 'working' && <span className="ambio-session-strip__pulse" aria-hidden="true" />}
              {session.state === 'needs-you' && <span className="ambio-session-strip__count" aria-hidden="true">{session.needs > 9 ? '9+' : session.needs}</span>}
              {session.state === 'unread' && <span className="ambio-session-strip__ready" aria-hidden="true" />}
              {session.state === 'failed' && <span className="ambio-session-strip__failed" aria-hidden="true">!</span>}
            </button>
            {word && <span className="ambio-session-strip__word" data-state={session.state} aria-hidden="true">{word}</span>}
            {/* A team's lead: one dot per task in its agent's colour, pulsing while it works. */}
            {!!session.team?.length && <span className="ambio-session-strip__team" aria-hidden="true">
              {session.team.slice(0, 6).map((member, index) => <span key={index} title={`${member.agentName}: ${member.title}`} data-working={member.working || undefined} style={{ '--member-ink': member.color } as React.CSSProperties} />)}
            </span>}
            {!session.onFloor && session.branch && <span className="ambio-session-strip__branch" aria-hidden="true" title={session.branch}>{branchLabel(session.branch)}</span>}
            {card === session.id && !menu && (
              <div className="ambio-session-strip__card" role="tooltip">
                <div className="ambio-session-strip__card-head">
                  <ConnectorLogo clientId={session.agent} className="ambio-session-strip__card-logo" />
                  <strong>{session.title}</strong>
                  {time && <time data-unread={session.state === 'unread' || undefined}>{time}</time>}
                </div>
                {!session.onFloor && session.branch && <p className="ambio-session-strip__card-branch">{branchLabel(session.branch)}</p>}
                {status && <p className="ambio-session-strip__card-status" data-tone={status.tone}>{status.text}</p>}
                {preview && <p className="ambio-session-strip__card-preview">{preview}</p>}
              </div>
            )}
          </div>
        )
      })}
      {/* In the body: the strip's own slide-in makes it a containing block, so
          a menu drawn inside it would be placed against the strip. */}
      {menu && menuSession && createPortal(
        <ContextMenu x={menu.x} y={menu.y} label={`${menuSession.title} on the strip`} onClose={() => setMenu(null)} entries={[
          { label: SESSION_STRIP_ACTIONS.open, run: () => open(menuSession) },
          'separator',
          menuSession.pinned
            ? { label: SESSION_STRIP_ACTIONS.unpin, run: () => setRail(workspaceId, menuSession.id, null) }
            : { label: SESSION_STRIP_ACTIONS.pin, run: () => setRail(workspaceId, menuSession.id, 'pinned') },
          { label: SESSION_STRIP_ACTIONS.remove, run: () => { hover(null); setRail(workspaceId, menuSession.id, 'hidden') } },
        ]} />,
        document.body,
      )}
      {more > 0 && (
        <button type="button" className="ambio-session-strip__more" onClick={openMore}
          aria-label={`${more} more conversation${more === 1 ? '' : 's'}`} title="Open the most recent of the rest">+{more}</button>
      )}
    </nav>
  )
}
