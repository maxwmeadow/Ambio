import type { DbFile, DbSystem } from '../../shared/types'

/**
 * What an agent's message can link to: files by path, systems by name. Every
 * message in a conversation reads this, and the store changes on every save
 * an agent makes; so it is one shared index that stays the same object until
 * a path or a name changes. A new one would re-parse every message's Markdown
 * on every edit.
 */
export interface FilePathIndex { byPath: Map<string, string>; paths: Set<string> }

let filesSeen: readonly DbFile[] | null = null
let fileIndex: FilePathIndex = { byPath: new Map(), paths: new Set() }

export function filePathIndex(files: readonly DbFile[]): FilePathIndex {
  if (files === filesSeen) return fileIndex
  const same = filesSeen && filesSeen.length === files.length && files.every((file, i) => file.id === filesSeen![i].id && file.relPath === filesSeen![i].relPath)
  filesSeen = files
  if (same) return fileIndex
  const byPath = new Map(files.map(file => [file.relPath.replace(/\\/g, '/'), file.id]))
  fileIndex = { byPath, paths: new Set(byPath.keys()) }
  return fileIndex
}

export interface SystemName { id: string; name: string }

let systemsSeen: readonly DbSystem[] | null = null
let systemNames: SystemName[] = []

export function systemNameIndex(systems: readonly DbSystem[]): SystemName[] {
  if (systems === systemsSeen) return systemNames
  const same = systemsSeen && systemsSeen.length === systems.length && systems.every((system, i) => system.id === systemsSeen![i].id && system.name === systemsSeen![i].name)
  systemsSeen = systems
  if (same) return systemNames
  systemNames = systems.map(system => ({ id: system.id, name: system.name }))
  return systemNames
}
