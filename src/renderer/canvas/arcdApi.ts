import type { CheckoutChange } from '../../shared/checkoutChange.ts'
import type {
  AgentAction,
  DbFile,
  DbSystem,
  DeltaSummary,
  DeltaWorkSession,
  FloorLayout,
  BranchReview,
  CheckoutsSnapshot,
} from '../../shared/types'
import { archdWsHttp } from '../archdEndpoint.ts'
import type { CodeFitFinding } from './codeFit.ts'
import type { HistoryWindow } from '../../shared/changeHistory.ts'
import type { FileSource, SaveSourceResult } from '../../shared/editorFiles'


/** The map half of each Review Changes entry: what changed in its window of time. */
export async function apiHistoryMap(
  workspaceId: string,
  path: string,
  windows: HistoryWindow[],
  signal?: AbortSignal,
): Promise<Record<string, DeltaSummary>> {
  const res = await fetch(`${archdWsHttp()}/api/history/map`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, path, windows }),
    signal,
  })
  if (!res.ok) throw new Error(await res.text() || `Unable to load map changes (${res.status})`)
  const body = await res.json() as { windows?: Record<string, DeltaSummary> }
  return body.windows ?? {}
}

/** The agents working in a project right now, by their own account. */
export async function apiGetActiveWork(workspaceId: string, signal?: AbortSignal): Promise<DeltaWorkSession[]> {
  const res = await fetch(`${archdWsHttp()}/api/work/active?${new URLSearchParams({ workspace: workspaceId })}`, { signal })
  if (!res.ok) throw new Error(await res.text() || `Unable to load active work (${res.status})`)
  return (await res.json() as DeltaWorkSession[] | null) ?? []
}

export async function apiGetCheckouts(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<CheckoutsSnapshot> {
  const params = new URLSearchParams({ workspace: workspaceId })
  const res = await fetch(`${archdWsHttp()}/api/checkouts?${params}`, { signal })
  if (!res.ok) throw new Error(await res.text() || `Unable to load checkouts (${res.status})`)
  return res.json() as Promise<CheckoutsSnapshot>
}

/** A branch's architecture against its base; the Floor's checkout by default. */
export async function apiGetBranchReview(workspaceId: string, rootId?: string, base?: string, signal?: AbortSignal, repository?: string, branch?: string): Promise<BranchReview> {
  const params = checkoutQuery(workspaceId, repository)
  if (rootId) params.set('root', rootId)
  if (base) params.set('base', base)
  if (branch) params.set('branch', branch)
  const res = await fetch(`${archdWsHttp()}/api/checkouts/review?${params}`, { signal })
  if (!res.ok) throw new Error(await res.text() || `Unable to review that branch (${res.status})`)
  return res.json() as Promise<BranchReview>
}

async function readCheckoutResponse<T>(res: Response, failure: string): Promise<T> {
  const text = await res.text()
  let parsed: any = null
  try { parsed = text ? JSON.parse(text) : null } catch { /* plain text */ }
  if (!res.ok) throw new Error(typeof parsed?.error === 'string' ? parsed.error : text || `${failure} (${res.status})`)
  return parsed as T
}

async function postCheckout<T>(path: string, body: Record<string, unknown>, failure: string): Promise<T> {
  const res = await fetch(`${archdWsHttp()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readCheckoutResponse<T>(res, failure)
}

function checkoutQuery(workspaceId: string, repository?: string) {
  const params = new URLSearchParams({ workspace: workspaceId })
  if (repository) params.set('repository', repository)
  return params
}

/** Finish an Ambio run's worktree: apply its work to the Floor's branch as
 *  uncommitted changes, or discard it. */
export function apiFinishRunWorktree(workspaceId: string, rootId: string, action: 'apply' | 'discard') {
  return postCheckout<{ action: string; into: string; files?: number; conflicted?: boolean; mapError?: string }>(
    '/api/checkouts/finish', { workspaceId, rootId, action }, 'Unable to finish that run')
}

type ReviewedCheckout = { branch: string; headCommit: string; upstream?: string; remoteRevision?: string }
const expectedHead = (checkout?: ReviewedCheckout) => checkout && ({ branch: checkout.branch, commit: checkout.headCommit })

/** Switch the Floor's checkout to another branch, or to a new one started
 *  where it is; refused with uncommitted changes. */
/** With remote (origin/fix/retry), creates the local branch tracking it first. */
export function apiSwitchBranch(workspaceId: string, branch: string, create = false, repository?: string, remote?: string, checkout?: ReviewedCheckout) {
  return postCheckout<{ branch: string }>('/api/checkouts/switch', { workspaceId, branch, repository, expected: expectedHead(checkout), ...(create ? { create } : {}), ...(remote ? { remote } : {}) }, 'Unable to switch branch')
}

/** Delete a local branch whose commits are safe elsewhere; Git refuses otherwise. */
export function apiDeleteBranch(workspaceId: string, branch: string, repository?: string) {
  return postCheckout<{ branch: string }>('/api/checkouts/branches/delete', { workspaceId, branch, repository }, 'Unable to delete that branch')
}

export function apiReconnectRepository(workspaceId: string, revision: string) {
  return postCheckout<{ reconnected: boolean }>('/api/checkouts/reconnect', { workspaceId, revision }, 'Unable to reconnect that repository')
}

export function apiReviewInterruptedWrite(workspaceId: string, revision: string) {
  return postCheckout<{ reviewed: boolean }>('/api/checkouts/recovery', { workspaceId, revision }, 'Unable to finish Git recovery')
}

export type CheckoutSyncAction = 'fetch' | 'pull' | 'push' | 'publish'

/** Initialize the open project folder as a Git repository. */
export function apiInitGit(workspaceId: string, branch?: string) {
  return postCheckout<{ branch: string; headState: string }>('/api/checkouts/init', { workspaceId, ...(branch ? { branch } : {}) }, 'Unable to initialize Git')
}

export type RemoteAction = 'add' | 'set-url' | 'remove'

/** Add, update, or remove a Git remote for the Floor's checkout or a nested repository. */
export function apiManageRemote(
  workspaceId: string,
  params: { action: RemoteAction; name: string; url?: string; repository?: string },
) {
  return postCheckout<{ remotes: Array<{ name: string; url: string }> }>('/api/checkouts/remotes', { workspaceId, ...params }, 'Unable to update remote')
}

/** Fetch, fast-forward pull, push or publish the Floor's branch (docs/GIT_WORKFLOW.md stage 1). */
export function apiSyncCheckout(workspaceId: string, action: CheckoutSyncAction, repository?: string, remote?: string, checkout?: ReviewedCheckout) {
  const review = action !== 'fetch' && checkout
    ? { expected: expectedHead(checkout), expectedUpstream: checkout.upstream ?? '', remoteRevision: checkout.remoteRevision }
    : {}
  return postCheckout<{ action: CheckoutSyncAction; branch: string }>('/api/checkouts/sync', { workspaceId, action, repository, ...review, ...(remote ? { remote } : {}) }, 'Unable to reach the remote')
}

/** A changed file in the Floor's checkout, with Git's one-letter states
 *  (docs/GIT_WORKFLOW.md stage 2). */
export type { CheckoutChange } from '../../shared/checkoutChange.ts'

export async function apiListChanges(workspaceId: string, signal?: AbortSignal, repository?: string, ignored?: boolean): Promise<{
  branch: string
  revision?: string
  files: CheckoutChange[]
  /** Asked for with `ignored`: what .gitignore leaves out; a whole folder ends in "/". */
  ignored?: string[]
}> {
  const query = checkoutQuery(workspaceId, repository)
  if (ignored) query.set('ignored', '1')
  const res = await fetch(`${archdWsHttp()}/api/checkouts/changes?${query}`, { signal })
  return readCheckoutResponse(res, 'Unable to list changes')
}

/** Stage or unstage files in the Floor's checkout. */
export function apiStageChanges(workspaceId: string, paths: string[], stage: boolean, repository?: string, revision?: string) {
  return postCheckout<{ files: number }>('/api/checkouts/stage', { workspaceId, paths, stage, repository, revision }, stage ? 'Unable to stage' : 'Unable to unstage')
}

/** Throw away files' unstaged changes; an untracked file is deleted. */
export function apiDiscardChanges(workspaceId: string, paths: string[], repository?: string, revision?: string) {
  return postCheckout<{ files: number }>('/api/checkouts/discard', { workspaceId, paths, repository, revision }, 'Unable to discard')
}

/** Commit what is staged, or with all, every change. */
export function apiCommit(workspaceId: string, message: string, all: boolean, repository?: string, revision?: string) {
  return postCheckout<{ commit: string; branch: string; files: number }>('/api/checkouts/commit', { workspaceId, message, all, repository, revision }, 'Unable to commit')
}

/** A branch as the branch menu lists it: local, or only on a remote. */
export interface BranchListing {
  name: string
  /** Only on a remote: its remote-tracking branch (origin/fix/retry). */
  remote?: string
  /** The checkout it is open in, if any. */
  rootId?: string
  worktreePath?: string
  upstream?: string
  /** Its upstream was deleted on the remote. */
  gone?: boolean
  ahead?: number
  behind?: number
  committedAt?: number
  subject?: string
}

export async function apiListBranches(workspaceId: string, repository?: string): Promise<{ current: string; branches: BranchListing[] }> {
  const res = await fetch(`${archdWsHttp()}/api/checkouts/branches?${checkoutQuery(workspaceId, repository)}`)
  return readCheckoutResponse(res, 'Unable to list branches')
}

/** Show another checkout on the Floor ("Show on the Floor"). */
export async function apiFocusCheckout(workspaceId: string, rootId: string): Promise<void> {
  await postCheckout('/api/checkouts/focus', { workspaceId, rootId }, 'Unable to show that checkout')
}

export type { FileSource, SaveSourceResult } from '../../shared/editorFiles'

export async function apiGetFileSource(fileId: string, workspaceId: string, signal?: AbortSignal): Promise<FileSource> {
  const res = await fetch(`${archdWsHttp()}/api/files/${encodeURIComponent(fileId)}/source?workspace=${encodeURIComponent(workspaceId)}`, { signal })
  if (!res.ok) throw new Error(await res.text() || `Unable to load source (${res.status})`)
  return res.json() as Promise<FileSource>
}

/** Who changed a file since its last commit: a person, or an agent's work session. */
export interface FileAuthor {
  actor: 'human' | 'agent' | string
  sessionId?: string
  agent?: string
  goal?: string
  lastAt: number
  saves: number
}

export interface CommittedSource {
  /** False when the file is not in a Git checkout: there is nothing to compare with. */
  repository: boolean
  /** False for a file the last commit does not hold: every line is new. */
  tracked: boolean
  content: string
  authors: FileAuthor[]
}

/** The file as its checkout's last commit has it, and who changed it since. */
export async function apiGetCommittedSource(fileId: string, workspaceId: string, signal?: AbortSignal): Promise<CommittedSource> {
  const res = await fetch(`${archdWsHttp()}/api/files/${encodeURIComponent(fileId)}/committed?workspace=${encodeURIComponent(workspaceId)}`, { signal })
  if (!res.ok) return { repository: false, tracked: false, content: '', authors: [] }
  return res.json() as Promise<CommittedSource>
}

/** Write an edit made against the file whose hash is baseHash. */
export async function apiSaveFileSource(fileId: string, workspaceId: string, content: string, baseHash: string): Promise<SaveSourceResult> {
  let res: Response
  try {
    res = await fetch(`${archdWsHttp()}/api/files/${encodeURIComponent(fileId)}/source`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, content, baseHash }),
    })
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : 'Ambio could not reach its service.' }
  }
  const body = await res.json().catch(() => null) as { error?: string; current?: FileSource } & Partial<FileSource> | null
  if (res.ok && body) return { status: 'saved', source: body as FileSource }
  if (res.status === 409 && body?.current) return { status: 'conflict', current: body.current }
  return { status: 'failed', error: body?.error || `Unable to save (${res.status})` }
}

export interface FloorLayoutSaveResult {
  /** The rows as saved, with any rows a departure's gap closing moved. */
  layouts: FloorLayout[]
  /** Rows the gap closing moved or shrank, as they were, for Undo. */
  reflowedBefore: FloorLayout[]
}

export async function apiSaveFloorLayouts(workspaceId: string, layouts: Omit<FloorLayout, 'workspaceId' | 'updatedAt'>[]): Promise<FloorLayoutSaveResult> {
  const res = await fetch(`${archdWsHttp()}/api/layout/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, layouts }),
  })
  if (!res.ok) throw new Error(await res.text())
  const result = await res.json() as { revision: number; layouts: FloorLayout[]; reflowedBefore?: FloorLayout[] }
  return { layouts: result.layouts, reflowedBefore: result.reflowedBefore ?? [] }
}

export type MeaningEdit =
  | { op: 'create'; systemId?: string; name: string; parentId?: string | null; description?: string | null; fileIds?: string[] }
  | { op: 'rename'; systemId: string; name: string }
  | { op: 'describe'; systemId: string; description: string | null }
  | { op: 'nest'; systemId: string; parentId: string | null }
  | { op: 'assign'; fileIds: string[]; systemId: string | null }
  | { op: 'merge'; systemId: string; intoSystemId: string }
  | { op: 'ungroup'; systemId: string }

export interface MeaningEditResult {
  changes: Array<{ op: string; systemId?: string; changed: boolean; eventIds?: number[] }>
  /** Where the code now disagrees with the map (archd `db/code_fit.go`). */
  codeFit?: CodeFitFinding[]
}

/**
 * Change what the architecture says - names, grouping, nesting, which system
 * a file belongs to. One recorded, attributed, all-or-nothing batch, so the
 * change shows up in Review Changes and can be undone (docs/PRODUCT.md §2).
 * Geometry is presentation and never goes through here.
 */
export async function apiEditArchitecture(workspaceId: string, edits: MeaningEdit[]): Promise<MeaningEditResult> {
  const res = await fetch(`${archdWsHttp()}/api/architecture/edits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      workspaceId,
      actor: { kind: 'human' },
      edits: edits.map(edit => edit.op === 'assign' ? { ...edit, systemId: edit.systemId ?? '' } : edit),
    }),
  })
  // Throw rather than log: a caller that rolls back an optimistic change
  // cannot do so if the failure never reaches it.
  if (!res.ok) {
    const detail = await res.text()
    console.error('[arcdApi] architecture edit failed', { edits, status: res.status, detail })
    throw new Error(`Architecture edit failed (${res.status}): ${detail}`)
  }
  return res.json()
}

/**
 * Reverse meaning edits from Review Changes. Refused (409) when the map has
 * changed since in a way the undo would overwrite; the message says what.
 */
/** Undoes recorded edits, and says which rows undid them, so that can be undone too. */
export async function apiUndoArchitecture(workspaceId: string, eventIds: number[]): Promise<number[]> {
  const res = await fetch(`${archdWsHttp()}/api/architecture/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, actor: { kind: 'human' }, eventIds }),
  })
  if (!res.ok) {
    let message = await res.text()
    try { message = (JSON.parse(message) as { error?: string }).error ?? message } catch { /* plain text */ }
    throw new Error(message.replace(/^changed since: /, ''))
  }
  return ((await res.json()) as MeaningEditResult).changes?.flatMap(change => change.eventIds ?? []) ?? []
}

/**
 * Make an empty file in the Floor's checkout, at a path relative to the
 * project folder, and put it in a system (null leaves it unsorted). Rejects
 * with archd's own explanation.
 */
export async function apiCreateFile(workspaceId: string, relPath: string, systemId: string | null): Promise<DbFile> {
  const res = await fetch(`${archdWsHttp()}/api/files`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, relPath, systemId: systemId ?? '', actor: { kind: 'human' } }),
  })
  if (!res.ok) {
    const detail = await res.text()
    let message = detail
    try { message = (JSON.parse(detail) as { error?: string }).error || detail } catch { /* plain text */ }
    throw new Error(message || `Unable to create ${relPath} (${res.status})`)
  }
  return res.json()
}

export async function apiAssignFile(fileId: string, systemId: string | null, workspaceId: string): Promise<void> {
  await apiEditArchitecture(workspaceId, [{ op: 'assign', fileIds: [fileId], systemId }])
}

/**
 * Forget authored geometry for these nodes.
 *
 * The counterpart to saving a layout: a node with no row is one the renderer is
 * free to place, which is what returning a file to the unsorted bin means.
 */
export async function apiRemoveFloorLayouts(
  workspaceId: string,
  remove: Array<{ nodeId: string; nodeType: 'system' | 'file' | 'infra' }>,
): Promise<void> {
  if (remove.length === 0) return
  const res = await fetch(`${archdWsHttp()}/api/layout/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, layouts: [], remove }),
  })
  if (!res.ok) throw new Error(`removeFloorLayouts failed (${res.status}): ${await res.text()}`)
}

export async function apiUpdateFileSize(fileId: string, w: number, h: number, workspaceId: string): Promise<void> {
  const res = await fetch(`${archdWsHttp()}/api/files/${fileId}/size`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ w, h, workspaceId }),
  })
  if (!res.ok) console.error('[arcdApi] updateFileSize failed', await res.text())
}

export async function apiSetSystemColor(
  workspaceId: string,
  systemId: string,
  color: string | null,
): Promise<DbSystem> {
  const res = await fetch(`${archdWsHttp()}/api/systems/${encodeURIComponent(systemId)}/color`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, color }),
  })
  if (!res.ok) throw new Error(await res.text() || `Unable to update system color (${res.status})`)
  return res.json() as Promise<DbSystem>
}

export async function apiSaveNodePosition(
  nodeId: string,
  x: number,
  y: number,
  workspaceId: string,
  nodeType: 'system' | 'file',
): Promise<void> {
  const path = nodeType === 'system'
    ? `${archdWsHttp()}/api/systems/${nodeId}/position?workspace=${encodeURIComponent(workspaceId)}`
    : `${archdWsHttp()}/api/files/${nodeId}/position`

  const body = nodeType === 'system'
    ? JSON.stringify({ x, y })
    : JSON.stringify({ x, y, workspaceId })

  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
  if (!res.ok) console.error('[arcdApi] saveNodePosition failed', await res.text())
}

/**
 * The recent agent action log. Durable in archd; the renderer keeps a window
 * of it for the visual log and reloads on project open.
 */
export async function apiGetAgentActions(workspaceId: string, limit = 200): Promise<AgentAction[]> {
  const res = await fetch(
    `${archdWsHttp()}/api/agent/actions?workspace=${encodeURIComponent(workspaceId)}&limit=${limit}`,
  )
  if (!res.ok) throw new Error(await res.text() || `Unable to load agent activity (${res.status})`)
  return res.json() as Promise<AgentAction[]>
}

// ─── Investigation Capture ──────────────────────────────────────────────────

export interface InvestigationMeta {
  id: string
  name: string
  commit: string
  branch: string
  createdAt: number
  durationMs: number
  eventCount: number
  /** 'saved' | 'recording' | 'interrupted' */
  status: string
  /** 'agent' | 'human' | 'auto' - who began the recording. */
  origin: string
}

export interface ActiveInvestigation {
  id: string
  name: string
  commit: string
  branch: string
  createdAt: number
  /** How much is already captured, so a window joining late shows the truth. */
  eventCount: number
  status: string
  origin: string
}

export async function apiListInvestigations(workspaceId: string): Promise<{
  investigations: InvestigationMeta[]
  recording: ActiveInvestigation | null
}> {
  const res = await fetch(`${archdWsHttp()}/api/investigation/list?workspace=${encodeURIComponent(workspaceId)}`)
  if (!res.ok) throw new Error(await res.text() || `Unable to load captures (${res.status})`)
  const body = await res.json() as { investigations?: InvestigationMeta[]; recording?: ActiveInvestigation | null }
  return { investigations: body.investigations ?? [], recording: body.recording ?? null }
}

export async function apiGetInvestigation(workspaceId: string, id: string): Promise<unknown> {
  const res = await fetch(`${archdWsHttp()}/api/investigation/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspaceId)}`)
  if (!res.ok) throw new Error(await res.text() || `Unable to open capture (${res.status})`)
  return res.json()
}

export async function apiStartInvestigation(workspaceId: string, name: string): Promise<{ id: string; name: string; commit: string; note?: string }> {
  const res = await fetch(`${archdWsHttp()}/api/investigation/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    // Pressing record is the human path; an agent asking gets 'agent', and a
    // recording Ambio starts by noticing gets 'auto'.
    body: JSON.stringify({ workspaceId, name, origin: 'human' }),
  })
  if (!res.ok) throw new Error(await res.text() || 'Unable to start recording')
  return res.json()
}

export async function apiStopInvestigation(workspaceId: string): Promise<{ id: string; eventCount: number }> {
  const res = await fetch(`${archdWsHttp()}/api/investigation/stop`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId }),
  })
  if (!res.ok) throw new Error(await res.text() || 'Unable to stop recording')
  return res.json()
}

export async function apiDeleteInvestigation(workspaceId: string, id: string): Promise<void> {
  const res = await fetch(`${archdWsHttp()}/api/investigation/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspaceId)}`, {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(await res.text() || 'Unable to delete capture')
}
