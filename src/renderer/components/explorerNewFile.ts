import { classifyProjectFile, isDocumentationFile } from '../../shared/fileKinds.ts'

type PlacedFile = { relPath: string; systemId: string | null; language?: string }

function folderOf(relPath: string): string {
  const path = relPath.replace(/\\/g, '/')
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0))
}

/**
 * Where a system's code lives, for a file created from the system: the
 * folders holding its own files, the most used first. A system with no files
 * of its own offers the one folder its subsystems' files share. The project
 * folder is ''. Empty when nothing inside the system is on disk yet.
 */
export function systemFolders(
  files: readonly PlacedFile[],
  systems: ReadonlyArray<{ id: string; parentId: string | null }>,
  systemId: string,
): string[] {
  const counts = new Map<string, number>()
  for (const file of files) {
    if (file.systemId !== systemId || isDocumentationFile(file)) continue
    const folder = folderOf(file.relPath)
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  if (counts.size) {
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([folder]) => folder)
  }

  const inside = new Set([systemId])
  for (let grew = true; grew;) {
    grew = false
    for (const system of systems) {
      if (system.parentId && inside.has(system.parentId) && !inside.has(system.id)) {
        inside.add(system.id)
        grew = true
      }
    }
  }
  let shared: string[] | null = null
  for (const file of files) {
    if (!file.systemId || !inside.has(file.systemId) || isDocumentationFile(file)) continue
    const segments = folderOf(file.relPath).split('/').filter(Boolean)
    if (!shared) {
      shared = segments
      continue
    }
    let same = 0
    while (same < shared.length && shared[same] === segments[same]) same++
    shared = shared.slice(0, same)
  }
  return shared ? [shared.join('/')] : []
}

/** The system a file created in a folder joins: the one every source file directly in it belongs to. */
export function folderSystem(files: readonly PlacedFile[], folder: string): string | null {
  let system: string | null = null
  for (const file of files) {
    if (folderOf(file.relPath) !== folder || isDocumentationFile(file)) continue
    if (!file.systemId || (system && system !== file.systemId)) return null
    system = file.systemId
  }
  return system
}

/**
 * The project path for a typed name. The name may carry folders of its own
 * ("hooks/useThing.ts"), and one starting with "/" is read from the project
 * folder instead of the offered one.
 */
export function newFilePath(folder: string, typed: string): { relPath: string } | { error: string } {
  const name = typed.trim().replace(/\\/g, '/')
  if (!name) return { error: 'Type a file name.' }
  const segments = (name.startsWith('/') ? name : `${folder}/${name}`).split('/').filter(Boolean)
  if (name.endsWith('/') || !segments.length) return { error: 'Type a file name, not only a folder.' }
  if (segments.some(segment => segment === '.' || segment === '..')) return { error: 'The path must stay inside the project.' }
  const relPath = segments.join('/')
  if (classifyProjectFile(relPath) === 'unsupported') {
    return { error: 'Ambio shows source and document files only, so this file would not appear here. Give it a source or document extension.' }
  }
  return { relPath }
}
