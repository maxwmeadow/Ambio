import type { AgentFileStep, AgentFileTarget } from '../../shared/agentFileActivity.ts'
import type { DbFile } from '../../shared/types.ts'

export interface ObservedFileChange {
  key: number
  fileId: string
  path: string
  operation: 'edit' | 'add' | 'delete'
  at: number
}

/** Match the indexed absolute path, including its working copy. */
export function agentFilePathKey(path: string): string {
  return /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path
}

const fileLookups = new WeakMap<readonly DbFile[], Map<string, DbFile>>()
const relativeLookups = new WeakMap<readonly DbFile[], Map<string, DbFile>>()

/**
 * A file an agent named, found on the map: by its full path, or by its path
 * within the agent's own checkout. A worktree's file is the Floor file at
 * the same place, which is the file the Floor shows once it moves there.
 */
export function checkoutAgentFile(files: readonly DbFile[], path: string, rootPath?: string): DbFile | undefined {
  const exact = indexedAgentFile(files, path)
  if (exact || !rootPath) return exact
  // Windows paths compare without case, like agentFilePathKey.
  const fold = /^[a-z]:[\\/]|^\\\\/i.test(rootPath)
  const key = (value: string) => { const slashed = value.replace(/\\/g, '/'); return fold ? slashed.toLowerCase() : slashed }
  const root = key(rootPath).replace(/\/+$/, '')
  const full = key(path)
  if (!full.startsWith(`${root}/`)) return undefined
  let lookup = relativeLookups.get(files)
  if (!lookup) {
    lookup = new Map(files.map(file => [key(file.relPath), file]))
    relativeLookups.set(files, lookup)
  }
  return lookup.get(full.slice(root.length + 1))
}

const folderLookups = new WeakMap<readonly DbFile[], Map<string, DbFile>>()

/**
 * Where a file the map does not have yet (one an agent is creating) is about
 * to appear: the system holding the nearest folder above it that has files.
 * Returns that system, or the neighbouring file when it has no system.
 */
export function nearAgentTarget(files: readonly DbFile[], path: string, rootPath?: string): string | undefined {
  const fold = /^[a-z]:[\\/]|^\\\\/i.test(path)
  const key = (value: string) => { const slashed = value.replace(/\\/g, '/').replace(/\/+$/, ''); return fold ? slashed.toLowerCase() : slashed }
  const parent = (value: string) => value.includes('/') ? value.slice(0, value.lastIndexOf('/')) : ''
  let lookup = folderLookups.get(files)
  if (!lookup) {
    lookup = new Map()
    for (const file of files) {
      const abs = parent(key(file.path))
      const rel = `rel:${parent(key(file.relPath))}`
      if (!lookup.has(abs)) lookup.set(abs, file)
      if (!lookup.has(rel)) lookup.set(rel, file)
    }
    folderLookups.set(files, lookup)
  }
  const full = key(path)
  const root = rootPath ? key(rootPath) : ''
  let folder = parent(full)
  let relative: string | undefined = root && full.startsWith(`${root}/`) ? parent(full.slice(root.length + 1)) : undefined
  for (let level = 0; level < 6 && folder; level++) {
    const hit = lookup.get(folder) ?? (relative !== undefined && relative ? lookup.get(`rel:${relative}`) : undefined)
    if (hit) return hit.systemId ?? hit.id
    folder = parent(folder)
    if (relative !== undefined) relative = parent(relative)
  }
  return undefined
}

export function indexedAgentFile(files: readonly DbFile[], path: string): DbFile | undefined {
  let lookup = fileLookups.get(files)
  if (!lookup) {
    lookup = new Map(files.map(file => [agentFilePathKey(file.path), file]))
    fileLookups.set(files, lookup)
  }
  return lookup.get(agentFilePathKey(path))
}

export function linkedFileChanges(steps: readonly AgentFileStep[], changes: readonly ObservedFileChange[]) {
  const reported = steps.flatMap(step => step.targets.filter(target => target.operation !== 'read').map(target => ({ ...target, step })))
  const matches = (item: AgentFileTarget & { step: AgentFileStep }, change: ObservedFileChange) =>
    (item.operation === 'write' || item.operation === change.operation)
    && agentFilePathKey(item.path) === agentFilePathKey(change.path) && Math.abs(item.step.at - change.at) <= 5000
  return changes.flatMap(change => {
    const candidates = reported.filter(item => matches(item, change))
    if (candidates.length !== 1) return []
    const item = candidates[0]
    return changes.filter(other => matches(item, other)).length === 1 ? [{ change, step: item.step }] : []
  })
}
