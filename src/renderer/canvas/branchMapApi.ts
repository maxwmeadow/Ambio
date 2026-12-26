import { archdWsHttp } from '../archdEndpoint.ts'

/**
 * Branch maps (DECISIONS 2026-11-24): each branch's map is its parent's with
 * the branch's own changes on top. archd reports them per project, with the
 * clashes merges left for the person (archd-go/internal/api/branch_maps.go).
 */

export interface BranchMapSummary {
  revision?: string
  branch: string
  parent: string
  mergedInto?: string
  mergedAt?: number
  dismissed?: boolean
  /** Git no longer has the branch, and its map changes never came in. */
  gone?: boolean
  /** A background merge needs attention. Its layer is still available. */
  mergeError?: string
  /** Where bringing the map in puts it, for a branch that is gone or waiting. */
  into?: string
  /** The checkouts on this branch. */
  rootIds: string[]
  /** Systems on the Floor's map this branch's map changes, and systems it adds. */
  systems: string[]
  created: string[]
  /** Files this branch's map places differently. */
  files: number
  renamed?: Record<string, string>
}

export interface BranchMapConflict {
  into: string
  from: string
  subject: 'system' | 'file'
  id: string
  label: string
  keys: string[]
  revision: string
  /** Each side in plain words: "named Billing", "removed", "in Orders". */
  ours: string
  theirs: string
}

export interface BranchMapsView {
  nested?: boolean
  enabled: boolean
  live?: string
  root?: string
  branches: BranchMapSummary[]
  conflicts: BranchMapConflict[]
}

export interface BranchMergeResult {
  from: string
  into: string
  applied: number
  conflicts: number
  failed?: string[]
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${archdWsHttp()}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    let message = text
    try { message = (JSON.parse(text) as { error?: string }).error ?? text } catch { /* plain text */ }
    throw new Error(message || `Request failed (${res.status})`)
  }
  return res.json() as Promise<T>
}

export async function apiBranchMaps(workspaceId: string): Promise<BranchMapsView> {
  const res = await fetch(`${archdWsHttp()}/api/branch-maps?workspace=${encodeURIComponent(workspaceId)}`)
  if (!res.ok) throw new Error(await res.text() || `Unable to read branch maps (${res.status})`)
  const view = await res.json() as BranchMapsView
  return { ...view, branches: view.branches ?? [], conflicts: view.conflicts ?? [] }
}

async function postMapChange(path: string, body: unknown): Promise<BranchMergeResult> {
  const result = await post<BranchMergeResult>(path, body)
  // Older daemons can return HTTP 200 even if individual edits failed.
  if (result.failed?.length) throw new Error(result.failed.join('\n'))
  return result
}

export const apiMergeBranchMap = (workspaceId: string, branch: string, into?: string, revision?: string) =>
  postMapChange('/api/branch-maps/merge', { workspaceId, branch, revision, ...(into ? { into } : {}) })

export const apiResolveBranchMap = (workspaceId: string, { into, keys, revision }: BranchMapConflict, choice: 'ours' | 'theirs') =>
  postMapChange('/api/branch-maps/resolve', { workspaceId, into, keys, revision, choice })

export const apiDismissBranchMap = (workspaceId: string, branch: string, revision?: string) =>
  post<{ branch: string }>('/api/branch-maps/dismiss', { workspaceId, branch, revision })
