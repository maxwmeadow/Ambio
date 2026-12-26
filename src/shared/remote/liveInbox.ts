import type { AgentQuestion, Attention, ConversationSummary } from './changes.ts'
import type { ConversationState } from './projection.ts'
import { standing } from './inbox.ts'
import { remoteWorkItems, turnWork } from '../turnPresentation.ts'
import { currentActivity } from './activity.ts'
import { delegationLive, delegationOrder } from '../teamTasks.ts'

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
  /** Per level above it, then its own: whether that level's line goes on below this row. */
  lines: boolean[]
  /** What its team was handed, in the order to show it. */
  tasks?: Session[]
}

const parentKey = (item: Session) => JSON.stringify([item.hostId, item.workspaceId, item.parentId])
const leadKey = (item: Session) => JSON.stringify([item.hostId, item.workspaceId, item.delegation!.leadId])

/**
 * The tasks each team's lead handed out, and the sessions without them. A
 * task whose lead is not in the list stands on its own there.
 */
export function teamsApart(items: readonly Session[]) {
  const keys = new Set(items.map(sessionKey))
  const teams = new Map<string, Session[]>()
  const own: Session[] = []
  for (const item of items) {
    if (!item.delegation || !keys.has(leadKey(item))) own.push(item)
    // Where a task went on in another conversation, that one is listed.
    else if (!item.delegation.moved) teams.set(leadKey(item), [...(teams.get(leadKey(item)) ?? []), item])
  }
  for (const [key, tasks] of teams) {
    const of = new Map(tasks.map(task => [task.delegation!.id, task]))
    teams.set(key, delegationOrder(tasks.map(taskOf)).map(task => of.get(task.id)!))
  }
  return { own, teams }
}

/** The delegation a task's conversation is, with its name and what it waits on as the list has them. */
export function taskOf(item: Session) {
  return { ...item.delegation!, title: item.title || item.delegation!.title, waiting: item.waiting ?? 0 }
}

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
 * while any of them works. A team's tasks are listed with their lead, never
 * as sessions; one that asks is also under Needs you, where it is answered.
 */
export function homeSections(items: Session[], placement: (item: Session) => Placement | undefined, isFolded: (item: Session) => boolean = () => false) {
  const nesting = new Map<string, Nesting>()
  const listed: Session[] = []
  const { own, teams } = teamsApart(items)
  const tasksOf = (item: Session) => teams.get(sessionKey(item))
  const needs: Session[] = [], working: Session[] = [], pinned: Session[] = [], recent: Session[] = [], archived: Session[] = []
  for (const task of [...teams.values()].flat()) if ((task.waiting ?? 0) > 0) needs.push(task)
  for (const found of own) {
    // Its tasks say for themselves what they need, so the lead stays where its work is.
    const { teamWaiting: _asked, ...alone } = found
    const item: Session = tasksOf(found) ? alone : found
    if (standing(item).tone === 'attention') needs.push(item)
    else if (placement(item) === 'archived') archived.push(item)
    else listed.push(item)
  }
  needs.sort((a, b) => items.findIndex(item => sessionKey(item) === sessionKey(a)) - items.findIndex(item => sessionKey(item) === sessionKey(b)))
  const teamWorks = (item: Session) => !!tasksOf(item)?.some(task => delegationLive(task.delegation!))
  const placed = families(listed).map(family => ({
    family, pinned: placement(family[0].item) === 'pinned', working: family.some(({ item }) => standing(item).tone === 'working' || teamWorks(item)),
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
      const tasks = tasksOf(item)
      const folded = (below.length > 0 || !!tasks) && isFolded(item)
      if (folded) hiddenBelow = depth
      const speaks = folded ? below.reduce((top, next) => urgency(next) > urgency(top) ? next : top, item) : item
      if (depth || below.length || tasks) nesting.set(sessionKey(item), {
        depth, children: below.length, folded, ...(speaks !== item ? { speaks } : {}), ...(tasks ? { tasks } : {}),
        lines: Array.from({ length: depth }, (_, level) => {
          const next = after.find(row => row.depth <= level + 1)
          return next?.depth === level + 1
        }),
      })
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
  return { start: turn.at, label: summary.status === 'running' ? currentActivity(work, turn.rootPath) : undefined }
}
