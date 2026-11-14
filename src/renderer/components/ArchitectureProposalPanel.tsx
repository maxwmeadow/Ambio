import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGraphStore } from '../store/graphStore'
import { useProposalStore } from '../store/architectureProposalStore.ts'
import {
  blockedReason,
  buildProposalTree,
  describeProgress,
  proposalSubtreeFileCount,
  readProgress,
  type ProposalNode,
} from '../canvas/architectureProposal.ts'
import { reviewRows, type ReviewRow } from '../canvas/hostingPlan'
import { raiseInvitation, resolveInterruption } from '../store/interruptionStore.ts'
import { useReviewHosting } from './useReviewHosting'
import { infraLabel } from '../../shared/infraLabel'

/**
 * Reviewing the architecture an agent proposed for this codebase.
 *
 * A docked rail rather than a modal, and the same keyboard triage as the
 * Morning Delta - j/k to move, Enter to approve, R to send back, Escape to
 * leave - because reviewing forty systems should never require the mouse, and
 * because a second review surface that behaved differently would be a second
 * thing to learn.
 *
 * The panel shows a TREE, not a list. A flat list of forty names is the
 * failure this whole feature exists to fix: what makes an architecture
 * legible is that Living Architecture Canvas contains Semantic Zoom contains
 * Node Rendering, and you can hold twelve things in your head only when the
 * other sixty are folded inside them. It opens folded, at the top level.
 *
 * Hosts (Railway, Docker...) are rows like systems, holding the systems the
 * agent placed on them, exactly as the canvas draws them.
 */

const INVITATION = 'architecture-proposal'

type Row = ReviewRow<ProposalNode>

export function ArchitectureProposalPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const workspaceId = useGraphStore(state => state.currentProject?.id ?? '')
  const {
    proposal, reviewing, cursor, selectedSystemKey, refusals, deciding, error,
    load, decide, decideHost, labelHost, beginReview, endReview, setCursor, selectSystem, focusSystem,
  } = useProposalStore(useShallow(state => ({
    proposal: state.proposal,
    reviewing: state.reviewing,
    cursor: state.cursor,
    selectedSystemKey: state.selectedSystemKey,
    refusals: state.refusals,
    deciding: state.deciding,
    error: state.error,
    load: state.load,
    decide: state.decide,
    decideHost: state.decideHost,
    labelHost: state.labelHost,
    beginReview: state.beginReview,
    endReview: state.endReview,
    setCursor: state.setCursor,
    selectSystem: state.selectSystem,
    focusSystem: state.focusSystem,
  })))

  const [rejecting, setRejecting] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [labelling, setLabelling] = useState<string | null>(null)
  // Branches the reviewer opened; everything else starts folded.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const listRef = useRef<HTMLOListElement>(null)

  // The dedicated review screen owns its initial load so it can draw the
  // proposal canvas and this list from one response. The floating workbench
  // panel still owns its own lifecycle.
  useEffect(() => {
    if (!embedded) void load(workspaceId)
  }, [workspaceId, load, embedded])

  const proposalId = proposal?.id
  useEffect(() => { setExpanded(new Set()) }, [proposalId])

  const systems = proposal?.systems ?? []
  const bySystemKey = useMemo(
    () => new Map(systems.map(system => [system.systemKey, system])),
    [systems],
  )
  const tree = useMemo(() => buildProposalTree(systems), [systems])
  const progress = useMemo(() => readProgress(systems), [systems])
  const hosting = useReviewHosting(proposal)
  const shownHosts = useMemo(() => new Set(hosting.infraNodes.map(host => host.id)), [hosting])

  // Each row's parent row: a system's parent system, a top-level system's
  // host, a host's enclosing platform.
  const parentOf = useMemo(() => {
    const parents = new Map<string, string | null>()
    for (const system of systems) {
      parents.set(system.systemKey, system.parentRefType === 'proposed_system'
        ? system.parentRefId ?? null
        : system.decision !== 'rejected' && system.hostRefId && shownHosts.has(system.hostRefId) ? `host:${system.hostRefId}` : null)
    }
    for (const host of hosting.infraNodes) {
      const enclosing = hosting.outer.get(host.id)
      parents.set(`host:${host.id}`, enclosing ? `host:${enclosing}` : null)
    }
    return parents
  }, [systems, hosting, shownHosts])

  // Flattened in display order so j/k walks what the eye walks, rather than
  // the order the daemon happened to return.
  const ordered = useMemo(() => reviewRows(tree, hosting, expanded), [tree, hosting, expanded])

  const selectedIndex = selectedSystemKey
    ? ordered.findIndex(row => row.key === selectedSystemKey)
    : -1
  const active = selectedIndex >= 0
    ? selectedIndex
    : Math.min(cursor, Math.max(ordered.length - 1, 0))

  const focusIndex = useCallback((index: number) => {
    const bounded = Math.max(0, Math.min(index, ordered.length - 1))
    setCursor(bounded)
    const key = ordered[bounded]?.key ?? null
    selectSystem(key)
    if (key) focusSystem(key)
  }, [ordered, setCursor, selectSystem, focusSystem])

  /** A host, the hosts inside it, and the top-level systems they hold. */
  const hostBranch = useCallback((hostId: string) => {
    const hostIds = [hostId]
    for (let index = 0; index < hostIds.length; index++) {
      for (const [inner, enclosing] of hosting.outer) if (enclosing === hostIds[index]) hostIds.push(inner)
    }
    const systemKeys = systems
      .filter(system => system.parentRefType === 'scope' && system.hostRefId && hostIds.includes(system.hostRefId))
      .map(system => system.systemKey)
    return { hostIds, systemKeys }
  }, [hosting, systems])

  const approve = useCallback((row: Row) => {
    if (row.kind === 'system') { void decide(row.key, 'approved'); return }
    const { hostIds, systemKeys } = hostBranch(row.host.id)
    void decideHost(hostIds.filter(id => hosting.infraNodes.find(host => host.id === id)?.status === 'proposed'), 'confirmed', systemKeys)
  }, [decide, decideHost, hostBranch, hosting])

  const dismissHost = useCallback((row: Row) => {
    if (row.kind === 'host') void decideHost([row.host.id], 'dismissed', [])
  }, [decideHost])

  const sendBack = useCallback((systemKey: string) => {
    if (!reason.trim()) return
    void decide(systemKey, 'rejected', reason.trim())
    setRejecting(null)
    setReason('')
  }, [decide, reason])

  const reviewOpen = embedded || reviewing

  // Keyboard triage, matching the Morning Delta so there is one way to review.
  useEffect(() => {
    if (!reviewOpen) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target instanceof Element && target.closest('.ambio-docs, .ambio-bin--documents')) return
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        if (event.key === 'Escape') { setRejecting(null); setReason('') }
        return
      }
      const current = ordered[active]
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault()
        focusIndex(active + 1)
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault()
        focusIndex(active - 1)
      } else if (event.key === 'Enter' && current) {
        event.preventDefault()
        approve(current)
      } else if ((event.key === 'r' || event.key === 'R') && current) {
        event.preventDefault()
        if (current.kind === 'host') dismissHost(current)
        else { setRejecting(current.key); setReason('') }
      } else if (event.key === 'Escape' && !embedded) {
        endReview()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reviewOpen, active, ordered, focusIndex, endReview, approve, dismissHost, embedded])

  // Selecting a deeply nested box on the canvas opens its ancestor path in
  // the rail, so the two review surfaces cannot disagree about what is active.
  useEffect(() => {
    if (!selectedSystemKey) return
    setExpanded(current => {
      const next = new Set(current)
      const seen = new Set<string>()
      let parent = parentOf.get(selectedSystemKey) ?? null
      while (parent && !seen.has(parent)) {
        seen.add(parent)
        next.add(parent)
        parent = parentOf.get(parent) ?? null
      }
      return next.size === current.size ? current : next
    })
  }, [selectedSystemKey, parentOf])

  // Follow the active row, not its row number: folding a branch above it
  // renumbers every row below, and that must not move the list.
  const activeKey = ordered[active]?.key
  const activeIndex = useRef(active)
  activeIndex.current = active
  useEffect(() => {
    if (!reviewOpen || !activeKey) return
    const node = listRef.current?.children[activeIndex.current] as HTMLElement | undefined
    node?.scrollIntoView({ block: 'nearest' })
  }, [reviewOpen, activeKey])

  const toggleBranch = useCallback((row: Row, index: number) => {
    const folding = expanded.has(row.key)
    // Folding away the active row would leave the cursor on whichever row
    // took its number; keep it on the branch that now stands for it.
    const holds = () => {
      const seen = new Set<string>()
      for (let parent = selectedSystemKey ? parentOf.get(selectedSystemKey) ?? null : null; parent && !seen.has(parent); parent = parentOf.get(parent) ?? null) {
        if (parent === row.key) return true
        seen.add(parent)
      }
      return false
    }
    if (folding && selectedSystemKey && holds()) {
      setCursor(index)
      selectSystem(row.key)
    }
    setExpanded(current => {
      const next = new Set(current)
      if (folding) next.delete(row.key)
      else next.add(row.key)
      return next
    })
  }, [expanded, selectedSystemKey, parentOf, setCursor, selectSystem])

  // The offer to review is a tenant of the interruption lane, like every other
  // thing that wants attention. It never opens itself: an agent finishing a
  // proposal while you are mid-thought must not seize the screen.
  const waiting = !embedded && Boolean(proposal) && !reviewing && progress.pending > 0
  useEffect(() => {
    if (!waiting || !proposal) {
      resolveInterruption(INVITATION)
      return
    }
    raiseInvitation(
      INVITATION,
      'An agent has proposed an architecture',
      describeProgress(progress),
      [{ label: 'Review it', primary: true, run: () => beginReview() }],
    )
  }, [waiting, proposal, progress.pending, beginReview])

  if (!reviewOpen || !proposal) return null

  return (
    <aside
      className={`ambio-proposal ${embedded ? 'ambio-proposal--embedded' : 'ambio-proposal--panel'}`}
      aria-label="Proposed architecture"
    >
      <header className="ambio-proposal__header">
        <span className="ambio-proposal__mode">Proposed architecture</span>
        <span className="ambio-proposal__progress">{describeProgress(progress)}</span>
        {!embedded && <button type="button" className="ambio-proposal__close" onClick={endReview} aria-label="Close review">
          ×
        </button>}
      </header>

      {proposal.rationale && (
        <p className="ambio-proposal__rationale">{proposal.rationale}</p>
      )}
      {error && <p className="ambio-proposal__error">{error}</p>}

      <ol className="ambio-proposal__list" ref={listRef}>
        {ordered.map((row, index) => {
          // Controls name a host fully ("Docker (llm-manager)"): several share "Docker".
          const name = row.kind === 'host' ? infraLabel(row.host) : row.node.name
          const refusal = refusals[row.key]
          const busy = deciding.includes(row.key)
          const isActive = index === active
          const open = expanded.has(row.key)
          const pending = row.kind === 'host' ? row.host.status === 'proposed' : row.node.decision === 'pending'
          const blocked = row.kind === 'system' ? blockedReason(row.node, bySystemKey) : null
          const count = row.kind === 'host'
            ? `runs ${row.childCount} ${row.childCount === 1 ? 'item' : 'items'}`
            : (() => {
              const branchFiles = proposalSubtreeFileCount(row.node)
              return `${branchFiles} ${branchFiles === 1 ? 'file' : 'files'}${row.childCount > 0 ? ' in branch' : ''}`
            })()
          return (
            <li
              key={row.key}
              className="ambio-proposal__item"
              data-kind={row.kind}
              data-active={isActive || undefined}
              data-decision={row.kind === 'host' ? row.host.status : row.node.decision}
              style={{ paddingLeft: `${12 + row.depth * 16}px` }}
              onClick={() => focusIndex(index)}
            >
              <div className="ambio-proposal__row">
                {row.childCount > 0 ? (
                  <button
                    type="button"
                    className="ambio-proposal__toggle"
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
                    aria-expanded={open}
                    onClick={event => {
                      event.stopPropagation()
                      toggleBranch(row, index)
                    }}
                  >
                    {open ? 'v' : '>'}
                  </button>
                ) : <span className="ambio-proposal__toggle-spacer" />}
                <span className="ambio-proposal__name">
                  {row.kind === 'host' ? row.host.name : name}
                  {row.kind === 'host' && labelling === row.host.id ? (
                    <input
                      autoFocus
                      className="ambio-proposal__subtitle-input"
                      aria-label={`Subtitle for ${name}`}
                      defaultValue={row.host.subtitle ?? ''}
                      onClick={event => event.stopPropagation()}
                      onKeyDown={event => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                        if (event.key === 'Escape') { event.currentTarget.value = row.host.subtitle ?? ''; event.currentTarget.blur() }
                      }}
                      onBlur={event => {
                        const value = event.currentTarget.value.trim()
                        setLabelling(null)
                        if (value !== (row.host.subtitle ?? '')) void labelHost(row.host.id, value)
                      }}
                    />
                  ) : row.kind === 'host' && (
                    <button
                      type="button"
                      className="ambio-proposal__subtitle"
                      aria-label={`Rename ${name}`}
                      title="Say which one this is"
                      onClick={event => { event.stopPropagation(); setLabelling(row.host.id) }}
                    >
                      {row.host.subtitle || 'add a subtitle'}
                    </button>
                  )}
                  {row.kind === 'host' && <span className="ambio-proposal__kind">Host</span>}
                </span>
                <span className="ambio-proposal__count">{count}</span>
                {/* Always in the row, so deciding never needs the row opened
                    first. Approving a branch approves what is pending in it. */}
                {pending ? (
                  <span className="ambio-proposal__decide">
                    <button
                      type="button"
                      className="ambio-proposal__approve"
                      disabled={busy}
                      aria-label={`${row.kind === 'host' ? 'Keep' : 'Approve'} ${name}`}
                      title={row.kind === 'host'
                        ? 'Keep this host and approve what runs on it'
                        : row.childCount > 0 ? 'Approve this and everything inside it' : 'Approve'}
                      onClick={() => approve(row)}
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      className="ambio-proposal__sendback"
                      disabled={busy}
                      aria-label={`${row.kind === 'host' ? 'Dismiss' : 'Send back'} ${name}`}
                      title={row.kind === 'host' ? 'Dismiss this host; what it runs stays on the map' : 'Send back with a reason'}
                      onClick={() => {
                        if (row.kind === 'host') dismissHost(row)
                        else { setRejecting(row.key); setReason('') }
                      }}
                    >
                      ✕
                    </button>
                  </span>
                ) : (
                  <span className="ambio-proposal__decided" data-decision={row.kind === 'host' ? 'approved' : row.node.decision}>
                    {row.kind === 'host' ? '✓ Kept' : row.node.decision === 'approved' ? '✓ Approved' : '↩ Sent back'}
                  </span>
                )}
              </div>

              {isActive && row.kind === 'host' && (
                <p className="ambio-proposal__purpose">Runs the systems inside it. Keep it to show it on the map, or dismiss it and its systems stay on the map without it.</p>
              )}

              {isActive && row.kind === 'system' && row.node.description && (
                <p className="ambio-proposal__purpose">{row.node.description}</p>
              )}

              {isActive && row.kind === 'system' && row.node.decision === 'rejected' && row.node.rejectionReason && (
                <p className="ambio-proposal__sentback">Sent back: {row.node.rejectionReason}</p>
              )}

              {row.kind === 'system' && row.node.decision === 'pending' && rejecting === row.key && (
                <div className="ambio-proposal__reject" onClick={event => event.stopPropagation()}>
                  <textarea
                    autoFocus
                    value={reason}
                    placeholder="What is wrong with it? The agent uses this to try again."
                    onChange={event => setReason(event.target.value)}
                  />
                  <div className="ambio-proposal__reject-actions">
                    <button type="button" onClick={() => { setRejecting(null); setReason('') }}>Cancel</button>
                    <button type="button" disabled={!reason.trim()} onClick={() => sendBack(row.key)}>
                      Send back
                    </button>
                  </div>
                </div>
              )}

              {/* A refusal is a sentence next to the control, never a disabled
                  button that explains nothing. */}
              {isActive && (refusal || blocked) && pending && (
                <p className="ambio-proposal__refusal">{refusal || blocked}</p>
              )}
            </li>
          )
        })}
      </ol>

      <footer className="ambio-proposal__footer">
        <span>{embedded
          ? 'W A S D pan, J K review, Enter approve, R send back'
          : 'J K move, Enter approve, R send back, Esc leave'}</span>
      </footer>
    </aside>
  )
}
