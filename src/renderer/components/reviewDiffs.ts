import { entryFiles, useHistoryStore } from '../store/historyStore'
import { useGraphStore } from '../store/graphStore'
import { diffTabId, useSourcePreviewStore, type DiffRequest } from '../store/sourcePreviewStore'
import type { ChangedFile, HistoryEntry } from '../../shared/changeHistory'

/** Opening Review Changes' entries as diffs in Code: from the panel, and for an agent asked to show them. */

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function dayLabel(at: number, now = new Date()): string {
  const day = new Date(at)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((start(now) - start(day)) / 86400000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}

/** Who and when, as a person says it. */
export function entryOrigin(entry: HistoryEntry): string {
  if (entry.kind === 'conversation') return [entry.agent, entry.model, entry.turns > 1 ? `${entry.turns} turns` : '', clock(entry.lastAt)].filter(Boolean).join(', ')
  if (entry.kind === 'commit') return `Commit ${entry.id.slice(0, 7)} by ${entry.author}, ${clock(entry.at)}`
  if (!entry.since) return 'Since the repository was created'
  return `Since the last ${entry.afterTurn ? 'agent turn' : 'commit'}, ${dayLabel(entry.since).toLowerCase()} at ${clock(entry.since)}`
}

/** Most diffs one Code choice opens as tabs; the rest wait in the sidebar's list. */
const CODE_TABS = 8

export function diffRequest(entry: HistoryEntry, file: ChangedFile, workspaceId: string): DiffRequest {
  const source = entry.kind === 'working' ? { kind: 'working' as const } : { kind: entry.kind, id: entry.id }
  const fileId = useGraphStore.getState().files.find(item => item.relPath.replace(/\\/g, '/') === file.path)?.id
  return { workspaceId, source, path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status, origin: entryOrigin(entry), ...(fileId ? { fileId } : {}) }
}

/** Open an entry's files as diff tabs in Code, the first one in front. */
export function openCode(entry: HistoryEntry, files: ChangedFile[], workspaceId: string) {
  const preview = useSourcePreviewStore.getState()
  const requests = files.slice(0, CODE_TABS).map(file => diffRequest(entry, file, workspaceId))
  for (const request of requests) preview.openDiff(request)
  if (requests.length) preview.activate(diffTabId(requests[0]))
}


async function entries(workspaceId: string): Promise<HistoryEntry[]> {
  await useHistoryStore.getState().load(workspaceId)
  const { list, error, workspaceId: loaded } = useHistoryStore.getState()
  if (error || !list || loaded !== workspaceId) throw new Error(error ?? 'Ambio could not read the changes.')
  if (!list.git) throw new Error('This project is not a Git repository, so there are no code changes to show.')
  return list.entries
}
const changedFiles = (entry: HistoryEntry): ChangedFile[] => {
  const files = entryFiles(entry, {})
  return Array.isArray(files) ? files : []
}

/** Open what one file changed: by this conversation if it did, else what is not committed, else by whoever changed it last. */
export async function openFileChange(workspaceId: string, path: string, conversationId: string): Promise<string> {
  const all = await entries(workspaceId)
  const rank = (entry: HistoryEntry) => entry.kind === 'conversation' && entry.id === conversationId ? 0 : entry.kind === 'working' ? 1 : 2
  for (const entry of [...all].sort((a, b) => rank(a) - rank(b))) {
    const file = changedFiles(entry).find(item => item.path === path)
    if (!file) continue
    useSourcePreviewStore.getState().openDiff(diffRequest(entry, file, workspaceId))
    return file.path
  }
  throw new Error(`Review Changes has no change to ${path} from this session or since. Use kind file to open the file itself.`)
}

/** Open this conversation's changed files as diffs; with none, Review Changes itself. */
export async function openConversationChanges(workspaceId: string, conversationId: string): Promise<string> {
  const mine = (await entries(workspaceId)).find(entry => entry.kind === 'conversation' && entry.id === conversationId)
  const files = mine ? changedFiles(mine) : []
  if (mine && files.length) {
    openCode(mine, files, workspaceId)
    return files.length === 1 ? `the changes to ${files[0].path}` : `your changes to ${files.length} files${files.length > CODE_TABS ? `, the first ${CODE_TABS} as tabs` : ''}`
  }
  if (!useHistoryStore.getState().open) useHistoryStore.getState().toggle(workspaceId)
  return 'Review Changes; this conversation has no code changes in the checkout Ambio shows'
}
