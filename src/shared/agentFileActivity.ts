/** A native file operation. A generic write leaves the effect to the indexer. */
export type AgentFileOperation = 'read' | 'write' | 'edit' | 'add' | 'delete'

export interface AgentFileTarget {
  path: string
  operation: AgentFileOperation
}

/** A file step update scoped by the launching process. Omitted phase means completed. */
export interface AgentFileStep {
  workspaceId: string
  threadId?: string
  itemId: string
  runId?: string
  at: number
  targets: AgentFileTarget[]
  phase?: 'running' | 'failed'
}

export function completedFileStep(status?: string): boolean {
  return status === 'completed' || status === 'success' || status === 'succeeded'
}

export function liveFileStepPhase(status?: string): 'running' | 'completed' | 'failed' | undefined {
  if (completedFileStep(status)) return 'completed'
  if (status === 'inProgress' || status === 'in_progress' || status === 'running') return 'running'
  if (status === 'failed' || status === 'error' || status === 'declined' || status === 'cancelled' || status === 'rejected' || status === 'timedOut') return 'failed'
}
