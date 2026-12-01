import { isAuthoredSystem } from '../../shared/floorPlacement.ts'

export interface AuthorshipInput {
  systems: ReadonlyArray<{ id: string; source?: string | null; parentId?: string | null }>
  files: ReadonlyArray<{ id: string; systemId?: string | null }>
}

export interface Authorship {
  /** Systems a human or agent deliberately named. */
  authored: number
  /** Files sitting outside every system. */
  homeless: number
  topLevel: number
  /** The project has source files and no authored systems. */
  unnamed: boolean
}

export function readAuthorship({ systems, files }: AuthorshipInput): Authorship {
  const authored = systems.filter(isAuthoredSystem).length
  return {
    authored,
    homeless: files.filter(file => !file.systemId).length,
    topLevel: systems.filter(system => !system.parentId).length,
    unnamed: files.length > 0 && authored === 0,
  }
}

export function describeAuthorship(authorship: Authorship): { title: string; detail: string } | null {
  if (authorship.unnamed) {
    return {
      title: 'This project is unmapped',
      detail: 'An agent can read the code and draw its systems.',
    }
  }
  if (authorship.homeless === 0) return null

  return {
    title: `${authorship.homeless} ${authorship.homeless === 1 ? 'file has' : 'files have'} no architectural home`,
    detail: 'An agent can read them and place them in the systems they belong to.',
  }
}
