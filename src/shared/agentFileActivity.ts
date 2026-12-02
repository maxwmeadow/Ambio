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
  /** The agent host that took the step ("claude-code", "codex", "ambio-chat"). */
  agent?: string
  /** The turn is over: this thread does nothing more until its next turn. Carries no targets. */
  ended?: boolean
  /** The folder the agent works in: the project's own, or a worktree on another branch. */
  rootPath?: string
  /** A setup mapping run's step: it belongs to the mapping screen, not the Floor. */
  mapping?: boolean
  /** What the agent is thinking or running now, in a line; carries no targets. */
  thought?: string
}

export function completedFileStep(status?: string): boolean {
  return status === 'completed' || status === 'success' || status === 'succeeded'
}

export function liveFileStepPhase(status?: string): 'running' | 'completed' | 'failed' | undefined {
  if (completedFileStep(status)) return 'completed'
  if (status === 'inProgress' || status === 'in_progress' || status === 'running') return 'running'
  if (status === 'failed' || status === 'error' || status === 'declined' || status === 'cancelled' || status === 'rejected' || status === 'timedOut') return 'failed'
}
