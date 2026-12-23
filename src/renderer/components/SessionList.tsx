import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useCheckoutStore } from '../store/checkoutStore'
import { useBranchMapStore } from '../store/branchMapStore'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { renameConversation } from '../store/conversationTitles'
import { SESSION_ACTIONS } from '../../shared/appMenu'
import { useGraphStore } from '../store/graphStore'
import { cursorActivity } from '../canvas/agentCursors'
import { buildSessions, nodeMark, sessionPlace, sessionSentence, sessionTree, type Session, type SessionNode } from './sessionListModel'
import { ConnectorLogo } from './ConnectorLogo'
import { ContextMenu } from './ContextMenu'
import { Chevron } from './ui/Chevron'
import { ConfirmDialog } from './ui/ConfirmDialog'
import '../styles/sessionList.css'
import '../styles/pinnedQuestion.css'

/**
 * Every conversation in this project, nested under the one that started it.
 * This side picks and starts sessions; the panel on the right is only the
 * conversation that is open. Opening one that works on another branch also
 * shows that branch's map.
 */
export function SessionList({ dark = false }: { /** On the editor's dark sidebar. */ dark?: boolean }) {
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const projectRoot = useGraphStore(s => s.currentProject?.rootPath ?? '')
  const cursors = useGraphStore(s => s.agentCursors)
  const published = useAgentSessionStore(s => s.workspaceId === workspaceId ? s.sessions : null)
  const currentId = useAgentSessionStore(s => s.currentId)
  const panelOpen = useAgentSessionStore(s => s.panelOpen)
  const locked = useAgentSessionStore(s => s.locked)
  const folded = useAgentSessionStore(s => s.folded)
  const { hover, toggleFolded } = useAgentSessionStore.getState()
  const checkouts = useCheckoutStore(s => s.snapshot?.checkouts)
  const choices = useConversationPreferences(s => s.items)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Session | null>(null)
  const sessions = useMemo(
    () => buildSessions(published ?? [], checkouts ?? [], projectRoot, id => choices[conversationKey(workspaceId, id)]),
    [published, checkouts, projectRoot, choices, workspaceId],
  )
  const tree = useMemo(() => sessionTree(sessions), [sessions])
  useEffect(() => () => hover(null), [hover])

  const open = (session: Session) => {
    // With a map per branch, the live map says what the Floor shows; the
    // checkouts can still be a moment behind it.
    const maps = useBranchMapStore.getState()
    if ((maps.view?.enabled || !session.onFloor) && session.rootId && session.branch) void maps.showCheckout(workspaceId, session.rootId, session.branch)
    useConversationPreferences.setState({ requested: { workspaceId, threadId: session.id } })
  }
  const describe = (session: Session) => {
    const cursor = cursors[`thread:${session.id}`]
    return `${session.agentName}. ${sessionSentence(session, cursor && cursor.verb !== 'done' ? cursorActivity(cursor) : undefined)}. ${sessionPlace(session)}.`
  }
  const menuSession = menu && sessions.find(session => session.id === menu.id)

  const row = (node: SessionNode) => {
    const { session, children } = node
    const isFolded = folded.has(session.id)
    const mark = nodeMark(node, isFolded)
    const selected = panelOpen && currentId === session.id
    return <li key={session.id}>
      {renaming === session.id
        ? <RenameSession title={session.title} onCancel={() => setRenaming(null)}
            onSave={title => { void renameConversation(workspaceId, session.id, title); setRenaming(null) }} />
        : <div className="ambio-session-row" data-session={session.id} data-state={mark.state} data-selected={selected || undefined}
            style={{ '--agent-ink': session.color } as CSSProperties}
            onPointerEnter={() => hover(session.id)} onPointerLeave={() => hover(null)}
            onContextMenu={event => { event.preventDefault(); setMenu({ id: session.id, x: event.clientX, y: event.clientY }) }}>
            <button type="button" className="ambio-session-row__open" aria-current={selected || undefined}
              aria-label={`${session.title}. ${describe(session)}${session.pinned ? ' Pinned.' : ''}`}
              title={`${session.title}\n${describe(session)}`}
              onFocus={() => hover(session.id)} onBlur={() => hover(null)} onClick={() => open(session)}>
              <ConnectorLogo clientId={session.agent} className="ambio-session-row__logo" onDark={dark || selected} />
              <span className="ambio-session-row__title">{session.title}</span>
            </button>
            {session.pinned && <svg className="ambio-session-row__pin" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2h6l-1 5 2 2H4l2-2ZM8 9v5" /></svg>}
            <button type="button" className="ambio-session-row__more" aria-label={`Actions for ${session.title}`} aria-haspopup="menu"
              onClick={event => { const at = event.currentTarget.getBoundingClientRect(); setMenu({ id: session.id, x: at.left, y: at.bottom + 2 }) }}>⋯</button>
            {children.length > 0 && <button type="button" className="ambio-session-row__fold" aria-expanded={!isFolded}
              aria-label={`${isFolded ? 'Expand' : 'Collapse'} ${session.title}`} onClick={() => toggleFolded(session.id)}><Chevron size={11} expanded={!isFolded} /></button>}
            {mark.questions > 0 && mark.state !== 'needs-you' && <span className="ambio-question-mark" aria-hidden="true">?</span>}
            {mark.state === 'working' && <span className="ambio-session-row__working" aria-hidden="true" />}
            {mark.state === 'needs-you' && <span className="ambio-session-row__asking" aria-hidden="true">{mark.needs > 9 ? '9+' : mark.needs}</span>}
            {mark.state === 'failed' && <span className="ambio-session-row__asking" aria-hidden="true">!</span>}
            {mark.state === 'unread' && <span className="ambio-session-row__unread" aria-hidden="true"><svg viewBox="0 0 14 14"><path d="m3.5 7.2 2.4 2.4 4.6-5" /></svg></span>}
          </div>}
      {children.length > 0 && !isFolded && <ul>{children.map(row)}</ul>}
    </li>
  }

  // A conversation with nothing sent yet: it takes its place once it has.
  const drafting = panelOpen && currentId === null && !locked
  return <nav className="ambio-session-list" aria-label="Sessions in this project">
    {!tree.length && !drafting && <p className="ambio-session-list__empty">No conversations yet.</p>}
    <ul>
      {drafting && <li><div className="ambio-session-row" data-selected>
        <button type="button" className="ambio-session-row__open" aria-current aria-label="New conversation, not sent yet" onClick={() => startSession(workspaceId)}>
          <svg className="ambio-session-row__logo" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v8H7l-3 3v-3H2Z" /></svg>
          <span className="ambio-session-row__title">New conversation</span>
        </button>
      </div></li>}
      {tree.map(row)}
    </ul>
    {menu && menuSession && createPortal(
      <ContextMenu x={menu.x} y={menu.y} label={`Actions for ${menuSession.title}`} onClose={() => setMenu(null)} entries={[
        { label: SESSION_ACTIONS.rename, run: () => setRenaming(menuSession.id) },
        { label: menuSession.pinned ? SESSION_ACTIONS.unpin : SESSION_ACTIONS.pin,
          run: () => useConversationPreferences.getState().setPinned(workspaceId, menuSession.id, !menuSession.pinned) },
        'separator',
        { label: SESSION_ACTIONS.delete, danger: true, disabled: locked || menuSession.state === 'working' || menuSession.state === 'needs-you',
          run: () => setDeleting(menuSession) },
      ]} />,
      document.body,
    )}
    {deleting && createPortal(<ConfirmDialog title="Delete this conversation?" confirmLabel="Delete conversation" onClose={() => setDeleting(null)}
      onConfirm={async () => {
        const { remove } = useAgentSessionStore.getState()
        if (!remove) throw new Error('This project is closing. Open it again to delete the conversation.')
        await remove(deleting.id)
      }}>
      <strong>{deleting.title}</strong> and its messages will be removed. Sheets and code are kept.
    </ConfirmDialog>, document.body)}
  </nav>
}

/** Opens an empty conversation in the agent panel. */
export function startSession(workspaceId: string) {
  if (workspaceId) useConversationPreferences.setState({ requested: { workspaceId, threadId: null } })
}

function RenameSession({ title, onSave, onCancel }: { title: string; onSave: (title: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(title)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus(); input.current?.select() }, [])
  return <form className="ambio-session-list__rename" onSubmit={event => { event.preventDefault(); if (value.trim()) onSave(value.trim()) }}>
    <input ref={input} aria-label="Conversation name" value={value} maxLength={120} onChange={event => setValue(event.target.value)}
      onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onCancel() }} />
    <button type="submit" disabled={!value.trim()}>Save</button>
    <button type="button" onClick={onCancel}>Cancel</button>
  </form>
}
