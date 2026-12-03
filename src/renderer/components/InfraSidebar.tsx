import { Chevron } from './ui/Chevron'
import { filesByStructure } from '../canvas/fileStructure'
import { useCanvasFitView } from '../canvas/useCanvasFitView'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePresence } from './ui/usePresence'
import type { DbInfraNode } from '../../shared/types'
import { infraLabel } from '../../shared/infraLabel'
import { ServiceIcon } from './InfraPickerDialog'
import { useGraphStore } from '../store/graphStore'
import { useRegistryStore } from '../store/registryStore'
import { CATEGORY_GLYPHS } from '../canvas/nodes/infraIcons'
import { fileName, holdsSystems, readDetectedBy, roleLabel, unresolvedText } from '../canvas/infraRoles'
import { infraLinks } from '../canvas/infraLinks'
import { infraFramePadding, whenCanvasSettles } from '../canvas/infraFraming'
import { CreateInfraDialog } from './CreateInfraDialog'
import { currentPlatform, useCommandHandlers } from '../app/commands'
import { COMMANDS, formatAccelerator } from '../../shared/appMenu'
import { archdApi } from '../archdEndpoint.ts'

/**
 * The infrastructure sidebar (docs/INFRA.md, "Canvas placement").
 *
 * Infra code talks to - databases, caches, queues, APIs - has no honest place
 * on a map of code, so it lives here, on the canvas's left edge. Selecting a
 * row draws its relationships out onto the canvas; selecting a system or file
 * while the sidebar is open lights the rows it touches and draws lines back to
 * them. Hosting is listed too, but it is also on the canvas, as the frames
 * that hold what they run. Detection's proposals wait at the top until
 * someone confirms or dismisses them.
 */

const GROUPS: Array<{ label: string; roles: string[] }> = [
  { label: 'Data', roles: ['database', 'cache', 'search', 'storage'] },
  { label: 'Messaging and jobs', roles: ['queue', 'realtime', 'scheduler'] },
  { label: 'Services', roles: ['llm', 'api', 'email', 'auth', 'secrets', 'flags'] },
  { label: 'Observability', roles: ['observability'] },
  { label: 'Hosting', roles: ['platform'] },
]

export function InfraSidebar() {
  const open = useGraphStore(s => s.infraSidebarOpen)
  const presence = usePresence(open)
  const setOpen = useGraphStore(s => s.setInfraSidebarOpen)
  const selectedInfraId = useGraphStore(s => s.selectedInfraId)
  const setSelectedInfra = useGraphStore(s => s.setSelectedInfra)
  const setInspectedNode = useGraphStore(s => s.setInspectedNode)
  const selectedNodeId = useGraphStore(s => s.selectedNodeId)
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const infraNodes = useGraphStore(s => s.infraNodes)
  const dependencies = useGraphStore(s => s.dependencies)
  const files = useGraphStore(s => filesByStructure(s.files))
  const systems = useGraphStore(s => s.systems)
  const floorLayouts = useGraphStore(s => s.floorLayouts)
  const contents = useGraphStore(s => s.infraContents)
  const unresolved = useGraphStore(s => s.infraUnresolved)
  const proposalKey = useGraphStore(s => s.infraProposalKey)
  const services = useRegistryStore(s => s.byId)
  const fitView = useCanvasFitView()
  const [busy, setBusy] = useState<string | null>(null)
  const shownHostIds = useGraphStore(s => s.shownHostIds)
  const showHostOnMap = useGraphStore(s => s.showHostOnMap)
  const [adding, setAdding] = useState(false)
  // Map → Add Infrastructure and the canvas right-click menu.
  useCommandHandlers({ 'map.addInfra': () => setAdding(true) })
  const [error, setError] = useState<string | null>(null)

  const listed = useMemo(() => infraNodes.filter(node => node.status !== 'dismissed'), [infraNodes])
  const proposals = useMemo(() => listed.filter(node => node.status === 'proposed')
    .sort((a, b) => a.name.localeCompare(b.name)), [listed])
  const confirmed = useMemo(() => listed.filter(node => node.status !== 'proposed'), [listed])
  const hostingCounts = useMemo(() => {
    const sources = new Map<string, number>()
    const children = new Map<string, number>()
    const routes = new Map<string, number>()
    for (const item of contents) {
      if (item.kind === 'hosts') sources.set(item.infraId, (sources.get(item.infraId) ?? 0) + 1)
      if (item.kind === 'route') routes.set(item.infraId, (routes.get(item.infraId) ?? 0) + 1)
    }
    for (const row of floorLayouts) {
      if (!row.parentNodeId || row.parentNodeType !== 'infra' || row.nodeType === 'note') continue
      children.set(row.parentNodeId, (children.get(row.parentNodeId) ?? 0) + 1)
    }
    return { sources, children, routes }
  }, [contents, floorLayouts])

  // Distinct files that use each item, and what looks wrong in its contract.
  const facts = useMemo(() => {
    const users = new Map<string, Set<string>>()
    const implementers = new Map<string, Set<string>>()
    for (const dep of dependencies) {
      if (dep.dstType !== 'infra' || dep.status === 'dismissed') continue
      const bucket = dep.dependencyType === 'IMPLEMENTS' ? implementers : users
      const set = bucket.get(dep.dst) ?? new Set<string>()
      set.add(dep.src)
      bucket.set(dep.dst, set)
    }
    const gaps = new Map<string, string[]>()
    for (const item of contents) {
      if (typeof item.detail?.warning !== 'string') continue
      gaps.set(item.infraId, [...(gaps.get(item.infraId) ?? []), `${item.name} is ${item.detail.warning}`])
    }
    return { users, implementers, gaps }
  }, [dependencies, contents])

  // Rows the selected system or file touches, lit while the sidebar is open,
  // each with what the selection does with it.
  const touched = useMemo(() => {
    if (!open || selectedInfraId || !selectedNodeId) return new Map<string, string>()
    const fileSystem = new Map(files.map(file => [file.id, file.systemId ?? null]))
    const systemParent = new Map(systems.map(system => [system.id, system.parentId ?? null]))
    return new Map(infraLinks({
      selectedInfraId: null, selectedNodeId, dependencies,
      infraIds: new Set(listed.map(node => node.id)), fileSystem, systemParent,
      visibleNodeId: id => id,
    }).map(link => [link.infraId, link.label]))
  }, [open, selectedInfraId, selectedNodeId, dependencies, listed, files, systems])

  // A new proposal pulses the collapsed tab once, like a file arriving in Unsorted.
  const [pulse, setPulse] = useState(0)
  const seenProposal = useRef(proposalKey)
  useEffect(() => {
    if (proposalKey === seenProposal.current) return
    seenProposal.current = proposalKey
    setPulse(proposalKey)
    const timer = window.setTimeout(() => setPulse(0), 1400)
    return () => window.clearTimeout(timer)
  }, [proposalKey])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !useGraphStore.getState().selectedInfraId) return
      setSelectedInfra(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setSelectedInfra])

  const select = (node: DbInfraNode) => {
    if (selectedInfraId === node.id) {
      setSelectedInfra(null)
      return
    }
    setSelectedInfra(node.id)
    setInspectedNode(node.id)
    // Hosting is on the canvas as well: bring its frame into view, beside
    // the sidebar rather than under it, once Properties has made its room.
    if (holdsSystems(node) && node.status !== 'proposed') {
      whenCanvasSettles(() => {
        if (useGraphStore.getState().selectedInfraId !== node.id) return
        void fitView({ nodes: [{ id: node.id }], padding: infraFramePadding(), duration: 500, maxZoom: 1 })
      })
    }
  }

  const decide = async (nodes: DbInfraNode[], status: 'confirmed' | 'dismissed') => {
    setBusy(nodes.length === 1 ? nodes[0].id : 'all')
    setError(null)
    const confirmation = { workspaceId, ids: new Set(nodes.map(node => node.id)) }
    const confirmedIds = new Set<string>()
    if (status === 'confirmed') useGraphStore.setState({ infraConfirmation: confirmation })
    try {
      for (const node of nodes) {
        const response = await fetch(`${archdApi()}/api/infra/${encodeURIComponent(node.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, status }),
        })
        if (!response.ok) throw new Error(await response.text())
        if (status === 'confirmed') confirmedIds.add(node.id)
      }
      if (status === 'dismissed' && nodes.some(node => node.id === selectedInfraId)) setSelectedInfra(null)
    } catch (err) {
      setError(`Could not save the decision: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (confirmedIds.size && useGraphStore.getState().infraConfirmation === confirmation) {
        await useGraphStore.getState().loadInfraDetails(workspaceId)
      }
      if (useGraphStore.getState().infraConfirmation === confirmation) {
        useGraphStore.setState(state => ({
          infraConfirmation: null,
          infraNodes: state.infraNodes.map(node => confirmedIds.has(node.id) && node.status === 'proposed'
            ? { ...node, status: 'confirmed' } : node),
        }))
      }
      setBusy(null)
    }
  }

  const row = (node: DbInfraNode, proposal: boolean) => {
    const service = services.get(node.service)
    const users = facts.users.get(node.id)?.size ?? 0
    const implementers = facts.implementers.get(node.id)?.size ?? 0
    const gaps = facts.gaps.get(node.id) ?? []
    const usage = users > 0
      ? `${users} file${users === 1 ? '' : 's'}`
      : implementers > 0 ? 'implemented, not used yet' : 'nothing connected'
    const sources = hostingCounts.sources.get(node.id) ?? 0
    const routes = hostingCounts.routes.get(node.id) ?? 0
    const children = hostingCounts.children.get(node.id) ?? 0
    const hosting = proposal
      ? sources > 0 ? `${sources} source path${sources === 1 ? '' : 's'}` : users > 0 ? usage : 'source unknown'
      : children > 0 ? `${children} hosted item${children === 1 ? '' : 's'}`
        : shownHostIds.has(node.id) ? 'empty on the map' : 'not on the map'
    // A host holding nothing is left off the map until someone asks for it.
    const offMap = !proposal && holdsSystems(node) && children === 0 && !shownHostIds.has(node.id)
    const detected = proposal ? readDetectedBy(node.detectedBy) : null
    const vendor = (node.implementations ?? []).find(impl => impl.kind === 'vendor')
    const foundIn = proposal ? vendor?.ref ?? detected?.evidence?.[0]?.ref : undefined
    return (
      <li key={node.id} className="ambio-infra-sidebar__item">
        <button
          type="button"
          className="ambio-infra-sidebar__row"
          data-infra-row={node.id}
          data-selected={selectedInfraId === node.id || undefined}
          data-touched={touched.has(node.id) || undefined}
          data-proposed={proposal || undefined}
          aria-pressed={selectedInfraId === node.id}
          onClick={() => select(node)}
          title={[touched.get(node.id), ...gaps].filter(Boolean).join('\n') || undefined}
        >
          <span className="ambio-infra-sidebar__icon" aria-hidden="true">
            {service ? <ServiceIcon service={service} size={18} /> : (
              <svg viewBox="0 0 24 24" width={18} height={18}>
                <path d={CATEGORY_GLYPHS[node.category] ?? CATEGORY_GLYPHS.api} fill="currentColor" />
              </svg>
            )}
          </span>
          <span className="ambio-infra-sidebar__text">
            <span className="ambio-infra-sidebar__name">
              {node.name}
              {node.subtitle && <span className="ambio-infra-sidebar__subtitle">{node.subtitle}</span>}
            </span>
            <span className="ambio-infra-sidebar__meta">
              {roleLabel(node)}
              {', '}
              {holdsSystems(node) ? hosting : routes > 0 ? `${routes} route${routes === 1 ? '' : 's'}` : usage}
            </span>
            {foundIn && <span className="ambio-infra-sidebar__found">found in {fileName(foundIn.replace(/:\d+$/, ''))}</span>}
          </span>
          {gaps.length > 0 && (
            <span className="ambio-infra-sidebar__gap" aria-label={`${gaps.length} thing${gaps.length === 1 ? '' : 's'} look wrong`}>!</span>
          )}
        </button>
        {offMap && (
          <button type="button" className="ambio-infra-sidebar__show" aria-label={`Show ${node.name} on map`}
            title="Draw this host on the map, so systems can be dropped into it" onClick={() => showHostOnMap(node.id)}>Show</button>
        )}
        {proposal && (
          <div className="ambio-infra-sidebar__decide">
            <button type="button" disabled={busy !== null} onClick={() => void decide([node], 'confirmed')}>
              {busy === node.id ? 'Saving…' : 'Confirm'}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void decide([node], 'dismissed')}>Dismiss</button>
          </div>
        )}
      </li>
    )
  }

  // One thin tab on the sidebar's edge opens and closes it, and stays at the
  // same height either way. Collapsed, a single dot says there is something
  // to look at: amber when something looks wrong, green for new finds.
  const shortcut = formatAccelerator(COMMANDS['view.infrastructure'].accelerator!, currentPlatform())
  const alert = [...facts.gaps.keys()].some(id => confirmed.some(node => node.id === id))
  const tab = (
    <button
      key={`tab-${pulse}`}
      type="button"
      className="ambio-infra-sidebar-tab"
      data-tutorial-target="infrastructure"
      data-open={open || undefined}
      data-arriving={pulse > 0 || undefined}
      onClick={() => setOpen(!open)}
      aria-label={open ? 'Close infrastructure' : 'Open infrastructure'}
      aria-expanded={open}
      title={open ? `Close infrastructure (${shortcut})`
        : `Infrastructure${proposals.length ? `, ${proposals.length} new` : ''}${alert ? ', something looks wrong' : ''} (${shortcut})`}
    >
      <Chevron direction={open ? 'left' : 'right'} />
      {!open && <span className="ambio-infra-sidebar-tab__label">Infrastructure</span>}
      {!open && (alert || proposals.length > 0) && (
        <span className="ambio-infra-sidebar-tab__dot" data-kind={alert ? 'alert' : 'new'} aria-hidden="true" />
      )}
    </button>
  )

  if (!presence.mounted) {
    return (
      <>
        {tab}
        <CreateInfraDialog isOpen={adding} onClose={() => setAdding(false)} />
      </>
    )
  }

  // A gateway routes to a host and holds nothing: it sits with the services.
  const groupRole = (node: DbInfraNode) => node.category === 'platform' && !holdsSystems(node) ? 'api' : node.category
  const groups = GROUPS.map(group => ({
    ...group,
    nodes: confirmed.filter(node => group.roles.includes(groupRole(node)))
      .sort((a, b) => (facts.users.get(b.id)?.size ?? 0) - (facts.users.get(a.id)?.size ?? 0) || a.name.localeCompare(b.name)),
  })).filter(group => group.nodes.length > 0)
  const other = confirmed.filter(node => !GROUPS.some(group => group.roles.includes(groupRole(node))))
  if (other.length > 0) groups.push({ label: 'Other', roles: [], nodes: other })
  const selected = selectedInfraId ? listed.find(node => node.id === selectedInfraId) : undefined

  return (
    <>
    <aside className="ambio-infra-sidebar" aria-label="Infrastructure" data-tutorial-target="infra-sidebar" data-closing={presence.closing || undefined}>
      <header className="ambio-infra-sidebar__header">
        <div>
          <h2>Infrastructure</h2>
          <p>
            {confirmed.length} in use
            {proposals.length > 0 ? `, ${proposals.length} to confirm` : ''}
          </p>
        </div>
        <button type="button" className="ambio-infra-sidebar__add" onClick={() => setAdding(true)}
          title="Add a database, queue, API or host">+ Add</button>
      </header>
      <div className="ambio-infra-sidebar__list">
        {error && <p className="ambio-infra-sidebar__error" role="alert">{error}</p>}
        {proposals.length > 0 && (
          <section className="ambio-infra-sidebar__group ambio-infra-sidebar__group--found">
            <div className="ambio-infra-sidebar__group-head">
              <h3>Found in your code</h3>
              {proposals.length > 1 && (
                <button type="button" disabled={busy !== null} onClick={() => void decide(proposals, 'confirmed')}>
                  {busy === 'all' ? 'Saving…' : `Confirm all ${proposals.length}`}
                </button>
              )}
            </div>
            <ul>{proposals.map(node => row(node, true))}</ul>
          </section>
        )}
        {groups.map(group => (
          <section key={group.label} className="ambio-infra-sidebar__group">
            <div className="ambio-infra-sidebar__group-head"><h3>{group.label}</h3></div>
            <ul>{group.nodes.map(node => row(node, false))}</ul>
          </section>
        ))}
        {listed.length === 0 && (
          <p className="ambio-infra-sidebar__empty">
            No infrastructure yet. Ambio looks for databases, queues and services as files are saved;
            you can also add one with Add Infra.
          </p>
        )}
        {unresolved.length > 0 && (
          <section className="ambio-infra-sidebar__group ambio-infra-sidebar__unresolved">
            <div className="ambio-infra-sidebar__group-head"><h3>Could not tell which service</h3></div>
            <ul>
              {unresolved.map(item => (
                <li key={`${item.Package}-${item.Evidence}`}>
                  <code>{item.Package}</code> in {fileName(item.Evidence.replace(/:\d+$/, ''))}{' '}
                  {unresolvedText(item, id => services.get(id)?.name ?? id)}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <footer className="ambio-infra-sidebar__footer">
        {selected
          ? <>Highlighting what uses <strong>{infraLabel(selected)}</strong>. Esc to clear.</>
          : touched.size > 0
            ? <>The selection uses {touched.size} of these.</>
            : 'Select one to see what uses it, or select a system to see what it uses.'}
      </footer>
    </aside>
    {tab}
    <CreateInfraDialog isOpen={adding} onClose={() => setAdding(false)} />
    </>
  )
}

