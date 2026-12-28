import type { Node } from '@xyflow/react'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility.ts'
import type { linkedFileChanges } from './agentFileActivity.ts'
import type { AgentFileStep } from '../../shared/agentFileActivity.ts'

/** The agent step behind a change the map is showing on a node. */
export interface AgentFileMark {
  operation: 'edit' | 'add' | 'delete'
  key: number
  step: AgentFileStep
}

/** A projection, like every live signal: when it goes, the untouched nodes are back. */
export function applyAgentFileMarks<T extends { id: string; data?: Record<string, unknown> }>(nodes: T[], marks: Record<string, AgentFileMark>): T[] {
  if (!Object.keys(marks).length) return nodes
  return nodes.map(node => marks[node.id] ? { ...node, data: { ...node.data, agentFileMark: marks[node.id] } } : node)
}

/** Labels ride the indexer's existing change effect, including on a collapsed system. */
export function surfaceAgentFileWrites(
  nodes: Node[], rows: ReturnType<typeof linkedFileChanges>, fx: Record<string, { key: number }>, options?: LivingVisibilityOptions,
): Record<string, AgentFileMark> {
  const writes = rows.flatMap(({ change, step }) => change && step && fx[change.fileId]?.key === change.key ? [{ change, step }] : [])
  if (!writes.length) return {}
  const visibility = livingVisibilityIndex(nodes, options)
  const marks: Record<string, AgentFileMark> = {}
  for (const { change, step } of writes) {
    const id = visibility.visibleNodeId(change.fileId) ?? change.fileId
    marks[id] ??= { operation: change.operation, key: change.key, step }
  }
  return marks
}
