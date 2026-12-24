import type { ReactNode } from 'react'
import { COMMANDS, formatAccelerator, type CommandId } from '../../../shared/appMenu'
import { currentPlatform } from '../../app/commands'
import { useAgentSessionStore } from '../../store/agentSessionStore'
import { useGraphStore } from '../../store/graphStore'
import { useAgentQuestionStore } from '../../store/agentQuestionStore'
import '../../styles/pinnedQuestion.css'
import { useDrawerStore, type CodeDrawer, type MapDrawer } from '../../store/drawerStore'
import { sessionsNotice } from '../sessionListModel'
import { useInfraNotice } from '../useInfraNotice'
import { Chevron } from './Chevron'

type Drawer = MapDrawer | CodeDrawer

export const DRAWERS: Record<Drawer, { name: string; icon: ReactNode; command?: CommandId }> = {
  drawings: { name: 'Drawings', command: 'view.panelSheetRail', icon: <path d="M2 2h9l3 3v9H2ZM11 2v3h3" /> },
  sessions: { name: 'Sessions', command: 'view.sessions', icon: <path d="M2 3h12v8H7l-3 3v-3H2Z" /> },
  infra: { name: 'Infrastructure', command: 'view.infrastructure', icon: <><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" /></> },
  systems: { name: 'Systems', icon: <path d="M1.5 4h5l1.5 2h6.5v7.5h-13Z" /> },
  files: { name: 'Files', icon: <path d="M4 1.5h5.5l3 3v10H4ZM9.5 1.5v3h3" /> },
}

/**
 * The drawer's buttons, one per thing it can show. A click opens it and a
 * click on the lit one closes the drawer, as CollapseDrawer does. They never move: open, they are the
 * start of the drawer's title bar; closed, they are all that is left of it.
 */
export function MapDrawerButtons() {
  const open = useDrawerStore(s => s.map)
  const infra = useInfraNotice()
  return <DrawerButtons open={open} drawers={['drawings', 'sessions', 'infra']} onClick={useDrawerStore.getState().toggleMap}
    infra={open === 'infra' ? undefined : infra} />
}

export function CodeDrawerButtons() {
  const open = useDrawerStore(s => s.code)
  return <DrawerButtons open={open} drawers={['systems', 'files', 'sessions']} onClick={useDrawerStore.getState().toggleCode} />
}

/** Ends the title bar of the open drawer. Its button above brings the list back, so focus goes there. */
export function CollapseDrawer({ drawer, onCollapse }: { drawer: Drawer; onCollapse: () => void }) {
  return <button type="button" className="ambio-drawer__add" aria-label="Collapse sidebar" title="Collapse sidebar"
    onClick={event => {
      event.currentTarget.closest('.ambio-map-workspace, .ambio-code-workspace')
        ?.querySelector<HTMLElement>(`.ambio-drawer-buttons [data-drawer="${drawer}"]`)?.focus()
      onCollapse()
    }}><Chevron direction="left" /></button>
}

function DrawerButtons<T extends Drawer>({ open, drawers, onClick, infra }: {
  open: T | null; drawers: T[]; onClick: (drawer: T) => void; infra?: ReturnType<typeof useInfraNotice>
}) {
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const sessions = useAgentSessionStore(s => s.sessions)
  const mine = useAgentSessionStore(s => s.workspaceId === workspaceId)
  const { asking, questions, unread } = sessionsNotice(mine ? sessions : [])
  const onSheets = useAgentQuestionStore(s => s.questions.filter(item => item.state === 'open' && item.about?.kind === 'sheet').length)
  const waiting = (count: number) => `, ${count === 1 ? '1 question' : `${count} questions`} to answer`
  return <div className="ambio-drawer-buttons" role="group" aria-label="Left sidebar" data-open={open !== null || undefined}>
    {drawers.map(drawer => {
      const { name, icon, command } = DRAWERS[drawer]
      const active = open === drawer
      const accelerator = command && COMMANDS[command].accelerator
      const notice = active ? '' : drawer === 'sessions'
        ? asking ? `, ${asking} waiting for you` : questions ? waiting(questions) : unread ? `, ${unread} new ${unread === 1 ? 'reply' : 'replies'}` : ''
        : drawer === 'drawings' && onSheets ? waiting(onSheets)
        : drawer === 'infra' && infra ? `${infra.found ? `, ${infra.found} new` : ''}${infra.alert ? ', something looks wrong' : ''}` : ''
      return <button key={`${drawer}-${drawer === 'infra' ? infra?.pulse ?? 0 : 0}`} type="button" data-drawer={drawer}
        data-tutorial-target={drawer === 'infra' ? 'infrastructure' : undefined}
        data-arriving={drawer === 'infra' && !!infra?.pulse || undefined}
        aria-label={`${name}${notice}`} aria-expanded={active}
        title={`${name}${notice}${accelerator ? ` (${formatAccelerator(accelerator, currentPlatform())})` : ''}`}
        onClick={() => onClick(drawer)}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
        {!active && drawer === 'sessions' && asking > 0 && <span className="ambio-drawer-buttons__count" aria-hidden="true">{asking > 9 ? '9+' : asking}</span>}
        {!active && (drawer === 'sessions' ? !asking && questions > 0 : drawer === 'drawings' && onSheets > 0) && <span className="ambio-question-mark" aria-hidden="true">?</span>}
        {!active && drawer === 'sessions' && !asking && !questions && unread > 0 && <span className="ambio-drawer-buttons__dot" aria-hidden="true" />}
        {drawer === 'infra' && infra && (infra.alert || infra.found > 0) && <span className="ambio-drawer-buttons__dot" data-kind={infra.alert ? 'alert' : undefined} aria-hidden="true" />}
      </button>
    })}
  </div>
}
