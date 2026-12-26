import { useEffect, useRef, useState } from 'react'
import { CHECKOUTS_CHANGED, useCheckoutStore } from '../store/checkoutStore'
import { BRANCH_MAPS_CHANGED, useBranchMapStore } from '../store/branchMapStore'
import { GitIcon } from './GitIcon'
import { Chevron } from './ui/Chevron'
import { branchLabel, goneBranches, liveConflicts, mapChangeSummary, mapMatters, pausedMerges } from './branchMapModel'
import type { BranchMapConflict } from '../canvas/branchMapApi'
import { emitCommand } from '../app/commands'
import '../styles/branchMaps.css'

/** Keeps the branch maps current: on archd's word, when checkouts change, and while a switch is on its way. */
export function BranchMapSync({ workspaceId }: { workspaceId: string }) {
  const refresh = useBranchMapStore(s => s.refresh)
  useEffect(() => {
    if (!workspaceId) return
    void refresh(workspaceId)
    const changed = () => { void refresh(workspaceId) }
    window.addEventListener(BRANCH_MAPS_CHANGED, changed)
    window.addEventListener(CHECKOUTS_CHANGED, changed)
    const timer = setInterval(changed, 20_000)
    return () => {
      window.removeEventListener(BRANCH_MAPS_CHANGED, changed)
      window.removeEventListener(CHECKOUTS_CHANGED, changed)
      clearInterval(timer)
    }
  }, [workspaceId, refresh])
  // A switch has arrived once the Floor's checkout says so too.
  const focusedRoot = useCheckoutStore(s => s.snapshot?.checkouts?.find(checkout => checkout.isFocused)?.rootId)
  const switching = useBranchMapStore(s => s.switching)
  useEffect(() => {
    if (switching && !switching.arrivedAt && focusedRoot === switching.rootId) void refresh(workspaceId)
  }, [focusedRoot, switching, workspaceId, refresh])
  useEffect(() => {
    if (!switching || switching.arrivedAt) return
    const timer = setInterval(() => { void refresh(workspaceId) }, 700)
    return () => clearInterval(timer)
  }, [switching, workspaceId, refresh])
  return null
}

/**
 * The Floor moving to another branch's map: the map dims under a notice
 * naming the branch, and comes back up as that branch's map. The camera
 * stays where it is, so a system on both maps stays under the eye.
 */
export function MapSwitchVeil() {
  const switching = useBranchMapStore(s => s.switching)
  const clear = useBranchMapStore(s => s.clearSwitch)
  useEffect(() => {
    const root = document.documentElement
    if (switching && !switching.arrivedAt && !switching.error) root.dataset.mapSwitching = 'true'
    else delete root.dataset.mapSwitching
    return () => { delete root.dataset.mapSwitching }
  }, [switching])
  if (!switching) return null
  const name = branchLabel(switching.branch)
  return (
    <div className="ambio-map-switch" role="status" aria-live="polite" data-arrived={switching.arrivedAt ? 'true' : undefined} data-error={switching.error ? 'true' : undefined}>
      <span className="ambio-map-switch__icon"><GitIcon name={switching.arrivedAt ? 'clean' : 'branch'} size={18} /></span>
      <strong title={name}>{name}</strong>
      <span className="ambio-map-switch__detail">{switching.arrivedAt ? 'Now showing its map'
        : switching.error || (switching.from ? `Switching from ${branchLabel(switching.from)}` : 'Switching map')}</span>
      {switching.error && <button type="button" onClick={clear}>Dismiss</button>}
    </div>
  )
}

/**
 * Which map the Floor shows, when the project has more than one, and the one
 * place for what a merge left behind: a paused merge, clashes to settle, a
 * branch Git no longer has. The button says so for as long as it is true and
 * opens the details; nothing about it covers the map until it is asked for.
 */
export function FloorBranchLabel() {
  const view = useBranchMapStore(s => s.view)
  const switching = useBranchMapStore(s => s.switching)
  const error = useBranchMapStore(s => s.error)
  const [open, setOpen] = useState(false)
  const corner = useRef<HTMLDivElement>(null)
  const matters = mapMatters(view, error)
  const none = !matters.length
  useEffect(() => { if (none) setOpen(false) }, [none])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!corner.current?.contains(event.target as Node)) setOpen(false) }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      corner.current?.querySelector<HTMLElement>('.ambio-floor-branch')?.focus()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', key, true) }
  }, [open])
  if (!view?.enabled || switching || (!view.live && none)) return null
  const live = view.live ?? ''
  const others = view.branches.filter(branch => branch.branch !== live && !branch.mergedInto && !branch.dismissed &&
    (branch.rootIds.length || (!branch.branch.startsWith('@detached:') && (branch.systems.length || branch.created.length))))
  if (none && live === view.root && others.length === 0) return null
  const own = view.branches.find(branch => branch.branch === live)
  const about = own && live !== view.root ? `${branchLabel(live)}'s map is ${view.root ? `${branchLabel(own.parent || view.root)}'s map with its own changes` : 'its own'}. ${mapChangeSummary(own)}.` : undefined
  const face = <>
    <GitIcon name="branch" size={20} />
    <strong>{branchLabel(live) || 'Map'}</strong>
    {none ? <span className="ambio-floor-branch__label">Map{own && live !== view.root && own.parent ? <> over <b>{branchLabel(own.parent)}</b></> : null}</span>
      : <span className="ambio-floor-branch__matter" role="status">{matters[0].words}{matters.length > 1 ? ` and ${matters.length - 1} more` : ''}</span>}
  </>
  return (
    <div ref={corner} className="ambio-floor-corner nodrag nowheel">
      {open && !none && <MapMatters />}
      {none ? <div className="ambio-floor-branch" title={about}>{face}</div>
        : <button type="button" className="ambio-floor-branch" data-tone={matters[0].tone} aria-expanded={open} title={[about, ...matters.map(matter => `${matter.words}.`)].filter(Boolean).join('\n')} onClick={() => setOpen(!open)}>
          {face}<Chevron size={11} expanded={open} />
        </button>}
    </div>
  )
}

/** What a merge left for the person, one section each, open above the map's button. */
function MapMatters() {
  const view = useBranchMapStore(s => s.view)
  const error = useBranchMapStore(s => s.error)
  const [busy, setBusy] = useState('')
  if (!view) return null
  const conflicts = liveConflicts(view)
  const act = async (key: string, run: () => Promise<unknown>) => {
    setBusy(key)
    try { await run() } finally { setBusy('') }
  }
  const settle = (conflict: BranchMapConflict, choice: 'ours' | 'theirs') => { void act(conflict.keys.join('|'), () => useBranchMapStore.getState().resolve(conflict, choice)) }
  const from = [...new Set(conflicts.map(conflict => conflict.from))]
  return (
    <section className="ambio-map-matters" aria-label="Map merges">
      {error && (
        <div className="ambio-branch-notice" data-kind="error" role="alert">
          <span className="ambio-branch-notice__label">Something went wrong</span>
          <p>{error}</p>
          <div className="ambio-branch-notice__actions"><button type="button" onClick={() => useBranchMapStore.setState({ error: '' })}>Dismiss</button></div>
        </div>
      )}
      {pausedMerges(view).map(branch => (
        <div key={branch.branch} className="ambio-branch-notice" data-kind="error">
          <span className="ambio-branch-notice__label">Map merge paused</span>
          <p><strong>{branchLabel(branch.branch)}</strong> into {branchLabel(branch.into || branch.parent)}. {branch.mergeError}</p>
          {/* Nested repositories name no place: a file that is not there cannot be placed by hand. */}
          {branch.into && (
            <div className="ambio-branch-notice__actions">
              <button type="button" disabled={!!busy} onClick={() => { void act(branch.branch, () => useBranchMapStore.getState().merge(branch.branch, branch.into, branch.revision)) }}>Bring them in now</button>
            </div>
          )}
        </div>
      ))}
      {conflicts.length > 0 && (
        <div className="ambio-branch-notice" data-kind="conflict">
          <span className="ambio-branch-notice__label">Map clash</span>
          <p>{conflicts.length === 1 ? '1 change' : `${conflicts.length} changes`} from {from.map(branchLabel).join(', ')} {conflicts.length === 1 ? 'needs' : 'need'} a choice.</p>
          <ul className="ambio-branch-notice__clashes" aria-label="Map clashes">
            {conflicts.map(conflict => (
              <li key={conflict.revision ?? conflict.keys.join('|')}>
                <span className="ambio-branch-notice__subject">{conflict.subject === 'system' ? 'System' : 'File'} <strong>{conflict.label || conflict.id}</strong></span>
                <div className="ambio-branch-notice__sides">
                  <button type="button" disabled={!!busy} onClick={() => settle(conflict, 'ours')}>
                    <em>Keep {branchLabel(conflict.into)}'s</em><span>{conflict.ours}</span>
                  </button>
                  <button type="button" disabled={!!busy} onClick={() => settle(conflict, 'theirs')}>
                    <em>Take {branchLabel(conflict.from)}'s</em><span>{conflict.theirs}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {goneBranches(view).map(branch => (
        <div key={branch.revision ?? branch.branch} className="ambio-branch-notice" data-kind="gone">
          <span className="ambio-branch-notice__label">{branch.branch.startsWith('archive:') ? 'Previous map' : 'Branch gone'}</span>
          <p><strong>{branchLabel(branch.branch)}</strong> {branch.branch.startsWith('archive:') ? 'has saved map changes outside' : 'is no longer in Git, and its map changes never reached'} {branchLabel(branch.into || branch.parent || view.root || '')}. {mapChangeSummary(branch)}. {branch.mergeError}</p>
          <div className="ambio-branch-notice__actions">
            <button type="button" disabled={!!busy} onClick={() => { void act(branch.branch, () => useBranchMapStore.getState().merge(branch.branch, branch.into, branch.revision)) }}>Bring them in</button>
            <button type="button" disabled={!!busy} onClick={() => { void act(branch.branch, () => useBranchMapStore.getState().dismiss(branch.branch, branch.revision)) }}>Set aside</button>
          </div>
        </div>
      ))}
    </section>
  )
}

/** Says once, for a moment, that a merge brought a branch's map in. */
export function MapMergedNotice() {
  const enabled = useBranchMapStore(s => s.view?.enabled)
  const merged = useBranchMapStore(s => s.merged)
  const [shownMerge, setShownMerge] = useState<number | null>(null)
  useEffect(() => {
    if (!merged || merged.applied === 0) return
    setShownMerge(merged.at)
    const timer = setTimeout(() => setShownMerge(current => current === merged.at ? null : current), 6000)
    return () => clearTimeout(timer)
  }, [merged])
  if (!enabled || !merged || shownMerge !== merged.at) return null
  return (
    <div className="ambio-branch-notices nodrag nowheel">
      <div className="ambio-branch-notice" data-kind="merged" role="status">
        <span className="ambio-branch-notice__label">Map merged</span>
        <p><strong>{branchLabel(merged.from)}</strong>'s map is in <strong>{branchLabel(merged.into)}</strong>: {merged.applied} change{merged.applied === 1 ? '' : 's'}{merged.conflicts ? `, ${merged.conflicts} to settle` : ''}.</p>
        <button type="button" onClick={() => emitCommand('view.reviewChanges')}>Review changes</button>
      </div>
    </div>
  )
}
