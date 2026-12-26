import type { NodeFx } from './sceneTypes.ts'

export function editNodeFxKind(
  exists: boolean,
  animate: boolean,
): NodeFx['kind'] | null {
  if (!exists) return 'enter'
  return animate ? 'edit' : null
}

/**
 * The words and ink for a node's activity, shared by the badge on a visible
 * file and the label a collapsed system shows for a file inside it, so the
 * same event reads the same wherever it surfaces.
 *
 * `enter` reads ADDED rather than CREATED: a file an agent builds waits in
 * Unsorted and only reaches the canvas when it is assigned, often well after
 * it was created.
 */
export function livingActivityLabel(kind: NodeFx['kind'] | undefined): string {
  switch (kind) {
    case 'enter': return 'ADDED'
    case 'edit': return 'EDITED'
    case 'exit': return 'DELETED'
    case 'classify': return 'MOVED'
    default: return 'IMPACT'
  }
}

export function livingActivityColor(kind: NodeFx['kind'] | undefined): string {
  if (kind === 'enter' || kind === 'surface-add') return '#2fa35d'
  if (kind === 'exit' || kind === 'surface-remove') return '#b6534b'
  return '#3c8f92'
}
