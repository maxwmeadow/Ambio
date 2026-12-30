/**
 * What just happened in the conversations that a person away from them should
 * hear: a turn that ended, a request that waits. The phones' notifications
 * (alerts.ts) and the desktop's news of its other projects read it here, so
 * both count the same things as news.
 */
import { endedAlert, type AlertEvent } from '../../src/shared/remote/alerts.ts'
import type { CommittedChange } from '../../src/shared/remote/changes.ts'
import type { HostStore } from '../store/hostStore.ts'

/** Only what just happened: a replay, or a run read back later, is no news. */
const FRESH_MS = 2 * 60_000
/** How long news of an ended turn waits to be told. A request waits as long as it is open. */
const KEEP_MS = 10 * 60_000
/** Long enough for several at once to become one, and for an answer at the computer to come first. */
const SETTLE_MS = 1500
const PENDING_MAX = 200

type Pending = Pick<AlertEvent, 'kind' | 'answer' | 'failure'> & { conversation: string; id: string; at: number }
export type NewsEvent = Pending & AlertEvent

export interface NewsSources {
  store: Pick<HostStore, 'summary' | 'openAttention'>
  /** A team's task or a session an agent started: whoever started it hears when it ends, not the person. */
  delegated: (workspaceId: string, conversationId: string) => boolean
  now?: () => number
  /** What changed has settled: `current` says what of it still holds. */
  settled: () => void
}

/** Whether a request waits on the person, as opposed to telling them something. */
export const asksPerson = (attention: { kind: string }) => attention.kind === 'permission' || attention.kind === 'question'

export class ConversationNews {
  private readonly sources: NewsSources
  private readonly now: () => number
  private pending: Pending[] = []
  private timer?: ReturnType<typeof setTimeout>

  constructor(sources: NewsSources) {
    this.sources = sources
    this.now = sources.now ?? Date.now
  }

  get waiting() { return this.pending.length > 0 }
  get settling() { return !!this.timer }

  changed(conversation: string, changes: CommittedChange[]) {
    const now = this.now()
    for (const { change } of changes) {
      if (change.kind === 'attention.opened') {
        const { attention } = change
        if (asksPerson(attention) && now - attention.askedAt < FRESH_MS)
          this.pending.push({ kind: 'waiting', conversation, id: attention.id, at: attention.askedAt })
      } else if (change.kind === 'turn.ended') {
        const kind = endedAlert(change.outcome)
        if (kind && now - change.at < FRESH_MS) this.pending.push({ kind, conversation, id: change.turnId, at: change.at, ...(change.answer ? { answer: change.answer } : {}), ...(change.failure ? { failure: change.failure } : {}) })
      }
    }
    if (this.pending.length > PENDING_MAX) this.pending = this.pending.slice(-PENDING_MAX)
    if (this.pending.length) this.settle()
  }

  /** Has `settled` called once things are quiet, with news or without. */
  settle() {
    this.timer ??= setTimeout(() => { this.timer = undefined; this.sources.settled() }, SETTLE_MS).unref()
  }

  /** What still holds: what was answered, or carried on into another turn, is no longer news. The rest is forgotten. */
  current(): NewsEvent[] {
    const now = this.now()
    const current = this.pending.flatMap((item): NewsEvent[] => {
      const summary = this.sources.store.summary(item.conversation)
      if (!summary) return []
      if (item.kind === 'waiting') {
        const request = this.sources.store.openAttention(item.conversation).find(entry => entry.id === item.id)
        return request ? [{ ...item, summary, request }] : []
      }
      return summary.status === 'idle' && now - item.at < KEEP_MS && !this.sources.delegated(summary.workspaceId, summary.id) ? [{ ...item, summary }] : []
    })
    const kept = new Set(current.map(item => item.id))
    this.pending = this.pending.filter(item => kept.has(item.id))
    return current
  }

  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = []
  }

  /** It has been told. */
  told() { this.pending = [] }
}
