import type { DbDependency } from '../../shared/types.ts'
import { relationshipGroup, relationshipSummary } from './infraRoles.ts'

/**
 * The relationships the infrastructure sidebar shows on the canvas
 * (docs/INFRA.md, "Canvas placement"). Infra code talks to is not on the
 * canvas; it is a row in the sidebar. Selecting a row highlights every visible
 * box that touches it; selecting a system or file while the sidebar is open
 * lights each row it touches. Pure, so the merging and wording are tested
 * without a canvas.
 */
export interface InfraLink {
  key: string
  /** The visible canvas box that touches the row. */
  nodeId: string
  /** The sidebar row. */
  infraId: string
  kinds: string[]
  /** Distinct files behind the link. */
  files: number
  /** "Reads or writes its data, 2 files". */
  label: string
  /** Only an import is known: highlighted more quietly. */
  generic: boolean
}

export interface InfraLinkInput {
  /** A sidebar row is selected: find who touches it. */
  selectedInfraId: string | null
  /** Otherwise a canvas box is selected: find what it touches. */
  selectedNodeId: string | null
  dependencies: readonly DbDependency[]
  /** Rows the sidebar lists (anything not dismissed). */
  infraIds: ReadonlySet<string>
  /** file id → its system, and system id → its parent. */
  fileSystem: ReadonlyMap<string, string | null>
  systemParent: ReadonlyMap<string, string | null>
  /** Resolves any node id to the box actually drawn for it. */
  visibleNodeId: (id: string) => string | null
}

function withinSelection(srcId: string, srcType: string, selectedId: string, input: InfraLinkInput): boolean {
  if (srcId === selectedId) return true
  let systemId = srcType === 'system' ? input.systemParent.get(srcId) ?? null : input.fileSystem.get(srcId) ?? null
  const seen = new Set<string>()
  while (systemId && !seen.has(systemId)) {
    if (systemId === selectedId) return true
    seen.add(systemId)
    systemId = input.systemParent.get(systemId) ?? null
  }
  return false
}

export function infraLinks(input: InfraLinkInput): InfraLink[] {
  const { selectedInfraId, selectedNodeId } = input
  if (!selectedInfraId && !selectedNodeId) return []
  const groups = new Map<string, { nodeId: string; infraId: string; kinds: Set<string>; files: Set<string> }>()
  for (const dep of input.dependencies) {
    if (dep.dstType !== 'infra' || dep.status === 'dismissed' || !input.infraIds.has(dep.dst)) continue
    let nodeId: string | null
    if (selectedInfraId) {
      if (dep.dst !== selectedInfraId) continue
      nodeId = input.visibleNodeId(dep.src)
    } else {
      if (!withinSelection(dep.src, dep.srcType, selectedNodeId!, input)) continue
      nodeId = input.visibleNodeId(selectedNodeId!)
    }
    if (!nodeId) continue
    const key = `${nodeId}>${dep.dst}`
    const group = groups.get(key) ?? { nodeId, infraId: dep.dst, kinds: new Set<string>(), files: new Set<string>() }
    group.kinds.add(dep.dependencyType)
    group.files.add(dep.src)
    groups.set(key, group)
  }
  return [...groups.entries()].map(([key, group]) => ({
    key,
    nodeId: group.nodeId,
    infraId: group.infraId,
    kinds: [...group.kinds],
    files: group.files.size,
    label: relationshipSummary(group.kinds, group.files.size),
    generic: [...group.kinds].every(kind => relationshipGroup(kind).id === 'connected'),
  }))
}
