import type { DbFile } from '../../shared/types'

/**
 * What an edit changes about a file without changing the map: its contents
 * and the activity measured from them. Everything else (where it sits, what
 * it is called, its shape) is structure, and the scene is built from that.
 */
export const FILE_CONTENT_FIELDS = ['lineCount', 'indexedAt', 'churnScore', 'activityScore', 'activityAt'] as const
const content = new Set<string>(FILE_CONTENT_FIELDS)

/**
 * Whether two file lists differ in their contents at most: the same files in
 * the same order, with the same structure. An agent's edit is usually this,
 * and it must not send the map back to being prepared.
 */
export function sameFileStructure(before: readonly DbFile[], after: readonly DbFile[]): boolean {
  if (before === after) return true
  if (before.length !== after.length) return false
  for (let index = 0; index < before.length; index++) {
    const a = before[index] as unknown as Record<string, unknown>
    const b = after[index] as unknown as Record<string, unknown>
    if (a === b) continue
    if (a.id !== b.id) return false
    for (const key in a) if (!content.has(key) && !Object.is(a[key], b[key])) return false
    for (const key in b) if (!content.has(key) && !(key in a)) return false
  }
  return true
}

/** The content fields a file card shows, as projected into its node's data. */
export function fileContentData(file: DbFile): { lineCount: number; indexedAt: number; churnScore: number } {
  return { lineCount: file.lineCount, indexedAt: file.indexedAt, churnScore: file.churnScore }
}

/**
 * File nodes with their files' latest contents written in: the cards stay
 * the same objects where nothing changed, so React redraws only those that
 * did. Returns the same list when none did.
 */
export function withLatestFileContents<T extends { id: string; type?: string; data: Record<string, unknown> }>(nodes: T[], files: readonly DbFile[]): T[] {
  const byId = new Map(files.map(file => [file.id, file]))
  let changed = false
  const next = nodes.map(node => {
    if (node.type !== 'file') return node
    const file = byId.get(node.id)
    if (!file) return node
    const data = node.data
    if (data.lineCount === file.lineCount && data.indexedAt === file.indexedAt && data.churnScore === file.churnScore) return node
    changed = true
    return { ...node, data: { ...data, ...fileContentData(file) } }
  })
  return changed ? next : nodes
}

let structureSeen: DbFile[] | null = null
let structureKept: DbFile[] = []

/**
 * The files as the store last held them with this structure: the same array
 * while only contents change. A selector for what reads only where files are
 * and what they are called (search, the drawings rail, branch maps), so an
 * agent's saves do not render them again.
 */
export function filesByStructure(files: DbFile[]): DbFile[] {
  if (files === structureSeen) return structureKept
  if (!structureSeen || !sameFileStructure(structureKept, files)) structureKept = files
  structureSeen = files
  return structureKept
}
