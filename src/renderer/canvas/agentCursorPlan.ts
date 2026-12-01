import type { Node } from '@xyflow/react'
import { absoluteRects } from './folderAnchors.ts'
import type { LivingRect } from './livingEdgeGeometry.ts'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility.ts'
import type { AgentCursor, AgentCursors } from './agentCursors.ts'

/**
 * Where each agent cursor is on the map as drawn right now: the visible
 * nodes it works on, and for anything hidden inside a collapsed system, the
 * container that stands in for it, the path down to it, and the boundaries
 * the cursor crosses to get there.
 */

export interface HiddenTarget {
  containerId: string
  /** Visible container first, then each hidden system down to the file. */
  crumbs: string[]
  name: string
}

export interface CursorPlan {
  cursor: AgentCursor
  /** Visible rectangles the cursor is working on, one per visible node. */
  spots: LivingRect[]
  hidden: HiddenTarget[]
  /** Visible containers it enters to reach hidden targets, outermost first. */
  crossings: LivingRect[]
}

function nodeLabel(node: Node | undefined, options: LivingVisibilityOptions, id: string): string | undefined {
  const data = node?.data as { name?: unknown; label?: unknown; displayName?: unknown } | undefined
  const value = options.labelById?.get(id) ?? data?.displayName ?? data?.name ?? data?.label
  return typeof value === 'string' && value ? value : undefined
}

export function planCursors(cursors: AgentCursors, nodes: readonly Node[], options: LivingVisibilityOptions): CursorPlan[] {
  const list = Object.values(cursors)
  if (!list.length) return []
  const rects = absoluteRects(nodes)
  const index = livingVisibilityIndex(nodes as Node[], options)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const parentOf = (id: string) => options.semanticParentById?.get(id) ?? byId.get(id)?.parentId ?? null
  return list.map(cursor => {
    const spotIds: string[] = []
    const hidden: HiddenTarget[] = []
    const crossingIds: string[] = []
    for (const target of cursor.targets) {
      const visible = index.visibleNodeId(target)
      if (!visible || !rects.has(visible)) continue
      if (!spotIds.includes(visible)) spotIds.push(visible)
      if (visible === target) continue
      hidden.push({
        containerId: visible,
        crumbs: crumbsDown(target, visible, byId, parentOf, options),
        name: nodeLabel(byId.get(target), options, target) ?? (cursor.targets.length === 1 ? cursor.subject : 'a file'),
      })
      const entered: string[] = []
      for (let id: string | null = visible; id; id = parentOf(id)) if (rects.has(id) && index.visibleNodeId(id) === id) entered.unshift(id)
      for (const id of entered.slice(-3)) if (!crossingIds.includes(id)) crossingIds.push(id)
    }
    return {
      cursor,
      spots: spotIds.map(id => rects.get(id)!),
      hidden,
      crossings: crossingIds.map(id => rects.get(id)!),
    }
  })
}


/** The visible container's name, then each hidden system down to the file. */
function crumbsDown(
  target: string, visible: string, byId: ReadonlyMap<string, Node>,
  parentOf: (id: string) => string | null, options: LivingVisibilityOptions,
): string[] {
  const chain: string[] = []
  for (let id = parentOf(target); id && id !== visible; id = parentOf(id)) {
    const label = nodeLabel(byId.get(id), options, id)
    if (label) chain.unshift(label)
  }
  const containerName = nodeLabel(byId.get(visible), options, visible)
  return containerName ? [containerName, ...chain] : chain
}

/** One line of a card's code skeleton, in percent of the card's width. */
export interface SkeletonLine { indent: number; width: number }

/**
 * The code skeleton on a peek card, drawn from the file's name: the same file
 * always looks the same, and no two files look alike. Lines step in and out
 * like nested code (a header, an indented body, a closing line), so a burst
 * of cards reads as different files, not one stamp repeated.
 */
export function skeletonLines(name: string): SkeletonLine[] {
  let seed = 2166136261
  for (const char of name) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619)
  const next = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507)
    seed = Math.imul(seed ^ (seed >>> 13), 3266489909)
    return ((seed ^= seed >>> 16) >>> 0) / 4294967296
  }
  const count = 4 + Math.floor(next() * 3)
  const lines: SkeletonLine[] = []
  let depth = 0
  for (let index = 0; index < count; index++) {
    const last = index === count - 1
    if (index > 0) depth = last ? Math.max(0, depth - 1) : Math.max(0, Math.min(2, depth + (next() < 0.45 ? 1 : next() < 0.5 ? -1 : 0)))
    const indent = depth * 8
    const room = 100 - indent
    const width = last ? 18 + next() * 20 : Math.round(room * (0.38 + next() * 0.6))
    lines.push({ indent, width: Math.round(Math.min(room, width)) })
  }
  return lines
}

/** How fast, and how late, a card's scan sweeps: its own for every file. */
export function scanPace(name: string): Record<'--scan-pace' | '--scan-delay', string> {
  const lines = skeletonLines(name)
  const spread = lines.reduce((sum, line) => sum + line.width + line.indent, 0)
  return { '--scan-pace': `${(0.62 + lines.length * 0.06 + (spread % 17) / 100).toFixed(2)}s`, '--scan-delay': `${((spread % 23) / 100).toFixed(2)}s` }
}
