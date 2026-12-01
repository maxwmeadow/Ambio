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

/** The live bin uses authored system membership and honours explicit root placement. */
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
