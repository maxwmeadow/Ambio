import type { Node } from '@xyflow/react'
import type { FloorModel } from './scene/usePreparedFloorGeometry'
import { absoluteRects } from './folderAnchors.ts'
import type { SheetHome } from './sheetArrangement'
import { layoutForSceneNode } from './sheetFromSelection.ts'

type SheetScene = Pick<FloorModel, 'systems' | 'files' | 'infraNodes' | 'dependencies' | 'layouts'>
/** Above this many top-level items a sheet stays as the Floor has it. */
const GATHER_LIMIT = 300

/**
 * Keep the live context referenced by visible sheets and the contents of its
 * containers: systems, and infrastructure with what it hosts.
 */
export function scopeSheetScene(
  model: SheetScene,
  members: Iterable<string>,
  moves: ReadonlyMap<string, string | null>,
  floorNodes: readonly Node[],
  workspaceId: string,
  /** What this sheet says the place of; the rest is the sheet's to arrange. */
  placed: ReadonlySet<string> = new Set(),
  /** What the sheet took away, which still counts as shown. */
  removed: ReadonlySet<string> = new Set(),
): SheetScene & Required<Pick<FloorModel, 'sheetHomes' | 'sheetPlaced'>> {
  const ids = new Set(members)
  if (ids.size === 0) return { systems: [], files: [], infraNodes: [], dependencies: [], layouts: [], sheetHomes: new Map(), sheetPlaced: new Set() }
  const containerIds = new Set([...model.systems.map(system => system.id), ...model.infraNodes.map(infra => infra.id)])
  const layouts = new Map(model.layouts.map(layout => [layout.nodeId, layout]))
  const children = new Map<string, string[]>()
  const addChild = (id: string, parentId: string | null | undefined) => {
    if (!parentId || !containerIds.has(parentId)) return
    const siblings = children.get(parentId)
    if (siblings) siblings.push(id)
    else children.set(parentId, [id])
  }
  for (const system of model.systems) {
    addChild(system.id, system.parentId)
    addChild(system.id, layouts.get(system.id)?.parentNodeId)
  }
  for (const file of model.files) {
    addChild(file.id, file.systemId)
    addChild(file.id, layouts.get(file.id)?.parentNodeId)
  }
  for (const infra of model.infraNodes) addChild(infra.id, layouts.get(infra.id)?.parentNodeId)
  // Hosting the Floor places from RUNS_ON/DEPLOYS_TO but has not saved yet.
  for (const node of floorNodes) addChild(node.id, node.parentId)
  // Set iteration also visits entries added while walking the descendants.
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }

  const floor = new Map(floorNodes.map(node => [node.id, node]))
  const scopedLayouts = []
  const rects = absoluteRects(floorNodes)
  const lifted = new Set<string>()
  for (const id of ids) {
    const node = floor.get(id)
    let layout = layouts.get(id)
    if (!layout && node && !moves.has(id)) {
      layout = { ...layoutForSceneNode(node, floor.get(node.parentId ?? '')), workspaceId, updatedAt: 0, placedBy: 'hand' }
    }
    if (!layout) continue
    if (layout.parentNodeId && !ids.has(layout.parentNodeId)) {
      // A child shown without the frame it sits in on the Floor stands beside
      // whole systems here, so it is shown at full size as they are.
      const parent = floor.get(layout.parentNodeId)
      const origin = rects.get(layout.parentNodeId)
      const parentScale = Number(parent?.data.contentScale ?? parent?.data.worldScale ?? 1)
      lifted.add(id)
      layout = {
        ...layout, parentNodeId: null, parentNodeType: null, containmentKind: 'root',
        positionX: (origin?.x ?? 0) + layout.positionX * parentScale,
        positionY: (origin?.y ?? 0) + layout.positionY * parentScale,
        scale: 1,
      }
    }
    scopedLayouts.push(layout)
  }

  // A sheet of a few systems closes the gaps the rest of the Floor leaves; one
  // that shows most of the Floor keeps the Floor's own arrangement.
  const roots = scopedLayouts.filter(layout => !layout.parentNodeId)
  const floorRoots = floorNodes.filter(node => !node.parentId && node.type === 'system')
  const gather = roots.length <= GATHER_LIMIT && floorRoots.filter(node => ids.has(node.id) || removed.has(node.id)).length * 2 < floorRoots.length
  const sheetHomes = new Map<string, SheetHome>()
  if (gather || lifted.size) for (const { nodeId } of roots) {
    const rect = rects.get(nodeId)
    if (rect && !moves.has(nodeId)) sheetHomes.set(nodeId, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, gather })
  }
  const sheetPlaced = new Set([...ids].filter(id => placed.has(id) || !gather && floor.has(id) && !lifted.has(id) && !moves.has(id)))

  return {
    sheetHomes, sheetPlaced,
    systems: model.systems.filter(system => ids.has(system.id)),
    files: model.files.filter(file => ids.has(file.id)),
    infraNodes: model.infraNodes.filter(infra => ids.has(infra.id)),
    dependencies: model.dependencies.filter(edge => ids.has(edge.src) && ids.has(edge.dst)),
    layouts: scopedLayouts,
  }
}
