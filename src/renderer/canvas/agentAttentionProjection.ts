import type { Node } from '@xyflow/react'
import type { AgentAttention } from './agentActionVisual.ts'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility.ts'
import type { linkedFileChanges } from './agentFileActivity.ts'
import type { AgentFileStep } from '../../shared/agentFileActivity.ts'

export interface AgentFileMark {
  operation: 'read' | 'write' | 'edit' | 'add' | 'delete'
  key: number
  step?: AgentFileStep
  /** The agent's colour. */
  color?: string
  /** Shown on a visible container for something hidden inside it. */
  surfaced?: boolean
}

/**
 * Projects agent attention onto canvas nodes.
 *
 * Kept separate from the signal logic in `agentActionVisual.ts` so that module
 * stays free of canvas concerns and testable on plain objects.
 *
 * Like every other live signal in Ambio this is a PROJECTION, never canvas
 * state: layout, selection, zoom and sheet passes cannot overwrite an in-flight
 * attention glow, and when the signal expires the untouched nodes return.
 */

interface AttentionNode {
  id: string
  data?: Record<string, unknown>
}

export function applyAgentAttention<T extends AttentionNode>(
  nodes: T[],
  attention: Record<string, AgentAttention>,
  writes: Record<string, AgentFileMark> = {},
): T[] {
  if (Object.keys(attention).length === 0 && Object.keys(writes).length === 0) return nodes
  let touched = false
  const projected = nodes.map(node => {
    const signal = attention[node.id]
    const write = writes[node.id]
    if (!signal && !write) return node
    touched = true
    return {
      ...node,
      data: {
        ...node.data,
        agentFileMark: write ?? (signal ? {
          operation: signal.operation ?? 'read', key: signal.pulseKey ?? signal.key, step: signal.step,
          color: signal.color, surfaced: !signal.targets.includes(node.id),
        } : undefined),
      },
    }
  })
  return touched ? projected : nodes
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

/**
 * Resolves attention to the nearest VISIBLE ancestor, the same way live
 * relationship flows do. An agent reading a file zoomed out of view should
 * still register on the system that contains it - otherwise sweeping a large
 * codebase looks like nothing is happening at all.
 */
export function surfaceAgentAttention(
  nodes: Node[],
  attention: Record<string, AgentAttention>,
  options?: LivingVisibilityOptions,
): Record<string, AgentAttention> {
  if (Object.keys(attention).length === 0) return attention
  const index = livingVisibilityIndex(nodes, options)
  const surfaced: Record<string, AgentAttention> = {}
  for (const [id, signal] of Object.entries(attention)) {
    const visible = index.visibleNodeId(id) ?? id
    // The newest signal wins a shared ancestor, so a sweep across many hidden
    // files reads as one steady glow on their container.
    const existing = surfaced[visible]
    if (!existing || signal.key > existing.key) surfaced[visible] = signal
  }
  return surfaced
}
