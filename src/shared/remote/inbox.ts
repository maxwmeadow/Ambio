/**
 * The inbox: every conversation a client may see, in the three places the
 * plan names (docs/REMOTE_AND_MOBILE_PLAN.md §9.3): what needs the person,
 * what is working, and the rest. Shared, so every client sorts and words a
 * conversation the same way.
 */
import type { ConversationSummary } from './changes.ts'

export type Standing = { tone: 'attention' | 'working' | 'quiet' | 'failed'; label: string }

/** How a conversation stands, in a word or two. */
export function standing(summary: ConversationSummary): Standing {
  const waiting = summary.waiting ?? 0
  if (waiting > 0) return { tone: 'attention', label: waiting === 1 ? 'Needs you' : `${waiting} requests` }
  // A team's task asks: the lead says so, and the task itself is the one under Needs you.
  const tasks = summary.teamWaiting ?? 0
  if (tasks > 0) return { tone: 'attention', label: tasks === 1 ? 'A task needs you' : `Tasks need you (${tasks})` }
  switch (summary.status) {
    case 'starting': return { tone: 'working', label: 'Starting' }
    case 'running': return { tone: 'working', label: 'Working' }
    case 'stopping': return { tone: 'working', label: 'Stopping' }
    case 'idle': break
  }
  switch (summary.lastOutcome) {
    case 'completed': return { tone: 'quiet', label: 'Finished' }
    case 'stopped': return { tone: 'quiet', label: 'Stopped' }
    case 'failed': return { tone: 'failed', label: 'Failed' }
    case 'launch-failed': return { tone: 'failed', label: "Didn't start" }
    case 'interrupted': return { tone: 'failed', label: 'Cut off' }
    case 'unknown': return { tone: 'failed', label: 'Check on your computer' }
    default: return { tone: 'quiet', label: '' }
  }
}

export interface InboxSection {
  /** 'needs-you', or the project's id. */
  key: string
  title: string
  /** The project, for a project's section: new conversations start there. */
  workspaceId?: string
  conversations: ConversationSummary[]
}

/**
 * Home's sections, as coding agents' apps group them: what waits on the
 * person first, from any of the supplied projects, then each supplied project
 * (even with nothing in it yet), newest first.
 */
export function inboxSections(conversations: readonly ConversationSummary[], projects: readonly { id: string; name: string }[]): InboxSection[] {
  const newest = (a: ConversationSummary, b: ConversationSummary) => b.updatedAt - a.updatedAt
  const visible = new Set(projects.map(project => project.id))
  const needs = conversations.filter(item => visible.has(item.workspaceId) && (item.waiting ?? 0) > 0).sort(newest)
  const rest = conversations.filter(item => !(item.waiting ?? 0))
  return [
    ...(needs.length ? [{ key: 'needs-you', title: 'Needs you', conversations: needs }] : []),
    ...projects.map(project => ({ key: project.id, title: project.name, workspaceId: project.id, conversations: rest.filter(item => item.workspaceId === project.id).sort(newest) })),
  ]
}

/** When something happened, as a person says it: "just now", "5 min ago", "Yesterday", "Mon", "Nov 12". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  const then = new Date(at)
  const today = new Date(now)
  if (then.toDateString() === today.toDateString()) return `${hours} h ago`
  const yesterday = new Date(now)
  yesterday.setDate(today.getDate() - 1)
  if (then.toDateString() === yesterday.toDateString()) return 'Yesterday'
  if (now - at < 6 * 24 * 3600_000) return then.toLocaleDateString(undefined, { weekday: 'short' })
  return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(then.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })
}
