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
  key: 'needs-you' | 'working' | 'recent'
  title: string
  conversations: ConversationSummary[]
}

/** The sections, newest first within each; empty sections are left out. */
export function inboxSections(conversations: readonly ConversationSummary[]): InboxSection[] {
  const newest = (a: ConversationSummary, b: ConversationSummary) => b.updatedAt - a.updatedAt
  const needs = conversations.filter(item => (item.waiting ?? 0) > 0).sort(newest)
  const working = conversations.filter(item => !(item.waiting ?? 0) && item.status !== 'idle').sort(newest)
  const recent = conversations.filter(item => !(item.waiting ?? 0) && item.status === 'idle').sort(newest)
  const sections: InboxSection[] = [
    { key: 'needs-you', title: 'Needs you', conversations: needs },
    { key: 'working', title: 'Working', conversations: working },
    { key: 'recent', title: 'Recent', conversations: recent },
  ]
  return sections.filter(section => section.conversations.length > 0)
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
