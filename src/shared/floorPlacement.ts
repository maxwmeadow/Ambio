import type { FloorLayout } from './types'

type FloorSystem = { id: string; source?: string | null; kind?: string; parentId?: string | null }
type FileHome = { id: string; systemId?: string | null }

export function isAuthoredSystem(system: FloorSystem): boolean {
  return system.source === 'user' || system.source === 'agent'
}

/** Inferred groupings stay off the Floor. Repository frames describe real boundaries. */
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
