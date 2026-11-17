import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { AgentFileOperation, AgentFileTarget } from '../src/shared/agentFileActivity.ts'

export function fileTargets(operation: AgentFileOperation | undefined, paths: unknown[]): AgentFileTarget[] {
  if (!operation) return []
  return [...new Set(paths.filter((path): path is string => typeof path === 'string' && !!path && !path.includes('\0')))]
    .map(path => ({ path, operation }))
}

const nativeOperations = new Map<string, AgentFileOperation>([
  ['read', 'read'], ['readfile', 'read'], ['viewfile', 'read'], ['edit', 'edit'], ['editfile', 'edit'], ['multiedit', 'edit'],
  ['notebookedit', 'edit'], ['write', 'write'], ['writefile', 'write'], ['createfile', 'add'], ['deletefile', 'delete'], ['applypatch', 'write'],
])

export function nativeFileTargets(tool: string, input: Record<string, unknown> | undefined): AgentFileTarget[] {
  const operation = nativeOperations.get(tool.replace(/ToolCall$/i, '').replace(/[_-]/g, '').toLowerCase())
  return fileTargets(operation, [input?.filePath ?? input?.file_path ?? input?.FilePath ?? input?.path ?? input?.Path ?? input?.notebook_path])
}

export function commandReadTargets(actions: unknown): AgentFileTarget[] {
  if (!Array.isArray(actions)) return []
  return fileTargets('read', actions.filter(action => action?.type === 'read').map(action => action.path))
}

export function patchFileTargets(changes: Array<{ path?: unknown; kind?: unknown }> = []): AgentFileTarget[] {
  return changes.flatMap(change => {
    const kind = typeof change?.kind === 'object' && change.kind ? (change.kind as { type?: unknown }).type : change?.kind
    return fileTargets(kind === 'add' ? 'add' : kind === 'delete' ? 'delete' : kind === 'update' || kind === 'modify' ? 'edit' : 'write', [change?.path])
  })
}

/** Turn-relative paths must resolve inside that turn's actual working copy. */
export function scopedFileTargets(root: string, targets: readonly AgentFileTarget[] = []): AgentFileTarget[] {
  const files = new Map<string, AgentFileTarget>()
  for (const { path, operation } of targets) {
    if (!path || path.includes('\0') || /^[a-z]+:\/\//i.test(path)) continue
    const relativeOrAbsolute = sep === '\\' && /^\/[a-z]:\//i.test(path) ? path.slice(1) : path
    const absolute = resolve(root, relativeOrAbsolute)
    const rel = relative(root, absolute)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
    files.set(`${operation}:${absolute}`, { path: absolute, operation })
  }
  return [...files.values()]
}
