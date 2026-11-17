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
