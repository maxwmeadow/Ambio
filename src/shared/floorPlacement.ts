import type { FloorLayout } from './types'

type FloorSystem = { id: string; source?: string | null; kind?: string; parentId?: string | null }
type FileHome = { id: string; systemId?: string | null }

export function isAuthoredSystem(system: FloorSystem): boolean {
  return system.source === 'user' || system.source === 'agent'
}

/** An empty Git boundary is not an architectural responsibility. Preserve
 * adopted frames and any containers with explicit membership. */
export function visibleMapSystems<T extends FloorSystem>(systems: T[], files: FileHome[]): T[] {
  const shown = systems.filter(isShownSystem)
  if (!shown.some(system => system.source === 'repository')) return shown
  const used = new Set(shown.map(system => system.parentId))
  for (const file of files) if (file.systemId) used.add(file.systemId)
  return shown.filter(system => system.source !== 'repository' || system.parentId || used.has(system.id))
}

export function isShownSystem(system: FloorSystem): boolean {
  return isAuthoredSystem(system) || system.kind === 'repository'
}

type LayoutRows = readonly Pick<FloorLayout, 'containmentKind' | 'nodeId' | 'nodeType'>[]
const looseFilesByLayout = new WeakMap<LayoutRows, Pick<ReadonlySet<string>, 'has'>>()

/** Most files have a system, so index root layouts only if a loose file needs it. */
export function createLooseFileLookup(layouts: LayoutRows): Pick<ReadonlySet<string>, 'has'> {
  const cached = looseFilesByLayout.get(layouts)
  if (cached) return cached

  let ids: Set<string> | undefined
  const lookup = {
    has(id: string) {
      if (!ids) {
        ids = new Set<string>()
        for (const layout of layouts) {
          if (layout.nodeType === 'file' && layout.containmentKind === 'root') ids.add(layout.nodeId)
        }
      }
      return ids.has(id)
    },
  }
  looseFilesByLayout.set(layouts, lookup)
  return lookup
}

/** The live bin uses authored system membership and honours explicit root placement. */
export function floorFilePlacement(
  shownSystems: readonly FloorSystem[],
  looseFiles: Pick<ReadonlySet<string>, 'has'>,
) {
  const shownIds = new Set(shownSystems.map(system => system.id))
  const systemHome = (id: string | null | undefined) => id && shownIds.has(id) ? id : null
  return {
    systemHome,
    hasHome: (file: FileHome) => !!systemHome(file.systemId) || looseFiles.has(file.id),
  }
}
