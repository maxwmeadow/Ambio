import { useEffect, useState } from 'react'
import { CHECKOUTS_CHANGED, useCheckoutStore } from '../store/checkoutStore'
import { BRANCH_MAPS_CHANGED, useBranchMapStore } from '../store/branchMapStore'
import { GitIcon } from './GitIcon'
import { branchLabel, goneBranches, liveConflicts, mapChangeSummary } from './branchMapModel'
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
    const timer = setInterval(() => { void refresh(workspaceId); void useCheckoutStore.getState().refresh(workspaceId) }, 700)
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

/** Which map the Floor shows, when the project has more than one. */
export function FloorBranchLabel() {
  const view = useBranchMapStore(s => s.view)
  const switching = useBranchMapStore(s => s.switching)
  if (!view?.enabled || !view.live || switching) return null
  const others = view.branches.filter(branch => branch.branch !== view.live && !branch.mergedInto && !branch.dismissed &&
    (branch.rootIds.length || (!branch.branch.startsWith('@detached:') && (branch.systems.length || branch.created.length))))
  if (view.live === view.root && others.length === 0) return null
  const own = view.branches.find(branch => branch.branch === view.live)
  return (
    <div className="ambio-floor-branch" title={own && view.live !== view.root ? `${branchLabel(view.live)}'s map is ${view.root ? `${branchLabel(own.parent || view.root)}'s map with its own changes` : 'its own'}. ${mapChangeSummary(own)}.` : undefined}>
      <GitIcon name="branch" size={20} />
      <strong>{branchLabel(view.live)}</strong>
      <span className="ambio-floor-branch__label">Map{own && view.live !== view.root && own.parent ? <> over <b>{branchLabel(own.parent)}</b></> : null}</span>
    </div>
  )
}

/**
 * What a merge left for the person: clashes to settle, one choice per
 * system or file, and branches Git no longer has whose map changes never
 * came in. Also says once when a merge brought a branch's map in.
 */
export function BranchMapNotices() {
  const view = useBranchMapStore(s => s.view)
  const merged = useBranchMapStore(s => s.merged)
  const error = useBranchMapStore(s => s.error)
  const conflicts = liveConflicts(view)
  const gone = goneBranches(view)
  const blocked = view?.branches.filter(branch => branch.mergeError && !branch.gone) ?? []
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [shownMerge, setShownMerge] = useState<number | null>(null)
  useEffect(() => {
    if (!merged || merged.applied === 0) return
    setShownMerge(merged.at)
    const timer = setTimeout(() => setShownMerge(current => current === merged.at ? null : current), 6000)
    return () => clearTimeout(timer)
  }, [merged])
  useEffect(() => { if (!conflicts.length) setOpen(false) }, [conflicts.length])
  if (!view?.enabled) return null
  const settle = async (conflict: BranchMapConflict, choice: 'ours' | 'theirs') => {
    setBusy(conflict.keys.join('|'))
    try { await useBranchMapStore.getState().resolve(conflict, choice) } finally { setBusy('') }
  }
  const from = [...new Set(conflicts.map(conflict => conflict.from))]
  if (!conflicts.length && !gone.length && !blocked.length && !(merged && shownMerge === merged.at) && !error) return null
  return (
    <div className="ambio-branch-notices nodrag nowheel">
      {merged && shownMerge === merged.at && (
        <div className="ambio-branch-notice" data-kind="merged" role="status">
          <span className="ambio-branch-notice__label">Map merged</span>
          <p><strong>{branchLabel(merged.from)}</strong>'s map is in <strong>{branchLabel(merged.into)}</strong>: {merged.applied} change{merged.applied === 1 ? '' : 's'}{merged.conflicts ? `, ${merged.conflicts} to settle` : ''}.</p>
          <button type="button" onClick={() => emitCommand('view.reviewChanges')}>Review changes</button>
        </div>
      )}
      {conflicts.length > 0 && (
        <div className="ambio-branch-notice" data-kind="conflict" data-open={open || undefined}>
          <button type="button" className="ambio-branch-notice__summary" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="ambio-branch-notice__label">Map clash</span>
            <span>{conflicts.length === 1 ? '1 change' : `${conflicts.length} changes`} from {from.map(branchLabel).join(', ')} {conflicts.length === 1 ? 'needs' : 'need'} a choice</span>
          </button>
          {open && (
            <ul className="ambio-branch-notice__clashes" aria-label="Map clashes">
              {conflicts.map(conflict => {
                const key = conflict.revision ?? conflict.keys.join('|')
                return (
                  <li key={key}>
                    <span className="ambio-branch-notice__subject">{conflict.subject === 'system' ? 'System' : 'File'} <strong>{conflict.label || conflict.id}</strong></span>
                    <div className="ambio-branch-notice__sides">
                      <button type="button" disabled={!!busy} onClick={() => { void settle(conflict, 'ours') }}>
                        <em>Keep {branchLabel(conflict.into)}'s</em><span>{conflict.ours}</span>
                      </button>
                      <button type="button" disabled={!!busy} onClick={() => { void settle(conflict, 'theirs') }}>
                        <em>Take {branchLabel(conflict.from)}'s</em><span>{conflict.theirs}</span>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      {blocked.map(branch => (
        <div key={branch.branch} className="ambio-branch-notice" data-kind="error" role="alert">
          <span className="ambio-branch-notice__label">Map merge paused</span>
          <p><strong>{branchLabel(branch.branch)}</strong> into {branchLabel(branch.parent)}. {branch.mergeError}</p>
        </div>
      ))}
      {gone.map(branch => (
        <div key={branch.revision ?? branch.branch} className="ambio-branch-notice" data-kind="gone">
          <span className="ambio-branch-notice__label">{branch.branch.startsWith('archive:') ? 'Previous map' : 'Branch gone'}</span>
          <p><strong>{branchLabel(branch.branch)}</strong> {branch.branch.startsWith('archive:') ? 'has saved map changes outside' : 'is no longer in Git, and its map changes never reached'} {branchLabel(branch.parent || view.root || '')}. {mapChangeSummary(branch)}. {branch.mergeError}</p>
          <div className="ambio-branch-notice__actions">
            <button type="button" disabled={!!busy} onClick={async () => { setBusy(branch.branch); try { await useBranchMapStore.getState().merge(branch.branch, undefined, branch.revision) } finally { setBusy('') } }}>Bring them in</button>
            <button type="button" disabled={!!busy} onClick={async () => { setBusy(branch.branch); try { await useBranchMapStore.getState().dismiss(branch.branch, branch.revision) } finally { setBusy('') } }}>Set aside</button>
          </div>
        </div>
      ))}
      {error && (
        <div className="ambio-branch-notice" data-kind="error" role="alert">
          <span className="ambio-branch-notice__label">Map</span>
          <p>{error}</p>
          <button type="button" onClick={() => useBranchMapStore.setState({ error: '' })}>Dismiss</button>
        </div>
      )}
    </div>
  )
}
