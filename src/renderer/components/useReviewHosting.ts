import { useEffect, useMemo } from 'react'
import { reviewHosting } from '../canvas/hostingPlan'
import { useGraphStore } from '../store/graphStore'
import type { ProposalSummary } from '../store/architectureProposalStore'

export const proposalSystemNodeId = (proposalId: string, systemKey: string) =>
  `proposal:${proposalId}:${systemKey}`

/**
 * The hosts a proposal review shows, shared by the review list and the review
 * canvas so both draw the same frames. Which platform runs which container
 * lives in the infra contents, so they are loaded for the proposal's project.
 */
export function useReviewHosting(proposal: ProposalSummary | null) {
  const infraNodes = useGraphStore(state => state.infraNodes)
  const infraContents = useGraphStore(state => state.infraContents)
  const infraDetailsWorkspaceId = useGraphStore(state => state.infraDetailsWorkspaceId)
  const workspaceId = proposal?.workspaceId
  useEffect(() => {
    if (workspaceId && infraDetailsWorkspaceId !== workspaceId) void useGraphStore.getState().loadInfraDetails(workspaceId)
  }, [infraDetailsWorkspaceId, workspaceId])
  return useMemo(() => reviewHosting(
    (proposal?.systems ?? []).map(system => ({
      nodeId: proposalSystemNodeId(proposal!.id, system.systemKey),
      hostRefId: system.hostRefId,
      topLevel: system.parentRefType === 'scope',
      rejected: system.decision === 'rejected',
    })),
    infraNodes, infraContents, proposal?.workspaceId ?? '',
  ), [proposal?.id, proposal?.systems, proposal?.workspaceId, infraNodes, infraContents])
}
