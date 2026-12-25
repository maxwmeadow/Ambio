import { useLayoutEffect, useRef, useState } from 'react'
import { emitCommand, useCommandHandlers } from '../app/commands'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useDrawerStore } from '../store/drawerStore'
import { CreateInfraDialog } from './CreateInfraDialog'
import { InfraSidebar } from './InfraSidebar'
import { InboxIcon } from './InboxIcon'
import { SessionList } from './SessionList'
import { SheetRailContents } from './SheetRail'
import { CollapseDrawer, DRAWERS, MapDrawerButtons } from './ui/DrawerButtons'

const TUTORIAL_TARGETS = { drawings: 'sheet-rail', sessions: 'sessions', infra: 'infra-sidebar' }

/** The Map's left side: Drawings, Sessions or Infrastructure (drawerStore.ts). */
export function MapDrawer() {
  const open = useDrawerStore(s => s.map)
  // What was open stays drawn while the drawer slides away.
  const last = useRef(open ?? 'drawings')
  if (open) last.current = open
  const shown = last.current
  const drawer = useRef<HTMLElement>(null)
  const [addingInfra, setAddingInfra] = useState(false)
  // Map → Add Infrastructure and the canvas right-click menu.
  useCommandHandlers({ 'map.addInfra': () => setAddingInfra(true) })

  useLayoutEffect(() => {
    const element = drawer.current!
    if (!open) {
      for (const menu of element.querySelectorAll<HTMLElement>(':popover-open')) menu.hidePopover()
      if (element.contains(document.activeElement)) {
        element.parentElement?.querySelector<HTMLElement>(`.ambio-drawer-buttons [data-drawer="${last.current}"]`)?.focus()
      }
    }
    element.inert = !open
  }, [open])

  return <>
    <MapDrawerButtons />
    <aside ref={drawer} className="ambio-drawer" aria-label={DRAWERS[shown].name} aria-hidden={!open || undefined}
      data-tutorial-target={open ? TUTORIAL_TARGETS[open] : undefined}>
      <header className="ambio-drawer__title">
        <h2>{DRAWERS[shown].name}</h2>
        {shown === 'sessions' && <NewSessionButton />}
        {shown === 'infra' && <button type="button" className="ambio-drawer__add" aria-label="Add infrastructure"
          title="Add a database, queue, API or host" onClick={() => setAddingInfra(true)}><InboxIcon name="plus" /></button>}
        <CollapseDrawer drawer={shown} onCollapse={() => useDrawerStore.getState().setMap(null)} />
      </header>
      {/* Drawings stays mounted: which sheets are expanded, and a name being typed, survive a look at Sessions. */}
      <div className="ambio-sheet-rail ambio-sheet-rail__contents" hidden={shown !== 'drawings'}><SheetRailContents /></div>
      {shown === 'sessions' && <div className="ambio-drawer__contents"><SessionList /></div>}
      {shown === 'infra' && <div className="ambio-drawer__contents"><InfraSidebar /></div>}
    </aside>
    <CreateInfraDialog isOpen={addingInfra} onClose={() => setAddingInfra(false)} />
  </>
}

export function NewSessionButton() {
  const locked = useAgentSessionStore(s => s.locked)
  return <button type="button" className="ambio-drawer__add" aria-label="New conversation" title="New conversation" disabled={locked}
    onClick={() => emitCommand('agent.newConversation')}><InboxIcon name="plus" /></button>
}
