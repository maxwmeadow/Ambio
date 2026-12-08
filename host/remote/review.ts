/**
 * A conversation's review for remote clients (docs/REMOTE_AND_MOBILE_PLAN.md
 * §5.3): its net change from the desktop's change history, and the map's
 * account of the same span of time from archd, the two halves Review Changes
 * shows. Only what a client shows leaves the computer.
 */
import { entryWindow, type HistoryConversation, type HistoryFileVersions } from '../../src/shared/changeHistory.ts'
import { lineDiff } from '../../src/shared/lineDiff.ts'
import type { ReviewFileDiff, ReviewView } from '../../src/shared/remote/review.ts'
import type { DeltaSummary } from '../../src/shared/types.ts'
import type { ArchdCall } from '../engines/deliveryEngine.ts'

/** The desktop's change history, as much of it as a review needs. */
export interface ReviewHistory {
  conversation(workspaceId: string, conversationId: string): Promise<HistoryConversation | undefined>
  versions(workspaceId: string, conversationId: string, path: string, previousPath?: string): Promise<HistoryFileVersions>
}

/** Lines of diff sent for one file; past it the rest is on the computer. */
const MAX_DIFF_LINES = 3000

export async function readReview(history: ReviewHistory, archd: ArchdCall | undefined, workspaceId: string, conversationId: string, turnIds: ReadonlySet<string>, now = Date.now()): Promise<ReviewView> {
  const entry = await history.conversation(workspaceId, conversationId)
  if (!entry) return { recorded: false, ownCheckout: false, running: false, files: [], claims: [], notes: [] }
  const view: ReviewView = {
    recorded: !!entry.before,
    ownCheckout: !!entry.ownCheckout,
    running: entry.outcome === 'running',
    files: entry.files.map(file => ({
      path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status,
      additions: file.additions, deletions: file.deletions, ...(file.binary ? { binary: true } : {}),
    })),
    claims: [],
    notes: [],
  }
  if (!archd) return { ...view, mapUnavailable: true }
  try {
    const window = { id: entry.id, ...entryWindow(entry, now) }
    const answer = await archd('/api/history/map', { method: 'POST', body: JSON.stringify({ workspaceId, path: entry.rootPath, windows: [window] }) })
    if (answer.status !== 200) return { ...view, mapUnavailable: true }
    const map = (answer.body?.windows as Record<string, DeltaSummary> | undefined)?.[entry.id]
    if (!map) return view
    view.claims = (map.claims ?? []).filter(claim => !claim.internal).sort((a, b) => b.score - a.score).map(claim => ({
      id: claim.id, title: claim.title, subtitle: claim.subtitle, createsCycle: !!claim.createsCycle,
      evidence: (claim.evidence ?? []).map(item => ({ label: item.label, ...(item.detail ? { detail: item.detail } : {}) })),
    }))
    // The account of this conversation's turns; a session that names no turn overlapped in time and is kept.
    view.notes = (map.sessions ?? []).filter(session => !session.messageId || turnIds.has(session.messageId)).map(session => ({
      ...(session.agent ? { agent: session.agent } : {}), goal: session.goal, ...(session.summary ? { summary: session.summary } : {}),
      notes: (session.notes ?? []).map(note => note.text),
    }))
    return view
  } catch {
    return { ...view, mapUnavailable: true }
  }
}

export async function readReviewFile(history: ReviewHistory, workspaceId: string, conversationId: string, path: string, previousPath?: string): Promise<ReviewFileDiff> {
  const versions = await history.versions(workspaceId, conversationId, path, previousPath)
  if (versions.binary) return { path, binary: true }
  if (versions.tooLarge) return { path, tooLarge: true }
  const diff = lineDiff(versions.before, versions.after)
  let left = MAX_DIFF_LINES
  const hunks = []
  for (const hunk of diff.hunks) {
    if (left <= 0) break
    hunks.push(hunk.lines.length <= left ? hunk : { lines: hunk.lines.slice(0, left) })
    left -= hunk.lines.length
  }
  return { path, diff: { ...diff, hunks }, ...(left < 0 || hunks.length < diff.hunks.length ? { truncated: true } : {}) }
}
