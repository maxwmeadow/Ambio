import { isAbsolute, resolve } from 'path'
import { fileURLToPath } from 'url'

// Every way of asking Ambio to open something - `ambio .` in a terminal, a
// folder dropped on the dock icon, a jump-list entry, an ambio:// link -
// becomes one of these before anything acts on it.

export type LaunchRequest =
  | { kind: 'path'; path: string; fromLink?: boolean; inWindow?: boolean }
  | { kind: 'project'; projectId: string; fromLink?: boolean }

export interface PathLaunchInput {
  kind: 'directory' | 'file'
  ownerProjectId: string | null
  activeProjectId: string | null
  inWindow?: boolean
}

export type PathLaunchDecision =
  | { mode: 'open-project'; projectId: string | null }
  | { mode: 'project-file'; projectId: string }
  | { mode: 'standalone-file' }

/**
 * Decide whether a path launch opens a project, opens a file inside a project,
 * or opens a standalone editor tab so the current window's project stays open.
 */
export function resolvePathLaunch({
  kind,
  ownerProjectId,
  activeProjectId,
  inWindow = false,
}: PathLaunchInput): PathLaunchDecision {
  if (kind === 'directory') {
    return { mode: 'open-project', projectId: ownerProjectId }
  }
  if (activeProjectId !== null) {
    return ownerProjectId === activeProjectId
      ? { mode: 'project-file', projectId: activeProjectId }
      : { mode: 'standalone-file' }
  }
  if (!inWindow && ownerProjectId !== null) {
    return { mode: 'project-file', projectId: ownerProjectId }
  }
  return { mode: 'standalone-file' }
}

/**
 * ambio://open?path=/abs/path   open (or add) the folder or file's project
 * ambio://project/<id>          open a project Ambio already knows
 */
export function parseAmbioUrl(raw: string): LaunchRequest | null {
  // A link with dot segments is never one Ambio produced; refuse it rather
  // than let URL normalisation turn it into something that looks valid.
  if (raw.includes('..')) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'ambio:') return null
  const action = url.hostname || url.pathname.replace(/^\/+/, '').split('/')[0]
  if (action === 'open') {
    const path = url.searchParams.get('path')
    return path && isAbsolute(path) ? { kind: 'path', path: resolve(path) } : null
  }
  if (action === 'project') {
    const id = (url.hostname ? url.pathname : url.pathname.replace(/^\/+project/, '')).replace(/^\/+/, '')
    return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? { kind: 'project', projectId: id } : null
  }
  return null
}

/** Parse the selected paths in order, skipping Electron flags and its app directory. */
export function parseLaunchRequests(argv: readonly string[], workingDirectory: string, skip: readonly string[] = []): LaunchRequest[] {
  const skipped = new Set(skip.map(entry => resolve(entry)))
  const requests: LaunchRequest[] = []
  let literal = false
  for (const argument of argv.slice(1)) {
    if (!literal && argument === '--') { literal = true; continue }
    if (!argument || (!literal && argument.startsWith('-'))) continue
    if (!literal && argument.startsWith('ambio:')) {
      const request = parseAmbioUrl(argument)
      if (request) requests.push({ ...request, fromLink: true })
      continue
    }
    if (!literal && argument.startsWith('file:')) {
      try {
        const path = fileURLToPath(argument)
        if (!skipped.has(path)) requests.push({ kind: 'path', path })
      } catch { /* only local file URLs are supported */ }
      continue
    }
    const path = resolve(workingDirectory, argument)
    if (skipped.has(path)) continue
    requests.push({ kind: 'path', path })
  }
  return requests
}
