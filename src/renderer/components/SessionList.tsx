import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useCheckoutStore } from '../store/checkoutStore'
import { useBranchMapStore } from '../store/branchMapStore'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { renameConversation } from '../store/conversationTitles'
import { SESSION_ACTIONS } from '../../shared/appMenu'
import { useGraphStore } from '../store/graphStore'
import { cursorActivity } from '../canvas/agentCursors'
import { buildSessions, nodeMark, sessionPlace, sessionSentence, sessionTree, type Session, type SessionNode, type TeamRow } from './sessionListModel'
import { delegationLive, delegationMark, delegationOrder, delegationPage, delegationSentence, delegationWords, moreTasksLabel, TASK_PAGE, teamLine } from '../../shared/teamTasks'
import { DelegationDot } from './TeamView'
import { useNow } from './ui/useNow'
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
  const openTeams = useAgentSessionStore(s => s.openTeams)
  const { hover, toggleFolded, toggleTeam } = useAgentSessionStore.getState()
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
  // A delegation is its lead's: it can be renamed, not pinned or deleted.
  const menuTask = menu && !menuSession ? sessions.flatMap(session => session.team ?? []).find(task => task.rowId === menu.id) : undefined
  const openTask = (id: string) => useConversationPreferences.setState({ requested: { workspaceId, threadId: id } })
  const renameForm = (id: string, title: string) => <RenameSession title={title} onCancel={() => setRenaming(null)}
    onSave={name => { void renameConversation(workspaceId, id, name); setRenaming(null) }} />

  const row = (node: SessionNode) => {
    const { session, children } = node
    const isFolded = folded.has(session.id)
    const holds = children.length > 0 || !!session.team
    const mark = nodeMark(node, isFolded)
    const selected = panelOpen && currentId === session.id
    return <li key={session.id}>
      {renaming === session.id
        ? renameForm(session.id, session.title)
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
            {holds && <button type="button" className="ambio-session-row__fold" aria-expanded={!isFolded}
              aria-label={`${isFolded ? 'Expand' : 'Collapse'} ${session.title}`} onClick={() => toggleFolded(session.id)}><Chevron size={11} expanded={!isFolded} /></button>}
            {mark.questions > 0 && mark.state !== 'needs-you' && <span className="ambio-question-mark" aria-hidden="true">?</span>}
            {mark.state === 'working' && <span className="ambio-session-row__working" aria-hidden="true" />}
            {mark.state === 'needs-you' && <span className="ambio-session-row__asking" aria-hidden="true">{mark.needs > 9 ? '9+' : mark.needs}</span>}
            {mark.state === 'failed' && <span className="ambio-session-row__asking" aria-hidden="true">!</span>}
            {mark.state === 'unread' && <span className="ambio-session-row__unread" aria-hidden="true"><svg viewBox="0 0 14 14"><path d="m3.5 7.2 2.4 2.4 4.6-5" /></svg></span>}
          </div>}
      {holds && !isFolded && <ul>
        {session.team && <TeamTasks tasks={session.team} lead={session.title} open={openTeams.has(session.id)} onToggle={() => toggleTeam(session.id)}
          currentId={panelOpen ? currentId : null} onOpen={openTask} onHover={hover} onMenu={(id, x, y) => setMenu({ id, x, y })}
          renaming={task => task.rowId && renaming === task.rowId ? renameForm(task.rowId, task.title) : undefined} />}
        {children.map(row)}
      </ul>}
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
    {menu && menuTask && createPortal(
      <ContextMenu x={menu.x} y={menu.y} label={`Actions for ${menuTask.title}`} onClose={() => setMenu(null)}
        entries={[{ label: SESSION_ACTIONS.rename, run: () => setRenaming(menuTask.rowId!) }]} />,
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

/**
 * What a lead handed out: one line that counts its tasks, on the same tree
 * line as the sessions it started, and the tasks a level deeper once unfolded.
 */
function TeamTasks({ tasks, lead, open, onToggle, currentId, onOpen, onHover, onMenu, renaming }: {
  tasks: TeamRow[]; lead: string; open: boolean; onToggle: () => void
  currentId: string | null; onOpen: (id: string) => void; onHover: (id: string | null) => void
  onMenu: (id: string, x: number, y: number) => void
  /** The form in place of a row being renamed. */
  renaming: (task: TeamRow) => ReactNode
}) {
  const line = teamLine(tasks)
  const now = useNow(open && tasks.some(delegationLive))
  const ordered = delegationOrder(tasks)
  const [limit, setLimit] = useState(TASK_PAGE)
  useEffect(() => { if (!open) setLimit(TASK_PAGE) }, [open])
  const { shown, more } = delegationPage(ordered, limit, task => !!task.rowId && task.rowId === currentId)
  return <li className="ambio-session-team">
    <button type="button" className="ambio-session-team__line" aria-expanded={open} aria-label={`${line.text}, handed out by ${lead}`} data-gold={line.needsYou || undefined} onClick={onToggle}>
      <ConnectorLogo clientId={ordered[0].client ?? ''} className="ambio-session-team__logo" />
      <span>{line.text}</span>
      <Chevron size={11} expanded={open} />
    </button>
    {open && <ul className="ambio-session-team__tasks">{shown.map(task => {
      const id = task.rowId, sentence = delegationSentence(task, now)
      return <li key={task.id}>{renaming(task) ?? <div className="ambio-session-row" data-session={id} data-selected={!!id && id === currentId || undefined} data-over={!delegationLive(task) || undefined}
        onPointerEnter={() => onHover(id ?? null)} onPointerLeave={() => onHover(null)}
        onContextMenu={event => { event.preventDefault(); if (id) onMenu(id, event.clientX, event.clientY) }}>
        <button type="button" className="ambio-session-row__open" disabled={!id} aria-current={!!id && id === currentId || undefined}
          aria-label={`${task.title}. ${task.role}. ${sentence}`} title={`${task.title}\n${task.role}. ${sentence}`} onClick={() => onOpen(id!)}>
          <span className="ambio-session-row__title">{task.title}</span>
        </button>
        <time data-mark={delegationMark(task)}>{delegationWords(task, now, true)}</time>
        {delegationLive(task) && <DelegationDot task={task} />}
      </div>}</li>
    })}
      {more > 0 && <li key="more"><button type="button" className="ambio-session-team__more" onClick={() => setLimit(limit + TASK_PAGE)}>{moreTasksLabel(more)}</button></li>}
    </ul>}
  </li>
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
