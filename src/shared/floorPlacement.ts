import { projectAwaitsMapping } from './projectLifecycle.ts'
import type { FloorLayout, ProjectConfig } from './types'

type FloorSystem = { id: string; source?: string | null; kind?: string; parentId?: string | null }
type FloorProject = Pick<ProjectConfig, 'openedForCode' | 'reviewCompletedAt'>
type FileHome = { id: string; systemId?: string | null }

export function isAuthoredSystem(system: FloorSystem): boolean {
  return system.source === 'user' || system.source === 'agent'
}

/** Inferred groupings stay off the Floor. Repository frames describe real boundaries. */
export function isShownSystem(system: FloorSystem): boolean {
  return isAuthoredSystem(system) || system.kind === 'repository'
}

/** Each hidden system's files fall back to its nearest shown ancestor. */
export function withheldSystemHomes(systems: readonly FloorSystem[]): ReadonlyMap<string, string | null> {
  const byId = new Map(systems.map(system => [system.id, system]))
  const homes = new Map<string, string | null>()
  for (const system of systems) {
    if (isShownSystem(system)) continue
    let home: string | null = null
    const seen = new Set<string>()
    for (let parentId = system.parentId; parentId && !seen.has(parentId);) {
      const parent = byId.get(parentId)
      if (!parent) break
      if (isShownSystem(parent)) {
        home = parent.id
        break
      }
      seen.add(parentId)
      parentId = parent.parentId
    }
    homes.set(system.id, home)
  }
  return homes
}

export function floorSystemId(
  systemId: string | null,
  homes: ReadonlyMap<string, string | null>,
): string | null {
  if (!systemId) return null
  const home = homes.get(systemId)
  return home === undefined ? systemId : home
}

/** Most files have a system, so index root layouts only if a loose file needs it. */
export function createLooseFileLookup(
  layouts: readonly Pick<FloorLayout, 'containmentKind' | 'nodeId' | 'nodeType'>[],
): Pick<ReadonlySet<string>, 'has'> {
  let ids: Set<string> | undefined
  return {
    has(id) {
      if (!ids) {
        ids = new Set<string>()
        for (const layout of layouts) {
          if (layout.nodeType === 'file' && layout.containmentKind === 'root') ids.add(layout.nodeId)
        }
      }
      return ids.has(id)
    },
  }
}

/** The live bin uses projected system membership and honours explicit root placement. */
export function floorFilePlacement<T extends FloorSystem>(
  shownSystems: T[],
  looseFiles: Pick<ReadonlySet<string>, 'has'>,
  project: FloorProject | null | undefined,
) {
  const waitingForMap = projectAwaitsMapping(project, shownSystems.some(isAuthoredSystem))
  const visibleSystems = waitingForMap ? shownSystems.filter(system => system.kind !== 'repository') : shownSystems
  const shownIds = new Set(visibleSystems.map(system => system.id))
  const systemHome = (id: string | null | undefined) => id && shownIds.has(id) ? id : null
  return {
    visibleSystems,
    systemHome,
    binsHoldUnclassified: waitingForMap || shownSystems.some(system => system.kind !== 'repository'),
    hasHome: (file: FileHome) => !!systemHome(file.systemId) || looseFiles.has(file.id),
  }
}
