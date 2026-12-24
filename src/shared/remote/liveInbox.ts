import type { AgentQuestion, Attention, ConversationSummary } from './changes.ts'
import type { ConversationState } from './projection.ts'
import { standing } from './inbox.ts'
import { remoteWorkItems, turnWork } from '../turnPresentation.ts'
import { activityRows } from './activity.ts'

export type Session = ConversationSummary & { hostId: string }
export type Placement = 'pinned' | 'archived'
export const sessionKey = (item: Session) => JSON.stringify([item.hostId, item.workspaceId, item.id])

/** Filing applies to this turn only. A new turn or the end of a running turn resurfaces it. */
export function archiveStamp(item: ConversationSummary) {
  return item.activeTurnId ? 'turn:' + item.activeTurnId : 'ended:' + (item.lastEndedAt ?? item.updatedAt)
}

/** Where a row stands among the sessions that started each other. */
export interface Nesting {
  depth: number
  /** Sessions under it in the same section, folded away or not. */
  children: number
  folded: boolean
  /** The most urgent of the sessions a folded row hides, when it is more urgent than its own. */
  speaks?: Session
}

const parentKey = (item: Session) => JSON.stringify([item.hostId, item.workspaceId, item.parentId])
const urgency = (item: Session) => {
  const { tone } = standing(item)
  return tone === 'failed' ? 3 : tone === 'working' ? 2 : item.unread ? 1 : 0
}

/** Each session followed by those it started, oldest first, as one family per topmost session. */
function families(items: Session[]) {
  const byKey = new Map(items.map(item => [sessionKey(item), item]))
  const children = new Map<string, Session[]>()
  const roots: Session[] = []
  for (const item of items) {
    const seen = new Set([sessionKey(item)])
    let key = item.parentId ? parentKey(item) : ''
    // One that would loop back to itself stands on its own.
    while (key && byKey.has(key) && !seen.has(key)) { seen.add(key); const next = byKey.get(key)!; key = next.parentId ? parentKey(next) : '' }
    if (item.parentId && byKey.has(parentKey(item)) && !seen.has(key)) children.set(parentKey(item), [...(children.get(parentKey(item)) ?? []), item])
    else roots.push(item)
  }
  const under = (item: Session, depth: number): { item: Session; depth: number }[] => [{ item, depth },
    ...(children.get(sessionKey(item)) ?? []).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)).flatMap(child => under(child, depth + 1))]
  return roots.map(root => under(root, 0))
}

/**
 * A question always takes priority, even in an archived conversation. The
 * rest stay under the session that started them, in one section: Working
 * while any of them works.
 */
export function homeSections(items: Session[], placement: (item: Session) => Placement | undefined, isFolded: (item: Session) => boolean = () => false) {
  const nesting = new Map<string, Nesting>()
  const listed: Session[] = []
  const needs: Session[] = [], working: Session[] = [], pinned: Session[] = [], recent: Session[] = [], archived: Session[] = []
  for (const item of items) {
    if (standing(item).tone === 'attention') needs.push(item)
    else if (placement(item) === 'archived') archived.push(item)
    else listed.push(item)
  }
  const placed = families(listed).map(family => ({
    family, pinned: placement(family[0].item) === 'pinned', working: family.some(({ item }) => standing(item).tone === 'working'),
  }))
  for (const { family, working: busy, pinned: kept } of [...placed].sort((a, b) => Number(b.working && b.pinned) - Number(a.working && a.pinned))) {
    const section = busy ? working : kept ? pinned : recent
    let hiddenBelow = Infinity
    family.forEach(({ item, depth }, index) => {
      if (depth > hiddenBelow) return
      hiddenBelow = Infinity
      const after = family.slice(index + 1)
      const end = after.findIndex(row => row.depth <= depth)
      const below = (end < 0 ? after : after.slice(0, end)).map(row => row.item)
      const folded = below.length > 0 && isFolded(item)
      if (folded) hiddenBelow = depth
      const speaks = folded ? below.reduce((top, next) => urgency(next) > urgency(top) ? next : top, item) : item
      if (depth || below.length) nesting.set(sessionKey(item), { depth, children: below.length, folded, ...(speaks !== item ? { speaks } : {}) })
      section.push(item)
    })
  }
  return {
    archived, nesting,
    sections: [
      { key: 'needs', title: 'Needs you', data: needs },
      { key: 'working', title: 'Working', data: working },
      { key: 'pinned', title: 'Pinned', data: pinned },
      { key: 'recent', title: 'Recent', data: recent },
    ].filter(section => section.data.length),
  }
}

/** One tap is a whole answer. Multi-part and multi-select requests need the full form. */
export function singleQuestion(request: Attention): AgentQuestion | undefined {
  const questions = request.questions
  if (request.kind !== 'question' || questions?.length !== 1) return
  const [question] = questions
  if (!question.multiSelect && question.question.trim() && question.question.length <= 2000) return question
}

export function answerRequest(conversationId: string, request: Attention, text: string) {
  const question = singleQuestion(request)
  // Blank leaves it to the agent, which only one that carries on can take.
  if (!question || !text.trim() && !request.pinned || text.length > 10_000 || (request.conversationId && request.conversationId !== conversationId)) return
  return { conversationId, attentionId: request.id, answers: { [question.question]: text } }
}

/** A feed change and a transcript can arrive in either order. Never borrow a previous turn's clock. */
export function liveActivity(summary: ConversationSummary, state?: ConversationState) {
  const turn = state?.turns.at(-1)
  if (!state || state.summary.id !== summary.id || !turn || turn.ended || turn.id !== summary.activeTurnId) return
  const work = turnWork(remoteWorkItems(turn.items), { settling: true })
  const rows = activityRows(work, turn.rootPath, true)
  const active = rows.findLast(row => row.state === 'live' || row.state === 'waiting')
  return { start: turn.at, label: summary.status === 'running' ? active?.label : undefined }
}
