import type { DbSystem, DbFile, DbInfraNode, DbDependency, FloorLayout, FloorNodeType } from '../../../shared/types'
import { FRAME_ITEM_GAP, FRAME_ROOT_GAP, frameContentInsets, normalizeGeometry, type FrameGeometry } from '../frameGeometry.ts'
import { packFrame, placeIncoming, placeNearest } from '../packing.ts'
import { clearFrameChrome, compressFrameToContainChildren, fitFrameAmongSiblings, growFrameToContainChildren, moveFrameClear, orderFramePlacementCandidates, overlaps, placeInfraBand, separateOverlappingSteps } from '../incrementalFrameLayout.ts'
import { arrangeSheetRoots, type SheetHome } from '../sheetArrangement.ts'
import { INFRA_CARD_SIZE, PLATFORM_FRAME_SIZE } from '../infraRoles.ts'
import type { FloorSceneDescriptor } from '../floorSceneProjection'

export type GeometrySystem = Pick<DbSystem, 'id' | 'parentId' | 'positionX' | 'positionY' | 'width' | 'height'> & {
  inferredRepository?: boolean
  autoSize?: boolean
}
export type GeometryFile = Pick<DbFile, 'id' | 'systemId' | 'positionX' | 'positionY' | 'width' | 'height'>
export type GeometryInfra = Pick<DbInfraNode, 'id' | 'category' | 'positionX' | 'positionY'>
export type GeometryDependency = Pick<DbDependency, 'src' | 'dst'>
export interface FloorGeometryInput {
  systems: GeometrySystem[]; files: GeometryFile[]; infraNodes: GeometryInfra[]; notes?: GeometryFile[]
  dependencies: GeometryDependency[]; layouts: FloorLayout[]; placements: Map<string, GeneratedPlacement>
  incomingParents?: Map<string, string>
  /** On a sheet: where the Floor has each top-level item. With any, the sheet arranges what is not in `sheetPlaced`. */
  sheetHomes?: Map<string, SheetHome>
  /** What a person or an agent placed on the sheet, or the sheet shows just as the Floor does. */
  sheetPlaced?: Set<string>
  /** The Floor: no two things in one frame may overlap, saved or not. */
  separateOverlaps?: boolean
}
export function numericGeometryInput(...args: Parameters<typeof numericGeometryInputSteps>): FloorGeometryInput {
  const steps = numericGeometryInputSteps(...args)
  for (;;) { const result = steps.next(); if (result.done) return result.value }
}
export function* numericGeometryInputSteps(systems: DbSystem[], files: DbFile[], infraNodes: DbInfraNode[], dependencies: DbDependency[], layouts: FloorLayout[], placements: Map<string, GeneratedPlacement>, notes: GeometryFile[] = [], separateOverlaps = false, sizeUnplacedSystems = false): Generator<void, FloorGeometryInput> {
  const authored = new Set<string>()
  let work = 0
  for (const row of layouts) {
    if (Number.isFinite(row.width) && row.width > 0 && Number.isFinite(row.height) && row.height > 0) authored.add(row.nodeId)
    if ((++work & 255) === 0) yield
  }
  const input: FloorGeometryInput = { systems: [], files: [], infraNodes: [], dependencies: [], layouts, placements: new Map(), separateOverlaps }
  for (const { id, parentId, positionX, positionY, width, height, kind, source } of systems) {
    input.systems.push({
      id, parentId, positionX: authored.has(id) ? 0 : positionX, positionY: authored.has(id) ? 0 : positionY,
      width: authored.has(id) ? null : width, height: authored.has(id) ? null : height,
      inferredRepository: kind === 'repository' && source === 'repository',
      autoSize: sizeUnplacedSystems && !authored.has(id) && width == null && height == null,
    })
    if ((++work & 255) === 0) yield
  }
  for (const { id, systemId, positionX, positionY, width, height } of files) {
    input.files.push({ id, systemId, positionX: authored.has(id) ? 0 : positionX, positionY: authored.has(id) ? 0 : positionY, width: authored.has(id) ? null : width, height: authored.has(id) ? null : height })
    if ((++work & 255) === 0) yield
  }
  for (const { id, category, positionX, positionY } of infraNodes) {
    input.infraNodes.push({ id, category, positionX, positionY })
    if ((++work & 255) === 0) yield
  }
  if (!layouts.length) for (const { src, dst } of dependencies) {
    input.dependencies.push({ src, dst })
    if ((++work & 255) === 0) yield
  }
  for (const [id, placement] of placements) {
    input.placements.set(id, placement)
    if ((++work & 255) === 0) yield
  }
  input.notes = notes.map(note => ({ ...note }))
  return input
}

/**
 * Placements this session has already decided for nodes that have no persisted
 * row, keyed by node id.
 *
 * Without it the projection is NOT a pure function of persisted state: a
 * priority-2 node's position comes from `placeIncoming`, scored against the
 * live bounds and centroid of everything already registered in its frame. So
 * changing ONE node's geometry - any drop writes a row - shifts that centroid
 * and re-places every unpersisted sibling, which then shifts it again for the
 * next one. Dragging a single node made unrelated nodes scatter.
 *
 * Root-level unclassified files never persist at all (deliberately: pinning
 * them would block live classification from moving them into their system), so
 * for those the churn was permanent rather than transient.
 *
 * A remembered placement is dropped as soon as the node gains a persisted row
 * or moves to a different parent, so this only ever supplies the FIRST answer.
 */
export interface GeneratedPlacement { parentId: string | null; x: number; y: number; /** A host frame's settled or hand-placed position, which a repack keeps. */ arranged?: boolean }
export interface PreparedFloorGeometry {
  descriptors: FloorSceneDescriptor[]
  siblingsByParent: Map<string | null, string[]>
  geometryById: Map<string, FrameGeometry>
  worldScaleById: Map<string, number>
  contentScaleById: Map<string, number>
  generatedLayoutNodeIds: Set<string>
  /** Frames whose saved geometry this pass changed: containers fitted to their children, and children moved by a compression. */
  resizedContainerIds: Set<string>
  generatedPlacements: Map<string, GeneratedPlacement>
}
export const BASE_FILE_W = 220   // cell width inside a depth-0 system
export const BASE_FILE_H = 110   // cell height inside a depth-0 system
const FILE_SCALE  = 2.0   // cell size halves each depth level

/** Cell (file node) size at a given depth. */
function fileNodeSize(depth: number): { w: number; h: number } {
  const s = Math.pow(FILE_SCALE, Math.max(0, depth))
  return {
    w: Math.max(80, Math.round(BASE_FILE_W / s)),
    h: Math.max(44, Math.round(BASE_FILE_H / s)),
  }
}

/** Uniform gap between / around every cell at depth. Also the header height. */
function gridGap(depth: number): number {
  return Math.floor(fileNodeSize(Math.max(0, depth)).h / 2)
}

/** Total container width for n columns at depth: n*cw + (n+1)*gap */
function containerW(n: number, depth: number): number {
  const { w: cw } = fileNodeSize(depth)
  const gap = gridGap(depth)
  return n * cw + (n + 1) * gap
}

/** Total container height for n rows at depth: n*ch + (n+1)*gap */
function containerH(n: number, depth: number): number {
  const { h: ch } = fileNodeSize(depth)
  const gap = gridGap(depth)
  return n * ch + (n + 1) * gap
}

/** X position of column col inside a container at depth. */
function cellX(col: number, depth: number): number {
  const { w: cw } = fileNodeSize(depth)
  const gap = gridGap(depth)
  return (col + 1) * gap + col * cw
}

/** Y position of row inside a container at depth. */
function cellY(row: number, depth: number): number {
  const { h: ch } = fileNodeSize(depth)
  const gap = gridGap(depth)
  return (row + 1) * gap + row * ch
}

/** How many parent cells a child of naturalSize spans. */
function wUnitsFor(naturalW: number, parentDepth: number): number {
  const { w: cw } = fileNodeSize(parentDepth)
  const gap = gridGap(parentDepth)
  return Math.max(1, Math.ceil((naturalW + gap) / (cw + gap)))
}
function hUnitsFor(naturalH: number, parentDepth: number): number {
  const { h: ch } = fileNodeSize(parentDepth)
  const gap = gridGap(parentDepth)
  return Math.max(1, Math.ceil((naturalH + gap) / (ch + gap)))
}

function snappedW(wUnits: number, parentDepth: number): number {
  const { w: cw } = fileNodeSize(parentDepth)
  const gap = gridGap(parentDepth)
  return wUnits * (cw + gap) - gap
}
function snappedH(hUnits: number, parentDepth: number): number {
  const { h: ch } = fileNodeSize(parentDepth)
  const gap = gridGap(parentDepth)
  return hUnits * (ch + gap) - gap
}

// ─── Alternate Axis Layout Algorithm ──────────────────────────────────────────

interface LayoutNodeResult {
  x: number
  y: number
  w: number
  h: number
}

export function completeGeometry<T>(steps: Generator<void, T, void>): T {
  for (;;) { const next = steps.next(); if (next.done) return next.value }
}

export function* runAlternateAxisLayoutSteps(
  systems: GeometrySystem[],
  files: GeometryFile[],
  infraNodes: GeometryInfra[],
  dependencies: GeometryDependency[],
  existingMap: Map<string, any>,
  // Where each node sits once hosting is applied, and the packed size of the
  // frames that hold others. With it the top level is what the canvas will
  // show at the top: a host stands for the systems it runs, at its real size.
  nesting?: { parentOf: ReadonlyMap<string, string | null>; frameSize: (id: string) => { width: number; height: number } | undefined },
): Generator<void, Map<string, LayoutNodeResult>, void> {
  let work = 0
  const systemsById = new Map(systems.map(s => [s.id, s]))
  const filesById = new Map(files.map(f => [f.id, f]))
  const infraById = new Map(infraNodes.map(i => [i.id, i]))
  const rootParentOf = new Map<string, string>()

  // Fill for systems
  for (const s of systems) {
    if ((++work & 255) === 0) yield
    let cur = s
    const visited = new Set<string>([cur.id])
    while (cur.parentId) {
      if ((++work & 255) === 0) yield
      const p = systemsById.get(cur.parentId)
      if (!p || visited.has(p.id)) break
      visited.add(p.id)
      cur = p
    }
    rootParentOf.set(s.id, cur.id)
  }

  // Fill for files
  for (const f of files) {
    if ((++work & 255) === 0) yield
    if (f.systemId) {
      const rootSysId = rootParentOf.get(f.systemId)
      if (rootSysId) {
        rootParentOf.set(f.id, rootSysId)
      }
    }
  }

  // Infra nodes map to themselves
  for (const inf of infraNodes) {
    if ((++work & 255) === 0) yield
    rootParentOf.set(inf.id, inf.id)
  }
  const atTop = (id: string) => !nesting || !nesting.parentOf.get(id)
  if (nesting) {
    // A hosted system, and everything in it, counts toward its outermost host.
    for (const [id, top] of rootParentOf) {
      if ((++work & 255) === 0) yield
      const seen = new Set([top])
      let outer = top
      for (let parent = nesting.parentOf.get(outer); parent && !seen.has(parent); parent = nesting.parentOf.get(outer)) {
        seen.add(parent)
        outer = parent
      }
      if (outer !== top) rootParentOf.set(id, outer)
    }
  }
  const parentMap = new Map<string, string>()
  for (const f of files) {
    if ((++work & 255) === 0) yield
    if (f.systemId) parentMap.set(f.id, f.systemId)
  }
  for (const s of systems) {
    if ((++work & 255) === 0) yield
    if (s.parentId) parentMap.set(s.id, s.parentId)
  }

  const childrenOf = new Map<string | null, GeometrySystem[]>()
  for (const sys of systems) {
    if ((++work & 255) === 0) yield
    const key = sys.parentId ?? null
    if (!childrenOf.has(key)) childrenOf.set(key, [])
    childrenOf.get(key)!.push(sys)
  }

  const filesOf = new Map<string | null, GeometryFile[]>()
  for (const f of files) {
    if ((++work & 255) === 0) yield
    const key = f.systemId ?? null
    if (!filesOf.has(key)) filesOf.set(key, [])
    filesOf.get(key)!.push(f)
  }

  const computedPositions = new Map<string, LayoutNodeResult>()
  const computedSizes = new Map<string, { w: number; h: number }>()
  // An explicit seed map means positions are authoritative. Inferring this
  // from system-node metadata was brittle (sheet seeds and file-only sheets
  // legitimately have no typed system entry) and caused every composition to
  // rerun the root force layout.
  const isTidy = existingMap.size === 0

  const getSortKey = (id: string) => {
    const ext = existingMap.get(id)
    let x = 0, y = 0
    if (ext?.position?.x !== undefined && ext?.position?.y !== undefined) {
      x = ext.position.x
      y = ext.position.y
    } else {
      const sys = systemsById.get(id)
      if (sys?.positionX !== undefined && sys?.positionY !== undefined) {
        x = sys.positionX
        y = sys.positionY
      } else {
        const f = filesById.get(id)
        if (f?.positionX !== undefined && f?.positionY !== undefined) {
          x = f.positionX
          y = f.positionY
        } else {
          const inf = infraById.get(id)
          if (inf?.positionX !== undefined && inf?.positionY !== undefined) {
            x = inf.positionX
            y = inf.positionY
          }
        }
      }
    }
    return y * 10000 + x
  }

  function* layoutNode(systemId: string | null, depth: number): Generator<void, void, void> {
    let work = 0
    const childSystems = (childrenOf.get(systemId) ?? []).filter(system => systemId !== null || atTop(system.id))
    const childFiles   = (filesOf.get(systemId) ?? []).filter(file => systemId !== null || atTop(file.id))
    const childInfra   = systemId === null ? infraNodes.filter(infra => atTop(infra.id)) : []

    // Bottom-up: layout children before the parent
    for (const cs of childSystems) yield* layoutNode(cs.id, depth + 1)

    // Empty system - minimum single-cell placeholder
    if (childSystems.length === 0 && childFiles.length === 0 && childInfra.length === 0) {
      if (systemId !== null) {
        const d = Math.max(0, depth)
        computedSizes.set(systemId, { w: containerW(1, d), h: containerH(1, d) })
      }
      return
    }

    if (systemId === null) {
      for (const infra of childInfra) {
        const size = nesting?.frameSize(infra.id)
        if (size) computedSizes.set(infra.id, { w: size.width, h: size.height })
      }
      // Populate computedSizes for root files
      for (const f of childFiles) {
        if ((++work & 255) === 0) yield
        const fsz = fileNodeSize(0)
        computedSizes.set(f.id, { w: fsz.w, h: fsz.h })
      }

      // Root canvas: check if we should keep user-defined positions
      const rootItems = [
        ...childSystems.map(s => ({ id: s.id })),
        ...childFiles.map(f => ({ id: f.id })),
        ...childInfra.map(i => ({ id: i.id })),
      ]

      if (!isTidy) {
        // Keep existing/db positions
        for (const item of rootItems) {
          if ((++work & 255) === 0) yield
          const ext = existingMap.get(item.id)
          const sz = computedSizes.get(item.id) ?? { w: 400, h: 300 }
          let x = 0, y = 0
          if (ext?.position?.x !== undefined && ext?.position?.y !== undefined) {
            x = ext.position.x
            y = ext.position.y
          } else {
            const sys = systemsById.get(item.id)
            if (sys && (sys.positionX !== 0 || sys.positionY !== 0)) {
              x = sys.positionX
              y = sys.positionY
            } else {
              const file = filesById.get(item.id)
              if (file && (file.positionX !== 0 || file.positionY !== 0)) {
                x = file.positionX
                y = file.positionY
              } else {
                const inf = infraById.get(item.id)
                if (inf && (inf.positionX !== 0 || inf.positionY !== 0)) {
                  x = inf.positionX
                  y = inf.positionY
                }
              }
            }
          }
          computedPositions.set(item.id, { x, y, w: sz.w, h: sz.h })
        }
        return
      }

      // Tidy layout: arrange top-level nodes using force-directed layout + overlap resolution
      // Sort root items deterministically by static UUID to ensure consistent starting states without alphabetical bias
      rootItems.sort((a, b) => a.id.localeCompare(b.id))
      const rootIds = rootItems.map(item => item.id)
      const N = rootIds.length

      if (N === 1) {
        const id = rootIds[0]
        const sz = computedSizes.get(id) ?? { w: 400, h: 300 }
        computedPositions.set(id, { x: 0, y: 0, w: sz.w, h: sz.h })
        return
      }

      if (N > 1) {
        const positions = new Map<string, { x: number; y: number }>()

        // Initialize positions in a circle (always start from the circle for a clean, deterministic tidy)
        const radius = Math.max(400, N * 120)
        rootIds.forEach((id, idx) => {
          const angle = (2 * Math.PI * idx) / N
          const x = radius * Math.cos(angle)
          const y = radius * Math.sin(angle)
          positions.set(id, { x, y })
        })

        // Coupling weight matrix
        const weights = new Map<string, number>()
        const getWeight = (id1: string, id2: string) => {
          const key = id1 < id2 ? `${id1}::${id2}` : `${id2}::${id1}`
          return weights.get(key) ?? 0
        }
        for (const dep of dependencies) {
          if ((++work & 255) === 0) yield
          const rSrc = rootParentOf.get(dep.src)
          const rDst = rootParentOf.get(dep.dst)
          if (rSrc && rDst && rSrc !== rDst && rootIds.includes(rSrc) && rootIds.includes(rDst)) {
            const key = rSrc < rDst ? `${rSrc}::${rDst}` : `${rDst}::${rSrc}`
            weights.set(key, (weights.get(key) ?? 0) + 1)
          }
        }

        // Force simulation parameters
        const ITERATIONS = 200
        const K_REP = 1200000 // Repulsion force constant
        const K_ATT = 0.08    // Attraction spring constant
        const K_GRAV = 0.8 / N + 0.01 // Center gravity force (scales with node count)
        const cooling = 0.98  // Slower cooling rate for stable migration
        let temp = 150.0      // Annealing temperature starting value

        for (let step = 0; step < ITERATIONS; step++) {
          if ((++work & 255) === 0) yield
          const forces = new Map<string, { fx: number; fy: number }>()
          rootIds.forEach(id => forces.set(id, { fx: 0, fy: 0 }))

          // Repulsion
          for (let i = 0; i < N; i++) {
            if ((++work & 255) === 0) yield
            const idA = rootIds[i]
            const posA = positions.get(idA)!
            for (let j = i + 1; j < N; j++) {
              if ((++work & 255) === 0) yield
              const idB = rootIds[j]
              const posB = positions.get(idB)!
              const dx = posB.x - posA.x
              const dy = posB.y - posA.y
              const distSq = dx * dx + dy * dy
              const dist = Math.sqrt(distSq) || 0.1

              const force = K_REP / (distSq + 2000)
              const fx = (dx / dist) * force
              const fy = (dy / dist) * force

              forces.get(idA)!.fx -= fx
              forces.get(idA)!.fy -= fy
              forces.get(idB)!.fx += fx
              forces.get(idB)!.fy += fy
            }
          }

          // Attraction
          for (let i = 0; i < N; i++) {
            if ((++work & 255) === 0) yield
            const idA = rootIds[i]
            const posA = positions.get(idA)!
            for (let j = i + 1; j < N; j++) {
              if ((++work & 255) === 0) yield
              const idB = rootIds[j]
              const posB = positions.get(idB)!
              const w = getWeight(idA, idB)
              if (w > 0) {
                const dx = posB.x - posA.x
                const dy = posB.y - posA.y
                const dist = Math.sqrt(dx * dx + dy * dy) || 0.1

                const wFactor = Math.min(6, w)
                const force = K_ATT * wFactor * dist
                const fx = (dx / dist) * force
                const fy = (dy / dist) * force

                forces.get(idA)!.fx += fx
                forces.get(idA)!.fy += fy
                forces.get(idB)!.fx -= fx
                forces.get(idB)!.fy -= fy
              }
            }
          }

          // Center gravity and move nodes
          rootIds.forEach(id => {
            const pos = positions.get(id)!
            const force = forces.get(id)!

            force.fx -= pos.x * K_GRAV
            force.fy -= pos.y * K_GRAV

            const fDist = Math.hypot(force.fx, force.fy) || 0.1
            const disp = Math.min(temp, fDist)
            pos.x += (force.fx / fDist) * disp
            pos.y += (force.fy / fDist) * disp
          })

          temp *= cooling
        }

        // Compact the settled cloud toward an even spread. Dependency chains
        // elongate the simulation into a strip; squeezing the long axis back
        // to the cloud's geometric-mean spread (never stretching the short
        // one) keeps neighborhoods intact while the overlap resolver below
        // re-spreads nodes isotropically into a boxy cluster.
        if (N > 2) {
          let meanX = 0, meanY = 0
          positions.forEach(pos => { meanX += pos.x; meanY += pos.y })
          meanX /= N
          meanY /= N
          let varX = 0, varY = 0
          positions.forEach(pos => {
            varX += (pos.x - meanX) ** 2
            varY += (pos.y - meanY) ** 2
          })
          const spreadX = Math.sqrt(varX / N)
          const spreadY = Math.sqrt(varY / N)
          if (spreadX > 1 && spreadY > 1) {
            const target = Math.sqrt(spreadX * spreadY)
            const squeezeX = Math.max(0.35, Math.min(1, target / spreadX))
            const squeezeY = Math.max(0.35, Math.min(1, target / spreadY))
            positions.forEach(pos => {
              pos.x = meanX + (pos.x - meanX) * squeezeX
              pos.y = meanY + (pos.y - meanY) * squeezeY
            })
          }
        }

        // Bounding-box overlap resolution
        const overlapPadding = BASE_FILE_W * 0.8
        for (let pass = 0; pass < 50; pass++) {
          if ((++work & 255) === 0) yield
          let resolvedAny = false
          for (let i = 0; i < N; i++) {
            if ((++work & 255) === 0) yield
            const idA = rootIds[i]
            const posA = positions.get(idA)!
            const szA = computedSizes.get(idA) ?? { w: 400, h: 300 }

            const wA = szA.w + overlapPadding
            const hA = szA.h + overlapPadding
            const cxA = posA.x + wA / 2
            const cyA = posA.y + hA / 2

            for (let j = i + 1; j < N; j++) {
              if ((++work & 255) === 0) yield
              const idB = rootIds[j]
              const posB = positions.get(idB)!
              const szB = computedSizes.get(idB) ?? { w: 400, h: 300 }

              const wB = szB.w + overlapPadding
              const hB = szB.h + overlapPadding
              const cxB = posB.x + wB / 2
              const cyB = posB.y + hB / 2

              const minDistanceX = (wA + wB) / 2
              const actualDistanceX = Math.abs(cxB - cxA)
              const overlapX = minDistanceX - actualDistanceX

              const minDistanceY = (hA + hB) / 2
              const actualDistanceY = Math.abs(cyB - cyA)
              const overlapY = minDistanceY - actualDistanceY

              if (overlapX > 0 && overlapY > 0) {
                resolvedAny = true
                if (overlapX < overlapY) {
                  const pushX = overlapX / 2
                  const dirX = cxB > cxA ? 1 : -1
                  posA.x -= pushX * dirX
                  posB.x += pushX * dirX
                } else {
                  const pushY = overlapY / 2
                  const dirY = cyB > cyA ? 1 : -1
                  posA.y -= pushY * dirY
                  posB.y += pushY * dirY
                }
              }
            }
          }
          if (!resolvedAny) break
        }

        // Commit final positions
        rootIds.forEach(id => {
          const pos = positions.get(id)!
          const sz = computedSizes.get(id) ?? { w: 400, h: 300 }
          computedPositions.set(id, { x: pos.x, y: pos.y, w: sz.w, h: sz.h })
        })
      }
      return
    }

    // Non-root: strict grid layout using the uniform-gap formula.
    // Cell size at this depth = fileNodeSize(depth).
    // Container: n*cell + (n+1)*gap in both directions.
    const d   = Math.max(0, depth)
    const fsz = fileNodeSize(d)

    const items = [
      ...childSystems.map(c => ({ id: c.id, type: 'system' as const, w: 0, h: 0, wUnits: 1, hUnits: 1 })),
      ...childFiles.map(f => ({ id: f.id, type: 'file'   as const, w: 0, h: 0, wUnits: 1, hUnits: 1 })),
    ].sort((a, b) => getSortKey(a.id) - getSortKey(b.id))

    for (const item of items) {
      if ((++work & 255) === 0) yield
      if (item.type === 'system') {
        const sz = computedSizes.get(item.id) ?? { w: containerW(1, d + 1), h: containerH(1, d + 1) }
        item.wUnits = wUnitsFor(sz.w, d)
        item.hUnits = hUnitsFor(sz.h, d)
        item.w = sz.w
        item.h = sz.h
      } else {
        item.w = fsz.w
        item.h = fsz.h
        item.wUnits = 1
        item.hUnits = 1
      }
    }

    if (!isTidy) {
      // 1. Snapped grid placement based on existing positions
      let maxColUsed = 1
      let maxRowUsed = 1
      const occupiedCells = new Set<string>()

      for (const item of items) {
        if ((++work & 255) === 0) yield
        let x = 0, y = 0
        const ext = existingMap.get(item.id)
        if (ext?.position?.x !== undefined && ext?.position?.y !== undefined) {
          x = ext.position.x
          y = ext.position.y
        } else {
          if (item.type === 'system') {
            const sys = systemsById.get(item.id)
            x = sys?.positionX ?? 0
            y = sys?.positionY ?? 0
          } else {
            const file = filesById.get(item.id)
            x = file?.positionX ?? 0
            y = file?.positionY ?? 0
          }
        }

        const gap = gridGap(d)
        const cw = fsz.w
        const ch = fsz.h
        const col = Math.max(0, Math.round((x - gap) / (cw + gap)))
        const row = Math.max(0, Math.round((y - gap) / (ch + gap)))

        // Check if this block is free
        let fits = true
        for (let c = col; c < col + item.wUnits; c++) {
          if ((++work & 255) === 0) yield
          for (let r = row; r < row + item.hUnits; r++) {
            if ((++work & 255) === 0) yield
            if (occupiedCells.has(`${c}-${r}`)) {
              fits = false
              break
            }
          }
          if (!fits) break
        }

        let foundCol = col
        let foundRow = row

        if (!fits) {
          let found = false
          // Spiral search up to radius 15
          for (let r_limit = 1; r_limit <= 15; r_limit++) {
            if ((++work & 255) === 0) yield
            for (let dx = -r_limit; dx <= r_limit; dx++) {
              if ((++work & 255) === 0) yield
              for (let dy = -r_limit; dy <= r_limit; dy++) {
                if ((++work & 255) === 0) yield
                if (Math.abs(dx) !== r_limit && Math.abs(dy) !== r_limit) continue
                const c = col + dx
                const r = row + dy
                if (c < 0 || r < 0) continue

                let possible = true
                for (let cc = c; cc < c + item.wUnits; cc++) {
                  if ((++work & 255) === 0) yield
                  for (let rr = r; rr < r + item.hUnits; rr++) {
                    if ((++work & 255) === 0) yield
                    if (occupiedCells.has(`${cc}-${rr}`)) {
                      possible = false
                      break
                    }
                  }
                  if (!possible) break
                }
                if (possible) {
                  foundCol = c
                  foundRow = r
                  found = true
                  break
                }
              }
              if (found) break
            }
            if (found) break
          }
        }

        const snapX = cellX(foundCol, d)
        const snapY = cellY(foundRow, d)

        computedPositions.set(item.id, { x: snapX, y: snapY, w: item.w, h: item.h })
        if (item.type === 'system') {
          computedSizes.set(item.id, { w: item.w, h: item.h })
        }

        // Mark cells as occupied
        for (let c = foundCol; c < foundCol + item.wUnits; c++) {
          if ((++work & 255) === 0) yield
          for (let r = foundRow; r < foundRow + item.hUnits; r++) {
            if ((++work & 255) === 0) yield
            occupiedCells.add(`${c}-${r}`)
          }
        }

        maxColUsed = Math.max(maxColUsed, foundCol + item.wUnits)
        maxRowUsed = Math.max(maxRowUsed, foundRow + item.hUnits)
      }

      const totalW = containerW(maxColUsed, d)
      const totalH = containerH(maxRowUsed, d)
      computedSizes.set(systemId, { w: totalW, h: totalH })
    } else {
      // 2. Auto packing: organic cluster with per-item breathing room.
      const packed = packFrame(
        items.map(item => ({ id: item.id, width: item.w, height: item.h })),
        { baseGap: FRAME_ITEM_GAP },
      )
      // The top inset is the tab band, not the plain gap. This used to place
      // the first row at `gap` from the frame's top border on every side
      // equally, which only cleared the tab because the old gap happened to be
      // about as tall as it; at depth it did not.
      let insets = frameContentInsets(420, Math.max(0, d))
      for (let round = 0; round < 4; round++) {
        if ((++work & 255) === 0) yield
        insets = frameContentInsets(packed.height + insets.top + insets.bottom, Math.max(0, d))
      }
      for (const item of items) {
        if ((++work & 255) === 0) yield
        const position = packed.positions.get(item.id)!
        computedPositions.set(item.id, { x: insets.left + position.x, y: insets.top + position.y, w: item.w, h: item.h })
        if (item.type === 'system') computedSizes.set(item.id, { w: item.w, h: item.h })
      }
      computedSizes.set(systemId, {
        w: packed.width + insets.left + insets.right,
        h: packed.height + insets.top + insets.bottom,
      })
    }
  }

  yield* layoutNode(null, -1)
  return computedPositions
}


export function* prepareFloorGeometrySteps(
  systems: GeometrySystem[],
  files: GeometryFile[],
  infraNodes: GeometryInfra[],
  dependencies: GeometryDependency[],
  floorLayouts: FloorLayout[],
  generatedPlacements: Map<string, GeneratedPlacement> = new Map(),
  notes: GeometryFile[] = [],
  incomingParents: ReadonlyMap<string, string> = new Map(),
  sheetHomes: ReadonlyMap<string, SheetHome> = new Map(),
  sheetPlaced: ReadonlySet<string> = new Set(),
  separateOverlaps = false,
): Generator<void, PreparedFloorGeometry, void> {
  let work = 0
  files = [...files, ...notes]
  const systemsById = new Map(systems.map(system => [system.id, system]))
  const filesById = new Map(files.map(file => [file.id, file]))
  const infraById = new Map(infraNodes.map(infra => [infra.id, infra]))
  const layoutsById = new Map(floorLayouts.map(layout => [layout.nodeId, layout]))
  // A Floor with nothing saved gets one relationship-aware arrangement of its
  // top level. It runs below, once hosting has said what the top level is.
  const fresh = floorLayouts.length === 0
  const nodeTypes = new Map<string, FloorNodeType>([
    ...systems.map(system => [system.id, 'system'] as const),
    ...files.map(file => [file.id, file.id.startsWith('note:') ? 'note' : 'file'] as const),
    ...infraNodes.map(infra => [infra.id, 'infra'] as const),
  ])

  for (const id of generatedPlacements.keys()) if (!nodeTypes.has(id)) generatedPlacements.delete(id)

  const parentById = new Map<string, string | null>()
  for (const system of systems) parentById.set(system.id, layoutsById.has(system.id) ? layoutsById.get(system.id)!.parentNodeId : system.parentId)
  for (const file of files) parentById.set(file.id, layoutsById.has(file.id) ? layoutsById.get(file.id)!.parentNodeId : file.systemId)
  for (const infra of infraNodes) parentById.set(infra.id, layoutsById.get(infra.id)?.parentNodeId ?? null)
  const reparented = new Set<string>()
  for (const [child, parent] of incomingParents) {
    if (!nodeTypes.has(child) || !nodeTypes.has(parent) || parentById.get(child) === parent) continue
    parentById.set(child, parent)
    reparented.add(child)
  }

  // Invalid/missing parents and cycles degrade to root instead of making the
  // graph disappear. The API rejects new invalid writes; this protects legacy DBs.
  for (const [id, parentId] of parentById) {
    if ((++work & 255) === 0) yield
    if (parentId && (!nodeTypes.has(parentId) || (nodeTypes.get(parentId) === 'file' || nodeTypes.get(parentId) === 'note'))) parentById.set(id, null)
    const visited = new Set<string>([id])
    let current = parentById.get(id) ?? null
    while (current) {
      if ((++work & 255) === 0) yield
      if (visited.has(current)) { parentById.set(id, null); break }
      visited.add(current)
      current = parentById.get(current) ?? null
    }
  }

  const siblingsByParent = new Map<string | null, string[]>()
  for (const [id, parentId] of parentById) {
    if ((++work & 255) === 0) yield
    const siblings = siblingsByParent.get(parentId) ?? []
    siblings.push(id)
    siblingsByParent.set(parentId, siblings)
  }
  for (const siblings of siblingsByParent.values()) siblings.sort()

  const geometryById = new Map<string, ReturnType<typeof normalizeGeometry>>()
  const occupiedByParent = new Map<string | null, Array<{ x: number; y: number; width: number; height: number }>>()
  const minimumSystemSize = { width: 320, height: 220 }
  const autoSize = (id: string) => systemsById.get(id)?.autoSize && !layoutsById.has(id)
  const defaultSize = (id: string) => {
    const system = systemsById.get(id)
    if (system) return autoSize(id) ? minimumSystemSize : { width: system.width ?? 620, height: system.height ?? 420 }
    const file = filesById.get(id)
    if (file) return { width: file.width ?? BASE_FILE_W, height: file.height ?? BASE_FILE_H }
    const infra = infraById.get(id)
    return infra?.category === 'platform' ? PLATFORM_FRAME_SIZE : INFRA_CARD_SIZE
  }

  const depthCache = new Map<string, number>()
  const depthOf = (id: string): number => {
    const cached = depthCache.get(id)
    if (cached !== undefined) return cached
    const parentId = parentById.get(id) ?? null
    const value = parentId ? depthOf(parentId) + 1 : 0
    depthCache.set(id, value)
    return value
  }

  /**
   * Where a child may sit inside a frame. One helper so incremental placement,
   * fresh packing and drop placement cannot drift apart on the tab allowance.
   */
  const insetsOf = (containerId: string) => {
    const container = geometryById.get(containerId)
    const base = defaultSize(containerId)
    return frameContentInsets(container?.height ?? base.height, depthOf(containerId))
  }
  /** Where a frame's members may start, in the units their positions are in: a compressed interior shows them smaller. */
  const contentStart = (containerId: string) => {
    const { left, top } = insetsOf(containerId)
    const interior = geometryById.get(containerId)?.interiorScale || 1
    return { left: left / interior, top: top / interior }
  }

  // A genuinely fresh Floor is packed bottom-up: deepest frames first, each
  // frame sized from its packed contents, so a parent can never be smaller
  // than what it holds and post-hoc growth never creates sibling overlap.
  const freshPackPositions = new Map<string, { x: number; y: number }>()
  const freshPackSizes = new Map<string, { width: number; height: number }>()
  const automaticPositions = new Map<string, { x: number; y: number }>()
  const incomingFrames = new Set([...reparented].map(id => parentById.get(id)).filter((id): id is string => !!id))
  const framesToPack = new Set(incomingFrames)
  if (!fresh) {
    for (const system of systems) {
      if ((++work & 255) === 0) yield
      if (autoSize(system.id) && siblingsByParent.has(system.id)) framesToPack.add(system.id)
    }
  }
  if (fresh || framesToPack.size) {
    const sizeOf = (id: string) => {
      const size = freshPackSizes.get(id) ?? layoutsById.get(id) ?? defaultSize(id)
      const scale = layoutsById.get(id)?.scale ?? 1
      return { width: size.width * scale, height: size.height * scale }
    }
    const packedFrames = new Set<string>()
    function* packContainer(containerId: string): Generator<void> {
      if (packedFrames.has(containerId)) return
      packedFrames.add(containerId)
      const children = siblingsByParent.get(containerId) ?? []
      for (const childId of children) {
        if ((++work & 255) === 0) yield
        if (fresh || framesToPack.has(childId)) yield* packContainer(childId)
      }
      if (children.length === 0) return
      if (!fresh && autoSize(containerId)) {
        // Size the frame before it competes for space in its parent's layout.
        // Keep existing child coordinates and give new children the normal gap.
        const occupied: Array<{ x: number; y: number; width: number; height: number }> = []
        const unplaced: Array<{ id: string; width: number; height: number }> = []
        for (const id of children) {
          if ((++work & 255) === 0) yield
          const size = sizeOf(id)
          const repacked = incomingFrames.has(id) && freshPackSizes.has(id)
          const saved = reparented.has(id) || repacked ? undefined : layoutsById.get(id)
          const node = systemsById.get(id) ?? filesById.get(id) ?? infraById.get(id)
          const remembered = generatedPlacements.get(id)
          if (saved) {
            occupied.push({ x: saved.positionX, y: saved.positionY, ...size })
          } else if (!reparented.has(id) && !repacked && (node?.positionX || node?.positionY)) {
            occupied.push({ x: node.positionX ?? 0, y: node.positionY ?? 0, ...size })
          } else if (remembered?.parentId === containerId && (!repacked || remembered.arranged)) {
            occupied.push({ x: remembered.x, y: remembered.y, ...size })
          } else {
            unplaced.push({ id, ...size })
          }
        }
        let worldScale = 1
        for (let parent = parentById.get(containerId); parent; parent = parentById.get(parent)) {
          if ((++work & 255) === 0) yield
          const row = layoutsById.get(parent)
          worldScale *= (row?.scale ?? 1) * (row?.interiorScale ?? 1)
        }
        // Reserve the full tab even when the final height is still unknown.
        const insets = frameContentInsets(Infinity, depthOf(containerId), worldScale)
        for (const item of unplaced) {
          if ((++work & 255) === 0) yield
          const position = placeIncoming(item, occupied, {
            baseGap: FRAME_ITEM_GAP, origin: { x: insets.left, y: insets.top },
          })
          automaticPositions.set(item.id, position)
          occupied.push({ ...position, width: item.width, height: item.height })
        }
        const size = { ...minimumSystemSize }
        for (const child of occupied) {
          if ((++work & 255) === 0) yield
          size.width = Math.max(size.width, child.x + child.width + insets.right)
          size.height = Math.max(size.height, child.y + child.height + insets.bottom)
        }
        freshPackSizes.set(containerId, size)
        return
      }
      // An occupied frame keeps its authored children. Incoming nodes find
      // space in the existing frame through the normal incremental path.
      if (children.some(child => layoutsById.has(child) && !reparented.has(child))) return
      const packed = packFrame(
        children.map(childId => ({ id: childId, ...sizeOf(childId) })),
        { baseGap: FRAME_ITEM_GAP },
      )
      // The title chrome scales with the frame's presentation scale, and the
      // frame's size depends on the header in turn - iterate to the fixed
      // point so children never start under the rendered title band.
      const depth = depthOf(containerId)
      let insets = frameContentInsets(420, depth)
      for (let round = 0; round < 4; round++) {
        insets = frameContentInsets(Math.max(minimumSystemSize.height, packed.height + insets.top + insets.bottom), depth)
      }
      for (const childId of children) {
        const position = packed.positions.get(childId)!
        freshPackPositions.set(childId, {
          x: insets.left + position.x,
          y: insets.top + position.y,
        })
      }
      freshPackSizes.set(containerId, {
        width: Math.max(minimumSystemSize.width, packed.width + insets.left + insets.right),
        height: Math.max(minimumSystemSize.height, packed.height + insets.top + insets.bottom),
      })
    }
    for (const parentKey of fresh ? siblingsByParent.keys() : framesToPack) {
      if ((++work & 255) === 0) yield
      if (parentKey) yield* packContainer(parentKey)
    }
  }
  const initialGraphLayout = fresh
    ? yield* runAlternateAxisLayoutSteps(systems, files, infraNodes, dependencies, new Map(), {
        parentOf: parentById,
        frameSize: id => infraById.has(id) ? freshPackSizes.get(id) : undefined,
      })
    : null

  const generatedLayoutNodeIds = new Set<string>()
  const repacked = new Set([...freshPackSizes.keys()].filter(id => incomingFrames.has(id)))
  // Decide this ONCE. Re-deriving it on every projection made a node's
  // position depend on the current geometry of everything around it, so a
  // single drop scattered every unpersisted node in the frame.
  const rememberedSpot = (id: string, parentId: string | null) => {
    const remembered = generatedPlacements.get(id)
    return remembered && remembered.parentId === parentId && (!repacked.has(id) || remembered.arranged) ? remembered : undefined
  }
  const placementCandidates = [...parentById].map(([id, parentId]) => {
    const saved = layoutsById.get(id)
    const layout = reparented.has(id) || repacked.has(id) ? undefined : saved
    const fallback = defaultSize(id)
    const size = layout ?? freshPackSizes.get(id) ?? saved ?? fallback
    const semantic = systemsById.get(id) ?? filesById.get(id) ?? infraById.get(id)
    const initialPosition = parentId === null ? initialGraphLayout?.get(id) : undefined
    // A host that has just collected its systems keeps the place the
    // arrangement gave it; only without one does it look for free space.
    const freshPlacement = reparented.has(id) || (repacked.has(id) && !initialPosition)
    let x = layout?.positionX ?? (freshPlacement ? 0 : initialPosition?.x ?? semantic?.positionX ?? 0)
    let y = layout?.positionY ?? (freshPlacement ? 0 : initialPosition?.y ?? semantic?.positionY ?? 0)
    const fresh = freshPackPositions.get(id)
    if (!layout && x === 0 && y === 0 && fresh) {
      x = fresh.x
      y = fresh.y
    }
    if (!layout) generatedLayoutNodeIds.add(id)
    return {
      id,
      parentId,
      layout,
      saved,
      fallback,
      size,
      x,
      y,
      placementPriority: layout ? 0 as const : (fresh || x !== 0 || y !== 0) ? 1 as const : rememberedSpot(id, parentId) ? 2 as const : 3 as const,
      arranged: !layout && !!initialPosition && !freshPlacement,
    }
  })

  // Database/API order is not spatial order. Register every persisted sibling
  // first so an incoming system/file cannot be placed underneath a persisted
  // node that happens to appear later in the snapshot.
  // Non-hosting infrastructure on sheets uses the infrastructure band.
  // Hosting frames enter the same sibling layout as systems.
  const bandedInfra: typeof placementCandidates = []
  const arrangedHosts: string[] = []
  for (const candidate of orderFramePlacementCandidates(placementCandidates)) {
    if ((++work & 255) === 0) yield
    const { id, parentId, layout, saved, fallback, size } = candidate
    if (!layout && parentId === null && infraById.has(id) && infraById.get(id)?.category !== 'platform') {
      const remembered = generatedPlacements.get(id)
      if (!remembered || remembered.parentId !== null) {
        bandedInfra.push(candidate)
        continue
      }
    }
    let { x, y } = candidate
    const occupied = occupiedByParent.get(parentId) ?? []
    if (candidate.placementPriority >= 2) {
      const remembered = rememberedSpot(id, parentId)
      if (remembered) {
        x = remembered.x
        y = remembered.y
        // It grew since: what an agent put in it no longer fits that spot.
        const grown = { id, x, y, width: size.width * (saved?.scale ?? 1), height: size.height * (saved?.scale ?? 1) }
        if (!remembered.arranged && occupied.some(other => overlaps(grown, other))) {
          const spot = placeNearest(grown, occupied, {
            baseGap: parentId ? FRAME_ITEM_GAP : FRAME_ROOT_GAP, preferred: { x, y },
            bounds: parentId ? { x: contentStart(parentId).left, y: contentStart(parentId).top, width: Infinity, height: Infinity } : null,
          })
          if (spot) {
            x = spot.x
            y = spot.y
            generatedPlacements.set(id, { parentId, x, y })
          }
        }
      } else {
        // A node indexed after the initial layout was persisted clusters in
        // beside its siblings instead of landing on a blind grid.
        const spot = automaticPositions.get(id) ?? placeIncoming(
          { id, width: size.width * (saved?.scale ?? 1), height: size.height * (saved?.scale ?? 1) },
          occupied,
          {
            // Same clearance a drop or a repack would use, so a node that
            // arrives by indexing sits exactly as tightly as one placed by hand.
            baseGap: parentId ? FRAME_ITEM_GAP : FRAME_ROOT_GAP,
            origin: parentId
              ? { x: insetsOf(parentId).left, y: insetsOf(parentId).top }
              : { x: 80, y: 80 },
          },
        )
        x = spot.x
        y = spot.y
        // A host that finds its place at its packed size keeps it: in review
        // it is repacked on every pass and must not move when a neighbour does.
        generatedPlacements.set(id, repacked.has(id) && infraById.has(id) ? { parentId, x, y, arranged: true } : { parentId, x, y })
      }
    } else if (candidate.arranged && infraById.has(id)) {
      arrangedHosts.push(id)
    } else if (generatedPlacements.has(id)) {
      // It has real geometry now - persisted, semantic, or freshly packed - so
      // the remembered guess must not outlive it.
      generatedPlacements.delete(id)
    }
    const geometry = normalizeGeometry({
      x, y,
      width: size.width,
      height: size.height,
      scale: saved?.scale ?? 1,
      interiorScale: repacked.has(id) ? 1 : saved?.interiorScale ?? 1,
    }, fallback)
    geometryById.set(id, geometry)
    occupied.push({ x: geometry.x, y: geometry.y, width: geometry.width * geometry.scale, height: geometry.height * geometry.scale })
    occupiedByParent.set(parentId, occupied)
  }

  if (bandedInfra.length > 0) {
    const roots = occupiedByParent.get(null) ?? []
    const band = placeInfraBand(
      bandedInfra.map(candidate => ({
        id: candidate.id,
        category: infraById.get(candidate.id)?.category ?? 'api',
        ...candidate.fallback,
      })),
      roots,
      FRAME_ROOT_GAP,
    )
    for (const candidate of bandedInfra) {
      if ((++work & 255) === 0) yield
      const spot = band.get(candidate.id)!
      generatedPlacements.set(candidate.id, { parentId: null, x: spot.x, y: spot.y })
      const geometry = normalizeGeometry({
        x: spot.x, y: spot.y,
        width: candidate.fallback.width, height: candidate.fallback.height,
        scale: 1, interiorScale: 1,
      }, candidate.fallback)
      geometryById.set(candidate.id, geometry)
      roots.push({ x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height })
    }
    occupiedByParent.set(null, roots)
  }

  const resizedContainerIds = new Set<string>()
  // Initial-index/legacy containers auto-fit their direct children. A
  // persisted container that receives a new child may grow to take it (or
  // compress, hemmed in by neighbours). A persisted container whose existing
  // children no longer fit - one of them grew - never grows: it keeps its size
  // and shrinks its interior, so nothing outside it moves (Max, 2026-11-11).
  // Innermost containers go first, so a child's growth is known before its
  // parent is fitted.
  const nesting = (id: string) => {
    let depth = 0
    for (let parent = parentById.get(id) ?? null; parent && depth < 64; parent = parentById.get(parent) ?? null) depth++
    return depth
  }
  const containers = [...siblingsByParent.keys()]
    .filter((id): id is string => !!id)
    .map(id => ({ id, depth: nesting(id) }))
    .sort((a, b) => b.depth - a.depth || a.id.localeCompare(b.id))
  const siblingRectsOf = (id: string) => (siblingsByParent.get(parentById.get(id) ?? null) ?? []).flatMap(siblingId => {
    const sibling = siblingId === id ? undefined : geometryById.get(siblingId)
    return sibling ? [{ x: sibling.x, y: sibling.y, width: sibling.width * sibling.scale, height: sibling.height * sibling.scale }] : []
  })
  // No two members of a frame overlap (Max, 2026-12-27), however they came to:
  // a saved map in that state is put right when it is drawn, and saved. It runs
  // innermost first, before a frame is fitted, so each frame is measured around
  // where its members ended up.
  const rankOf = (id: string, bounds?: { left: number; top: number }) => {
    if (systemsById.get(id)?.inferredRepository) return 3
    const { x, y } = geometryById.get(id)!
    // One drawn under its frame's title is not where anyone meant to put it.
    const outside = bounds && (x < bounds.left - 0.5 || y < bounds.top - 0.5)
    return outside ? 2 : layoutsById.get(id)?.placedBy === 'hand' ? 0 : 1
  }
  function* separateMembers(parentId: string | null) {
    if (!separateOverlaps) return
    const bounds = parentId ? contentStart(parentId) : undefined
    const members = (siblingsByParent.get(parentId) ?? []).flatMap(id => {
      const geometry = geometryById.get(id)
      // A note may lie on what it is about.
      if (!geometry || nodeTypes.get(id) === 'note') return []
      const width = geometry.width * geometry.scale, height = geometry.height * geometry.scale
      const rank = rankOf(id, bounds)
      // Between two you placed, what you did last stays. Otherwise the larger
      // stays, which disturbs the map least.
      return [{ id, x: geometry.x, y: geometry.y, width, height, rank, weight: rank === 0 ? layoutsById.get(id)?.updatedAt ?? 0 : width * height }]
    })
    const moved = yield* separateOverlappingSteps(members, parentId ? FRAME_ITEM_GAP : FRAME_ROOT_GAP, bounds)
    for (const [id, spot] of moved) {
      geometryById.set(id, { ...geometryById.get(id)!, ...spot })
      const remembered = generatedPlacements.get(id)
      if (remembered) generatedPlacements.set(id, { ...remembered, ...spot })
      resizedContainerIds.add(id)
    }
  }
  for (const { id: containerId } of containers) {
    yield* separateMembers(containerId)
    const children = siblingsByParent.get(containerId) ?? []
    if ((++work & 255) === 0) yield
    const isContainer = systemsById.has(containerId) || infraById.get(containerId)?.category === 'platform'
    if (!isContainer || children.length === 0) continue
    const hasIncomingChild = children.some(childId => generatedLayoutNodeIds.has(childId))
    const container = geometryById.get(containerId)
    if (!container) continue
    const childFrames = children.flatMap(childId => {
      const child = geometryById.get(childId)
      return child ? [child] : []
    })
    // Children shown under the frame's title (a compression that scaled them
    // toward its corner) move clear of it first, together.
    const placedChildren = children.filter(childId => geometryById.has(childId))
    // The title band is drawn larger when the frame is shown small (so it
    // stays readable): measure it at the frame's scale on screen now.
    let shownScale = container.scale ?? 1
    for (let ancestor = parentById.get(containerId) ?? null, hops = 0; ancestor && hops < 64; ancestor = parentById.get(ancestor) ?? null, hops++) {
      const above = geometryById.get(ancestor)
      shownScale *= (above?.scale ?? 1) * (above?.interiorScale ?? 1)
    }
    const cleared = clearFrameChrome(container, placedChildren.map(childId => geometryById.get(childId)!),
      frameContentInsets(container.height, depthOf(containerId), shownScale))
    if (cleared) {
      placedChildren.forEach((childId, index) => {
        geometryById.set(childId, cleared[index])
        resizedContainerIds.add(childId)
      })
      childFrames.splice(0, childFrames.length, ...cleared)
    }
    // On a sheet nothing outside a frame is settled, so a frame that takes
    // something in shows its contents at full size and grows, then moves clear
    // of its neighbours. The frame around it grows in turn.
    if (sheetHomes.size > 0 && !sheetPlaced.has(containerId)) {
      const parentId = parentById.get(containerId) ?? null
      const grown = growFrameToContainChildren({ ...container, interiorScale: hasIncomingChild ? Math.max(1, container.interiorScale) : container.interiorScale }, childFrames, insetsOf(containerId).right)
      // Top-level frames are arranged together below, once every size is known.
      const settled = parentId ? moveFrameClear(grown, siblingRectsOf(containerId), FRAME_ITEM_GAP, contentStart(parentId)) : grown
      geometryById.set(containerId, settled)
      if (settled.x !== container.x || settled.y !== container.y || settled.width !== container.width || settled.height !== container.height || settled.interiorScale !== container.interiorScale) resizedContainerIds.add(containerId)
      continue
    }
    if (layoutsById.has(containerId) && !repacked.has(containerId) && !hasIncomingChild) {
      const placed = placedChildren
      const contained = compressFrameToContainChildren(container, placed.map(childId => geometryById.get(childId)!), insetsOf(containerId).right)
      if (contained) {
        geometryById.set(containerId, contained.frame)
        resizedContainerIds.add(containerId)
        // The children's positions move toward their first one; they are
        // saved with the frame (the set names every frame this pass changed).
        placed.forEach((childId, index) => {
          geometryById.set(childId, contained.children[index])
          resizedContainerIds.add(childId)
        })
      }
      continue
    }
    // A persisted frame hemmed in by neighbours compresses its interior
    // rather than growing over them - an agent assigning a batch of files to
    // a system used to push that system on top of the next one.
    const containerParent = parentById.get(containerId) ?? null
    const siblingRects = siblingRectsOf(containerId)
    let fitted = fitFrameAmongSiblings(
      container, childFrames, insetsOf(containerId).right, siblingRects,
      containerParent ? FRAME_ITEM_GAP : FRAME_ROOT_GAP,
      containerParent ? contentStart(containerParent) : undefined,
    )
    // Hemmed in, it compresses its interior: anchored at where its children
    // start, so the first stays clear of the title (the contract's rule).
    if (fitted.interiorScale !== container.interiorScale && fitted.width === container.width && fitted.height === container.height) {
      const anchored = compressFrameToContainChildren(container, childFrames, insetsOf(containerId).right)
      if (anchored) {
        fitted = anchored.frame
        placedChildren.forEach((childId, index) => {
          geometryById.set(childId, anchored.children[index])
          resizedContainerIds.add(childId)
        })
      }
    }
    geometryById.set(containerId, fitted)
    if (fitted.width !== container.width || fitted.height !== container.height ||
        fitted.interiorScale !== container.interiorScale) {
      resizedContainerIds.add(containerId)
    }
  }

  if (sheetHomes.size > 0) {
    const roots = (siblingsByParent.get(null) ?? []).map(id => {
      const { x, y, width, height, scale } = geometryById.get(id)!
      const kept = generatedPlacements.get(id)
      return { id, x, y, width: width * scale, height: height * scale, placed: sheetPlaced.has(id), home: sheetHomes.get(id), ...(kept?.arranged ? { kept } : {}) }
    })
    yield
    const { spots, homeless, occupied } = arrangeSheetRoots(roots, FRAME_ROOT_GAP)
    // New infrastructure keeps its band below everything else; other new items go beside the rest.
    const infra = homeless.filter(root => infraById.has(root.id) && infraById.get(root.id)?.category !== 'platform')
    for (const root of homeless) {
      if (infra.includes(root)) continue
      const spot = placeIncoming(root, occupied, { baseGap: FRAME_ROOT_GAP })
      spots.set(root.id, spot)
      occupied.push({ ...spot, width: root.width, height: root.height })
    }
    for (const [id, spot] of placeInfraBand(infra.map(root => ({ ...root, category: infraById.get(root.id)!.category })), occupied, FRAME_ROOT_GAP)) spots.set(id, spot)
    for (const [id, spot] of spots) {
      geometryById.set(id, { ...geometryById.get(id)!, ...spot })
      if (!sheetHomes.has(id)) generatedPlacements.set(id, { parentId: null, ...spot, arranged: true })
    }
  }

  // The relationship-aware initializer was historically sized for the legacy
  // grid renderer. Resolve its root collisions again using the materialized
  // freeform frame bounds while retaining the force-directed neighborhood.
  if (initialGraphLayout) {
    const rootIds = siblingsByParent.get(null) ?? []
    const padding = 72
    for (let pass = 0; pass < 100; pass++) {
      if ((++work & 255) === 0) yield
      let moved = false
      for (let leftIndex = 0; leftIndex < rootIds.length; leftIndex++) {
        if ((++work & 255) === 0) yield
        const left = geometryById.get(rootIds[leftIndex])!
        const leftWidth = left.width * left.scale
        const leftHeight = left.height * left.scale
        for (let rightIndex = leftIndex + 1; rightIndex < rootIds.length; rightIndex++) {
          if ((++work & 255) === 0) yield
          const right = geometryById.get(rootIds[rightIndex])!
          const rightWidth = right.width * right.scale
          const rightHeight = right.height * right.scale
          const overlapX = Math.min(left.x + leftWidth + padding, right.x + rightWidth + padding) - Math.max(left.x, right.x)
          const overlapY = Math.min(left.y + leftHeight + padding, right.y + rightHeight + padding) - Math.max(left.y, right.y)
          if (overlapX <= 0 || overlapY <= 0) continue
          moved = true
          if (overlapX < overlapY) {
            const direction = right.x + rightWidth / 2 >= left.x + leftWidth / 2 ? 1 : -1
            left.x -= direction * overlapX / 2
            right.x += direction * overlapX / 2
          } else {
            const direction = right.y + rightHeight / 2 >= left.y + leftHeight / 2 ? 1 : -1
            left.y -= direction * overlapY / 2
            right.y += direction * overlapY / 2
          }
        }
      }
      if (!moved) break
    }
    // A review never saves a host frame, so the frame would look for free
    // space again on the next pass. Where it settled here is its first answer.
    for (const id of arrangedHosts) {
      const settled = geometryById.get(id)!
      generatedPlacements.set(id, { parentId: null, x: settled.x, y: settled.y, arranged: true })
    }
  }

  // The top level last, once every frame has its final size.
  yield* separateMembers(null)

  const depthById = new Map<string, number>()
  const worldScaleById = new Map<string, number>()
  const contentScaleById = new Map<string, number>()
  // A frame's own world scale and the scale it hands to its children are two
  // different numbers. They differ exactly when a container compresses its
  // interior, which is what lets that compression leave the container's own
  // size - and everything derived from it - completely untouched.
  const resolveFrame = (id: string): { depth: number; worldScale: number; contentScale: number } => {
    const cachedDepth = depthById.get(id)
    const cachedScale = worldScaleById.get(id)
    const cachedContent = contentScaleById.get(id)
    if (cachedDepth !== undefined && cachedScale !== undefined && cachedContent !== undefined) {
      return { depth: cachedDepth, worldScale: cachedScale, contentScale: cachedContent }
    }
    const parentId = parentById.get(id) ?? null
    const parent = parentId ? resolveFrame(parentId) : { depth: -1, worldScale: 1, contentScale: 1 }
    const geometry = geometryById.get(id)
    const worldScale = parent.contentScale * (geometry?.scale ?? 1)
    const result = {
      depth: parent.depth + 1,
      worldScale,
      contentScale: worldScale * (geometry?.interiorScale ?? 1),
    }
    depthById.set(id, result.depth)
    worldScaleById.set(id, result.worldScale)
    contentScaleById.set(id, result.contentScale)
    return result
  }

  const descriptors: FloorSceneDescriptor[] = [...parentById.keys()].map(id => {
    const resolved = resolveFrame(id)
    return { id, nodeType: nodeTypes.get(id)!, parentId: parentById.get(id) ?? null, geometry: geometryById.get(id)!, ...resolved }
  }).sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))

  return { descriptors, siblingsByParent, geometryById, worldScaleById, contentScaleById,
    generatedLayoutNodeIds, resizedContainerIds, generatedPlacements }
}

export const prepareFloorGeometry = (...args: Parameters<typeof prepareFloorGeometrySteps>) => completeGeometry(prepareFloorGeometrySteps(...args))
