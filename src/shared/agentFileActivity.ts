/** A native file operation. A generic write leaves the effect to the indexer. */
export type AgentFileOperation = 'read' | 'write' | 'edit' | 'add' | 'delete'

export interface AgentFileTarget {
  path: string
  operation: AgentFileOperation
}

/** Work that is not a place on the map: what an agent's pointer says while it stays where it was. */
export type AgentDoing = 'tests' | 'commit' | 'git' | 'wait' | 'run' | 'search' | 'list' | 'web'
  | 'map' | 'map-write' | 'app' | 'picture' | 'team' | 'message' | 'agents' | 'stop'

/** A path as the agent named it, absolute or from the folder it works in: a file, a folder or a pattern, for whoever knows the project's files to find. */
export interface AgentWorkFile {
  path: string
  /** look: searched or listed, not opened. */
  operation: 'read' | 'write' | 'look'
  /** Named inside a script, where it may be only the end of a path. */
  loose?: true
}

/** What a step is doing (shared/agentWork.ts). */
export interface AgentStepWork {
  files: AgentWorkFile[]
  does: AgentDoing[]
  /** The app a tool belongs to, for 'app'. */
  label?: string
}

/** How a turn ended, for its pointer's last words. */
export type AgentTurnEnd = 'completed' | 'stopped' | 'failed' | 'limit'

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
  /** What the step is doing, whichever tool it used. */
  work?: AgentStepWork
  /** The step's files that really differ from when the turn began, with the lines it has added and removed in each. Sent once they are on disk. */
  counts?: Array<{ path: string; added: number; removed: number }>
  /** The turn is over: this thread does nothing more until its next turn. Carries no targets. */
  ended?: boolean
  /** How it ended; completed when not said. */
  outcome?: AgentTurnEnd
  /** The folder the agent works in: the project's own, or a worktree on another branch. */
  rootPath?: string
  /** A setup mapping run's step: it belongs to the mapping screen, not the Floor. */
  mapping?: boolean
  /** The agent is thinking; carries no targets. */
  thinking?: boolean
  /** With `thinking`: it has just said or finished something the map has no place for, so its thinking starts over. */
  said?: boolean
}

export function completedFileStep(status?: string): boolean {
  return status === 'completed' || status === 'success' || status === 'succeeded'
}

export function liveFileStepPhase(status?: string): 'running' | 'completed' | 'failed' | undefined {
  if (completedFileStep(status)) return 'completed'
  if (status === 'inProgress' || status === 'in_progress' || status === 'running') return 'running'
  if (status === 'failed' || status === 'error' || status === 'declined' || status === 'cancelled' || status === 'rejected' || status === 'timedOut') return 'failed'
}
