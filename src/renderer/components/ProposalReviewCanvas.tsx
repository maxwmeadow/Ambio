import { useCallback, useMemo } from 'react'
import type { DbFile, DbSystem, FloorLayout } from '../../shared/types'
import { AmbioCanvas } from '../canvas/AmbioCanvas'
import { buildProposalPreviewModel, proposalLayoutDependencies } from '../canvas/proposalPreview'
import { useGraphStore } from '../store/graphStore'
import { proposalSystemNodeId, useReviewHosting } from './useReviewHosting'
import { reviewHostFrames } from '../canvas/reviewHostFrames'
import { useProposalStore, type ProposalLayout, type ProposalSummary } from '../store/architectureProposalStore'

const systemNodeId = proposalSystemNodeId

const fileNodeId = (proposalId: string, membershipId: string) =>
  `proposal-file:${proposalId}:${membershipId}`

/**
 * Data adapter only. The rendered surface and every interaction are the real
 * AmbioCanvas; this component translates proposal keys at the persistence
 * boundary so unapproved nodes cannot enter the live Floor store.
 */
export function ProposalReviewCanvas({
  proposal,
  indexedSystems,
  indexedFiles,
  indexedLayouts,
  placedBinFileIds,
}: {
  proposal: ProposalSummary
  indexedSystems: readonly DbSystem[]
  indexedFiles: readonly DbFile[]
  indexedLayouts: readonly FloorLayout[]
  placedBinFileIds: ReadonlySet<string>
}) {
  const model = useMemo(
    () => buildProposalPreviewModel(proposal, indexedSystems, indexedFiles),
    [proposal, indexedSystems, indexedFiles],
  )
  const indexedDependencies = useGraphStore(state => state.dependencies)
  const layoutDependencies = useMemo(
    () => proposalLayoutDependencies(model.files, indexedDependencies),
    [model.files, indexedDependencies],
  )
  const previewLayouts = useProposalStore(state => state.previewLayouts)
  const saveLayouts = useProposalStore(state => state.saveLayouts)
  const setHostFrames = useProposalStore(state => state.setHostFrames)
  const moveHostFrames = useProposalStore(state => state.moveHostFrames)
  const selectedSystemKey = useProposalStore(state => state.selectedSystemKey)
  const selectSystem = useProposalStore(state => state.selectSystem)
  const focusToken = useProposalStore(state => state.focusToken)
  const focusedSystemKey = useProposalStore(state => state.focusedSystemKey)

  const systemKeyByNodeId = useMemo(() => new Map(proposal.systems.map(system => [
    systemNodeId(proposal.id, system.systemKey), system.systemKey,
  ])), [proposal.id, proposal.systems])
  const membershipByNodeId = useMemo(() => new Map(proposal.memberships.map(membership => [
    fileNodeId(proposal.id, membership.id), membership,
  ])), [proposal.id, proposal.memberships])
  const pendingKeys = useMemo(() => new Set(proposal.systems
    .filter(system => system.decision === 'pending')
    .map(system => system.systemKey)), [proposal.systems])
  const editableNodeIds = useMemo(() => new Set([
    ...[...systemKeyByNodeId].filter(([, key]) => pendingKeys.has(key)).map(([id]) => id),
    ...[...membershipByNodeId]
      .filter(([, membership]) => pendingKeys.has(membership.targetSystemKey))
      .map(([id]) => id),
  ]), [systemKeyByNodeId, membershipByNodeId, pendingKeys])

  // Hosts work like systems: the review shows the frames the agent put
  // systems in, and dropping a system into or out of one changes its host.
  const hosting = useReviewHosting(proposal)
  const hostIds = useMemo(() => new Set(hosting.infraNodes.map(node => node.id)), [hosting])
  const hostOfSystem = useMemo(() => new Map(proposal.systems.map(system => [system.systemKey, system.hostRefId ?? ''])), [proposal.systems])

  const floorLayouts = useMemo(() => {
    const modelIds = new Set([
      ...model.systems.map(system => system.id),
      ...model.files.map(file => file.id),
    ])
    const live = indexedLayouts.filter(layout => modelIds.has(layout.nodeId))
    const proposedKeys = new Set(model.layouts.map(layout => `${layout.nodeType}:${layout.nodeId}`))
    return [
      ...live.filter(layout => !proposedKeys.has(`${layout.nodeType}:${layout.nodeId}`)),
      ...model.layouts,
    ]
  }, [model, indexedLayouts])

  const onSelectNode = useCallback((nodeId: string | null) => {
    if (!nodeId) {
      selectSystem(null)
      return
    }
    selectSystem(
      systemKeyByNodeId.get(nodeId)
        ?? membershipByNodeId.get(nodeId)?.targetSystemKey
        ?? (hostIds.has(nodeId) ? `host:${nodeId}` : null),
    )
  }, [selectSystem, systemKeyByNodeId, membershipByNodeId, hostIds])

  const translateLayouts = useCallback((
    updates: Array<Omit<FloorLayout, 'workspaceId' | 'updatedAt'>>,
  ) => {
    // Host frames are drawn from detection, not saved with the proposal; an
    // approval sends them (moveHostFrames).
    updates = updates.filter(update => update.nodeType !== 'infra')
    if (updates.length === 0) return []
    const translated = updates.map((update): ProposalLayout | null => {
      const systemKey = systemKeyByNodeId.get(update.nodeId)
      const membership = membershipByNodeId.get(update.nodeId)
      if (!systemKey && !membership) return null
      const host = systemKey && update.parentNodeId && hostIds.has(update.parentNodeId) ? update.parentNodeId : null
      const proposedParent = update.parentNodeId
        ? systemKeyByNodeId.get(update.parentNodeId)
        : undefined
      const isScope = !update.parentNodeId || !!host || (
        proposal.parentScopeType === 'system' && update.parentNodeId === proposal.parentScopeId
      )
      // Out of a host frame that was on screen means the reviewer took it out;
      // a host not drawn yet (infra still loading) says nothing.
      const currentHost = systemKey ? hostOfSystem.get(systemKey) ?? '' : ''
      const hostRefId = host ?? (systemKey && isScope && currentHost && hostIds.has(currentHost) ? '' : undefined)
      const parentRefType: ProposalLayout['parentRefType'] = isScope
        ? 'scope'
        : proposedParent
          ? 'proposed_system'
          : 'live_system'
      if (membership && parentRefType !== 'proposed_system') return null
      return {
        nodeType: systemKey ? 'system' : 'file',
        nodeKey: systemKey ?? membership!.id,
        parentRefType,
        parentRefId: parentRefType === 'scope'
          ? ''
          : proposedParent ?? update.parentNodeId ?? '',
        positionX: update.positionX,
        positionY: update.positionY,
        width: update.width,
        height: update.height,
        scale: update.scale,
        interiorScale: update.interiorScale,
        ...(hostRefId !== undefined ? { hostRefId } : {}),
      }
    })
    if (translated.some(layout => layout === null) ||
        updates.some(update => !editableNodeIds.has(update.nodeId))) {
      throw new Error('That gesture would modify an approved or live node.')
    }
    return translated as ProposalLayout[]
  }, [systemKeyByNodeId, membershipByNodeId, proposal.parentScopeType, proposal.parentScopeId, editableNodeIds, hostIds, hostOfSystem])

  const onPreviewLayouts = useCallback((
    updates: Array<Omit<FloorLayout, 'workspaceId' | 'updatedAt'>>,
  ) => {
    const layouts = translateLayouts(updates)
    if (layouts.length) previewLayouts(layouts)
  }, [previewLayouts, translateLayouts])

  const onSaveLayouts = useCallback(async (
    updates: Array<Omit<FloorLayout, 'workspaceId' | 'updatedAt'>>,
  ) => {
    moveHostFrames(reviewHostFrames(updates))
    const layouts = translateLayouts(updates)
    if (layouts.length) await saveLayouts(layouts)
  }, [moveHostFrames, saveLayouts, translateLayouts])

  const reviewScene = useMemo(() => ({
    // Layout saves and branch decisions must not create a "new" camera scene.
    // The proposal is one review surface for its whole lifetime.
    id: `proposal:${proposal.id}`,
    workspaceId: proposal.workspaceId,
    systems: model.systems,
    files: model.files,
    binFiles: indexedFiles,
    placedBinFileIds,
    floorLayouts,
    layoutDependencies,
    editableNodeIds,
    // The review list keys a host row `host:<id>`.
    selectedNodeId: selectedSystemKey
      ? selectedSystemKey.startsWith('host:') ? selectedSystemKey.slice(5) : systemNodeId(proposal.id, selectedSystemKey)
      : null,
    focusNodeId: focusedSystemKey
      ? focusedSystemKey.startsWith('host:') ? focusedSystemKey.slice(5) : systemNodeId(proposal.id, focusedSystemKey)
      : null,
    focusToken,
    onSelectNode,
    onPreviewLayouts,
    onSaveLayouts,
    onHostFrames: setHostFrames,
    // No hosts: the scene keeps its stable empty infra, so saves don't re-plan it.
    hosting: hosting.infraNodes.length > 0 ? hosting : undefined,
  }), [proposal.id, proposal.workspaceId, model, indexedFiles, placedBinFileIds, floorLayouts, editableNodeIds, layoutDependencies, selectedSystemKey, focusedSystemKey, focusToken, onSelectNode, onPreviewLayouts, onSaveLayouts, setHostFrames, hosting])

  return <AmbioCanvas reviewScene={reviewScene} />
}
