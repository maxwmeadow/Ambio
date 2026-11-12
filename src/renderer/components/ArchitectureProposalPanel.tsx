import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGraphStore } from '../store/graphStore'
import { useProposalStore } from '../store/architectureProposalStore.ts'
import {
  blockedReason,
  buildProposalTree,
  describeProgress,
  flattenVisibleProposalTree,
  proposalSubtreeFileCount,
  readProgress,
  type ProposalNode,
} from '../canvas/architectureProposal.ts'
import { raiseInvitation, resolveInterruption } from '../store/interruptionStore.ts'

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
 * other sixty are folded inside them.
 */

const INVITATION = 'architecture-proposal'

export function ArchitectureProposalPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const workspaceId = useGraphStore(state => state.currentProject?.id ?? '')
  const {
    proposal, reviewing, cursor, selectedSystemKey, refusals, deciding, error,
    load, decide, beginReview, endReview, setCursor, selectSystem, focusSystem,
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
    beginReview: state.beginReview,
    endReview: state.endReview,
    setCursor: state.setCursor,
    selectSystem: state.selectSystem,
    focusSystem: state.focusSystem,
  })))

  const [rejecting, setRejecting] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const listRef = useRef<HTMLOListElement>(null)

  // The dedicated review screen owns its initial load so it can draw the
  // proposal canvas and this list from one response. The floating workbench
  // panel still owns its own lifecycle.
  useEffect(() => {
    if (!embedded) void load(workspaceId)
  }, [workspaceId, load, embedded])

  const systems = proposal?.systems ?? []
  const bySystemKey = useMemo(
    () => new Map(systems.map(system => [system.systemKey, system])),
    [systems],
  )
  const tree = useMemo(() => buildProposalTree(systems), [systems])
  const progress = useMemo(() => readProgress(systems), [systems])

  // Flattened in display order so j/k walks what the eye walks, rather than
  // the order the daemon happened to return.
  const ordered = useMemo(
    () => flattenVisibleProposalTree(tree, collapsed),
    [tree, collapsed],
  )

  const selectedIndex = selectedSystemKey
    ? ordered.findIndex(({ node }) => node.systemKey === selectedSystemKey)
    : -1
  const active = selectedIndex >= 0
    ? selectedIndex
    : Math.min(cursor, Math.max(ordered.length - 1, 0))

  const focusIndex = useCallback((index: number) => {
    const bounded = Math.max(0, Math.min(index, ordered.length - 1))
    setCursor(bounded)
    const key = ordered[bounded]?.node.systemKey ?? null
    selectSystem(key)
    if (key) focusSystem(key)
  }, [ordered, setCursor, selectSystem, focusSystem])

  const approve = useCallback((systemKey: string) => {
    void decide(systemKey, 'approved')
  }, [decide])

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
      const current = ordered[active]?.node
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault()
        focusIndex(active + 1)
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault()
        focusIndex(active - 1)
      } else if (event.key === 'Enter' && current) {
        event.preventDefault()
        approve(current.systemKey)
      } else if ((event.key === 'r' || event.key === 'R') && current) {
        event.preventDefault()
        setRejecting(current.systemKey)
        setReason('')
      } else if (event.key === 'Escape' && !embedded) {
        endReview()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reviewOpen, active, ordered, focusIndex, endReview, approve, embedded])

  // Selecting a deeply nested box on the canvas opens its ancestor path in
  // the rail, so the two review surfaces cannot disagree about what is active.
  useEffect(() => {
    if (!selectedSystemKey) return
    const parents = new Map(systems.map(system => [
      system.systemKey,
      system.parentRefType === 'proposed_system' ? system.parentRefId ?? null : null,
    ]))
    setCollapsed(current => {
      const next = new Set(current)
      let parent = parents.get(selectedSystemKey) ?? null
      while (parent) {
        next.delete(parent)
        parent = parents.get(parent) ?? null
      }
      return next.size === current.size && [...next].every(key => current.has(key)) ? current : next
    })
  }, [selectedSystemKey, systems])

  // Follow the active system, not its row number: folding a branch above it
  // renumbers every row below, and that must not move the list.
  const activeKey = ordered[active]?.node.systemKey
  const activeIndex = useRef(active)
  activeIndex.current = active
  useEffect(() => {
    if (!reviewOpen || !activeKey) return
    const node = listRef.current?.children[activeIndex.current] as HTMLElement | undefined
    node?.scrollIntoView({ block: 'nearest' })
  }, [reviewOpen, activeKey])

  const toggleBranch = useCallback((node: ProposalNode, index: number) => {
    const folding = !collapsed.has(node.systemKey)
    // Folding away the active system would leave the cursor on whichever row
    // took its number; keep it on the branch that now stands for it.
    const holds = (branch: ProposalNode): boolean =>
      branch.children.some(child => child.systemKey === selectedSystemKey || holds(child))
    if (folding && selectedSystemKey && holds(node)) {
      setCursor(index)
      selectSystem(node.systemKey)
    }
    setCollapsed(current => {
      const next = new Set(current)
      if (folding) next.add(node.systemKey)
      else next.delete(node.systemKey)
      return next
    })
  }, [collapsed, selectedSystemKey, setCursor, selectSystem])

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
        {ordered.map(({ node, depth }, index) => {
          const blocked = blockedReason(node, bySystemKey)
          const refusal = refusals[node.systemKey]
          const busy = deciding.includes(node.systemKey)
          const isActive = index === active
          const branchFiles = proposalSubtreeFileCount(node)
          return (
            <li
              key={node.systemKey}
              className="ambio-proposal__item"
              data-active={index === active || undefined}
              data-decision={node.decision}
              style={{ paddingLeft: `${12 + depth * 16}px` }}
              onClick={() => focusIndex(index)}
            >
              <div className="ambio-proposal__row">
                {node.children.length > 0 ? (
                  <button
                    type="button"
                    className="ambio-proposal__toggle"
                    aria-label={`${collapsed.has(node.systemKey) ? 'Expand' : 'Collapse'} ${node.name}`}
                    aria-expanded={!collapsed.has(node.systemKey)}
                    onClick={event => {
                      event.stopPropagation()
                      toggleBranch(node, index)
                    }}
                  >
                    {collapsed.has(node.systemKey) ? '>' : 'v'}
                  </button>
                ) : <span className="ambio-proposal__toggle-spacer" />}
                <span className="ambio-proposal__name">{node.name}</span>
                <span className="ambio-proposal__count">
                  {branchFiles} {branchFiles === 1 ? 'file' : 'files'}{node.children.length > 0 ? ' in branch' : ''}
                </span>
                {/* Always in the row, so deciding never needs the row opened
                    first. Approving a branch approves what is pending in it. */}
                {node.decision === 'pending' ? (
                  <span className="ambio-proposal__decide">
                    <button
                      type="button"
                      className="ambio-proposal__approve"
                      disabled={busy}
                      aria-label={`Approve ${node.name}`}
                      title={node.children.length > 0 ? 'Approve this and everything inside it' : 'Approve'}
                      onClick={() => approve(node.systemKey)}
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      className="ambio-proposal__sendback"
                      disabled={busy}
                      aria-label={`Send back ${node.name}`}
                      title="Send back with a reason"
                      onClick={() => { setRejecting(node.systemKey); setReason('') }}
                    >
                      ✕
                    </button>
                  </span>
                ) : (
                  <span className="ambio-proposal__decided" data-decision={node.decision}>
                    {node.decision === 'approved' ? '✓ Approved' : '↩ Sent back'}
                  </span>
                )}
              </div>

              {isActive && node.description && (
                <p className="ambio-proposal__purpose">{node.description}</p>
              )}

              {isActive && node.decision === 'rejected' && node.rejectionReason && (
                <p className="ambio-proposal__sentback">Sent back: {node.rejectionReason}</p>
              )}

              {node.decision === 'pending' && rejecting === node.systemKey && (
                <div className="ambio-proposal__reject" onClick={event => event.stopPropagation()}>
                  <textarea
                    autoFocus
                    value={reason}
                    placeholder="What is wrong with it? The agent uses this to try again."
                    onChange={event => setReason(event.target.value)}
                  />
                  <div className="ambio-proposal__reject-actions">
                    <button type="button" onClick={() => { setRejecting(null); setReason('') }}>Cancel</button>
                    <button type="button" disabled={!reason.trim()} onClick={() => sendBack(node.systemKey)}>
                      Send back
                    </button>
                  </div>
                </div>
              )}

              {/* A refusal is a sentence next to the control, never a disabled
                  button that explains nothing. */}
              {isActive && (refusal || blocked) && node.decision === 'pending' && (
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
