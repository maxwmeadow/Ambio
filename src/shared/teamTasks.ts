/**
 * A team's delegations as the person follows them, the same on the desktop
 * and the phone (docs/AGENT_TEAMS_PLAN.md §8): where each one sits in the
 * lead's chat, the one line that counts them in Sessions, and their order.
 * Pure: no DOM, no Node (the phone bundles it).
 */
import type { TeamTaskState } from './agentTeams.ts'

/** What either app knows of a delegation: enough for a line in the chat or in Sessions. */
export interface Delegation {
  id: string
  title: string
  /** The role's name. */
  role: string
  /** The client doing it, or the last that did. */
  client?: string
  state: TeamTaskState
  /** Requests waiting on the person in its conversation. */
  waiting?: number
  /** When the lead handed it out. Absent from a computer on an older Ambio. */
  createdAt?: number
  endedAt?: number
}

/** Still under way, whether working or waiting for a reset. */
export const delegationLive = (task: Pick<Delegation, 'state'>) => task.state === 'starting' || task.state === 'working' || task.state === 'waiting-reset'

/** What a delegation's line shows. A request to the person comes before anything its agent does. */
export type DelegationMark = 'needs-you' | 'working' | 'out-of-usage' | 'done' | 'failed' | 'stopped'

export function delegationMark(task: Pick<Delegation, 'state' | 'waiting'>): DelegationMark {
  if (delegationLive(task) && (task.waiting ?? 0) > 0) return 'needs-you'
  if (task.state === 'waiting-reset') return 'out-of-usage'
  return task.state === 'starting' ? 'working' : task.state
}

/** How long it has run, or took: "45s", "8 min", "1 h 5 min"; `short` for a narrow row: "8m", "1h 5m". */
export function delegationTime(task: Pick<Delegation, 'createdAt' | 'endedAt' | 'state'>, now: number, short = false): string {
  if (task.createdAt === undefined) return ''
  const end = delegationLive(task) ? now : task.endedAt
  if (end === undefined) return ''
  const seconds = Math.max(0, Math.floor((end - task.createdAt) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60), rest = minutes % 60
  if (!hours) return short ? `${minutes}m` : `${minutes} min`
  return short ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${hours} h${rest ? ` ${rest} min` : ''}`
}

const MARK_WORDS: Partial<Record<DelegationMark, string>> = { 'needs-you': 'Needs you', 'out-of-usage': 'Out of usage', failed: 'Failed', stopped: 'Stopped' }

/** The end of its line: words for what the person should know, else its time. */
export function delegationWords(task: Delegation, now: number, short = false): string {
  const mark = delegationMark(task)
  return MARK_WORDS[mark] ?? (task.state === 'starting' ? 'Starting' : delegationTime(task, now, short))
}

/** The whole state in words, for someone who cannot see the mark. */
export function delegationSentence(task: Delegation, now: number): string {
  const mark = delegationMark(task), time = delegationTime(task, now)
  if (task.state === 'starting' && mark === 'working') return 'Starting'
  if (mark === 'working') return time ? `Working for ${time}` : 'Working'
  if (mark === 'done') return time ? `Done in ${time}` : 'Done'
  return MARK_WORDS[mark]!
}

/** The one line under a lead in Sessions: what most needs saying about its team. */
export function teamLine(tasks: readonly Pick<Delegation, 'state' | 'waiting'>[]): { text: string; needsYou: boolean } {
  const count = (mark: DelegationMark) => tasks.filter(task => delegationMark(task) === mark).length
  const needs = count('needs-you'), working = count('working'), out = count('out-of-usage'), all = tasks.length
  const noun = (amount: number) => amount === 1 ? 'team task' : 'team tasks'
  if (needs) return { text: `${needs} ${noun(needs)} ${needs === 1 ? 'needs' : 'need'} you`, needsYou: true }
  const some = (amount: number, how: string) => all === 1 ? `1 team task ${how}` : `${amount} of ${all} team tasks ${how}`
  return { text: working ? some(working, 'working') : out ? some(out, 'out of usage') : `${all} ${noun(all)}`, needsYou: false }
}

const ORDER: readonly DelegationMark[] = ['needs-you', 'working', 'out-of-usage']

/** Unfolded in Sessions: what needs the person, what works, what waits, then the newest finished. */
export function delegationOrder<T extends Delegation>(tasks: readonly T[]): T[] {
  const rank = (task: T) => { const at = ORDER.indexOf(delegationMark(task)); return at < 0 ? ORDER.length : at }
  const newest = (task: T) => (delegationLive(task) ? task.createdAt : task.endedAt) ?? 0
  return [...tasks].sort((a, b) => rank(a) - rank(b) || newest(b) - newest(a))
}

/** How many finished tasks a list shows before the person asks for more, and how many each press adds. */
export const TASK_PAGE = 10

/**
 * The tasks a long list shows, of those in `delegationOrder`: the first
 * `limit`, and past it the ones that need the person and the one that is open.
 */
export function delegationPage<T extends Pick<Delegation, 'state' | 'waiting'>>(ordered: readonly T[], limit: number, open: (task: T) => boolean = () => false): { shown: T[]; more: number } {
  const shown = ordered.filter((task, index) => index < limit || delegationMark(task) === 'needs-you' || open(task))
  return { shown, more: ordered.length - shown.length }
}

/** The button under a list that shows only some. */
export const moreTasksLabel = (more: number) => more <= TASK_PAGE ? `Show ${more} more` : `Show ${TASK_PAGE} more of ${more}`

/**
 * The delegations each of the lead's turns handed out, in order. One handed
 * out before the first turn shown belongs to messages not loaded yet, and
 * comes with them; without `earlier` messages it goes with the first. One that
 * came back while its own turn still ran (`returned`) is in that turn's work,
 * where it finished, and not said again after it.
 */
export function delegationsByTurn<T extends { id: string; createdAt?: number }>(tasks: readonly T[], turns: readonly { at?: number; returned?: ReadonlySet<string> }[], earlier = false): T[][] {
  const places = turns.map((): T[] => [])
  for (const task of [...tasks].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))) {
    // A computer that does not say when is an older one: its tasks go with the last turn, as they did.
    const turn = task.createdAt === undefined ? turns.length - 1 : turns.findLastIndex(item => item.at !== undefined && item.at <= task.createdAt!)
    if (turn < 0 && earlier) continue
    const place = Math.max(0, turn)
    if (!turns[place]?.returned?.has(task.id)) places[place]?.push(task)
  }
  return places
}

// ─── What the lead wrote, apart from what Ambio put around it ────────────────

const OPEN = '<ambio-task'
const CLOSE = '</ambio-task>\n\n'
const attribute = (value: string) => value.replace(/["<>&\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()

/** What a message to a delegation's agent is: the brief, a backup taking over, or a later word from the lead. */
export interface LeadMessage {
  /** What the lead wrote. */
  text: string
  /** Set when another agent took over: who stopped, and why. */
  tookOver?: string
}

/** A message to a delegation's agent: Ambio's instructions, then the lead's own words. */
export function leadMessage(instructions: string, text: string, tookOver?: string): string {
  return `${OPEN}${tookOver ? ` took-over="${attribute(tookOver)}"` : ''}>\n${instructions}\n${CLOSE}${text}`
}

const OLD_BRIEF = 'You are doing one task for the lead of an Ambio team ("'
const OLD_BACKUP = 'You are continuing a task another agent started for the lead of an Ambio team, as its '

/** The lead's words in a message to a delegation's agent; undefined for any other message. */
export function readLeadMessage(message: string): LeadMessage | undefined {
  const head = message.match(/^<ambio-task(?: took-over="([^"]*)")?>\n/)
  const end = head ? message.indexOf(CLOSE) : -1
  if (head && end >= 0) return { text: message.slice(end + CLOSE.length), ...(head[1] ? { tookOver: head[1] } : {}) }
  // Conversations from before the marker, by the wording Ambio used then.
  if (message.startsWith(OLD_BRIEF)) {
    const [, ...parts] = message.split('\n\n')
    if (parts[0]?.startsWith('Role message:\n') && parts.length > 1) parts.shift()
    if (parts.length > 1 && parts.at(-1)!.startsWith('The plan is on Ambio sheet ')) parts.pop()
    return { text: parts.join('\n\n') }
  }
  if (message.startsWith(OLD_BACKUP)) {
    const brief = message.split('\n\nThe task:\n')[1]?.split(/\n\n(?:The plan is on Ambio sheet |When you are done, end with a short report: )/)[0]
    const how = message.match(/\. (.+?) worked on it first; it (.+?)\.(?:\n|$)/)
    return { text: brief ?? '', tookOver: how ? `${how[1]} ${how[2]}` : 'Another agent stopped' }
  }
  return undefined
}
