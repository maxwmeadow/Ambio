/**
 * How an agent's turn reads, the same on the desktop and the phone: its
 * steps, how its work is summed up, and how it ended. Both render from these
 * functions, so one turn never says different things in two places. Pure: no
 * DOM, no React, no Node (the phone bundles it).
 */
import { questionAnswers, type QuestionAnswer } from './agentQuestions.ts'
import { isTeamWake, teamWakeTasks } from './agentTeams.ts'
import { isTodoTool } from './agentTodos.ts'
import { activityBeforeAnswer, activityWhileWorking, inputSummary, isGenericTool, isLiveState, isLiveStep, projectPath, statusLabel, STEP_VERBS, toolActivityLabel, toolGroupSummary, toolRow, toolWords, type ActivityBadge } from './agentActivity.ts'
import type { ChatPart } from './agentChat.ts'
import type { DeliveryEvent } from './agentDelivery.ts'
import { resetWords, type AgentFailure } from './agentFailure.ts'
import type { AgentFileTarget } from './agentFileActivity.ts'
import type { ResumeEntry } from './agentResume.ts'
import type { AgentSignInHost } from './agentSignIn.ts'
import type { TurnItem, TurnOutcome } from './remote/changes.ts'

/** One thing an agent said or did, whichever kind of agent it was and wherever it is shown. */
export interface WorkItem {
  key: string
  kind: 'text' | 'thinking' | 'tool' | 'error' | 'sent' | 'compacted'
  text: string
  status?: string
  exitCode?: number | null
  /** What a tool was asked, where it says more than the row. */
  input?: string
  output?: string
  diff?: string
  fileTargets?: AgentFileTarget[]
  signIn?: AgentSignInHost
  failure?: AgentFailure
  runId?: string
  /** What it was asked and answered is not here yet; the phone reads it when the step is opened. */
  cut?: true
  /** Text or reasoning still being streamed. */
  live?: boolean
}

/**
 * What kind of item an event is. A tool call that failed is reported as an
 * error carrying the call's id; it is the failed step it always was, not an
 * error of its own with the step's label shown raw.
 */
export function eventKind(event: Pick<DeliveryEvent, 'kind' | 'id'>): { kind: WorkItem['kind']; failedTool: boolean } {
  const failedTool = event.kind === 'error' && !!event.id
  return { kind: failedTool ? 'tool' : event.kind, failedTool }
}

/** A delivery run's events as work items. */
export const deliveryWorkItems = (events: DeliveryEvent[], offset = 0, runId?: string): WorkItem[] =>
  events.map((event, index) => {
    const { kind, failedTool } = eventKind(event)
    return {
      key: event.id ?? `${event.at}:${offset + index}`, kind, text: event.text,
      status: failedTool ? event.status ?? 'failed' : event.status, exitCode: event.exitCode,
      input: event.input, output: event.output, diff: event.diff, live: event.live,
      fileTargets: event.fileTargets, signIn: event.signIn, failure: event.failure, runId,
    }
  })

/** Ambio chat's message parts as work items. Its to-do list has its own place, beside the client. */
/** A chat tool step's words, as every other agent's steps are written. */
export function chatToolText(tool: string | undefined, target: string | undefined): string {
  const name = tool?.startsWith('ambio_') ? `Ambio · ${tool.slice('ambio_'.length)}` : tool ?? 'Tool'
  return target ? `${name} · ${target}` : name
}

export const chatWorkItems = (parts: ChatPart[]): WorkItem[] => parts.filter(part => !isTodoTool(part.tool)).map(part => {
  if (part.kind !== 'tool') return { key: part.id, kind: part.kind === 'reasoning' ? 'thinking' : 'text', text: part.text, live: part.live }
  // The driver label's own form (`Ambio · tool · target`), which toolRow reads.
  return { key: part.id, kind: 'tool', text: chatToolText(part.tool, part.toolTarget), status: part.state, input: part.input, output: part.text, fileTargets: part.fileTargets }
})

/** A host turn's items, as the phone and the remote protocol carry them, as work items. */
export const remoteWorkItems = (items: TurnItem[]): WorkItem[] => items.map(item => ({
  key: item.id, kind: item.kind, text: item.text,
  ...(item.tool ? { status: item.tool.status, exitCode: item.tool.exitCode, input: item.tool.input, output: item.tool.output, diff: item.tool.diff } : {}),
  ...(item.fileTargets ? { fileTargets: item.fileTargets } : {}),
  ...(item.failure ? { failure: item.failure } : {}),
  ...(item.cut ? { cut: true } : {}),
}))

/** A duration as a person says it: "40s", "3 min", "1 h 5 min". */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

// ─── How a turn ended ────────────────────────────────────────────────────────

export interface TurnEnding {
  /** quiet: nothing went wrong; failed: it could not do the turn; usage: out of usage, not an error. */
  tone: 'quiet' | 'failed' | 'usage'
  text: string
  /** The error item this sentence already says, left out of the work so it is said once. */
  says?: string
}

/**
 * Whether a turn's work folds away when it ends: above its answer, or when it
 * ran out of usage, which one line says in full and which continues as a turn
 * of its own. Any other turn without an answer stays open, to be read.
 */
export const turnFolds = (answered: boolean, ending: TurnEnding | undefined) => answered || ending?.tone === 'usage'

export type NextTurn = 'again' | 'went-on'

/** How the turn after one that ran out of usage went, by the failure it ended in. */
export const nextTurn = (exists: boolean, failure: AgentFailure | undefined): NextTurn | undefined =>
  !exists ? undefined : failure?.class === 'usage_limit' ? 'again' : 'went-on'

/** What a turn that ran out of usage says under its agent's name, and what will happen next. */
export function usageLimitWords(failure: AgentFailure, entry: ResumeEntry | undefined, now = Date.now()): string {
  if (entry?.state === 'gave-up') return 'Out of usage. It has not reset in a day.'
  const reset = entry?.resetAt ?? failure.resetAt
  // Read back later, it is no longer out of usage.
  if (entry?.state !== 'scheduled' && Date.parse(reset ?? '') <= now) return 'Ran out of usage.'
  const when = resetWords(reset)
  const until = when ? `Out of usage until ${when}.` : 'Out of usage.'
  return entry?.state === 'scheduled' ? `${until} ${when ? 'Continues then.' : 'Continues once it resets.'}` : until
}

const sentence = (text: string) => /[.!?)]$/.test(text) ? text : `${text}.`

/**
 * The one sentence under a turn that ended without an answer, or nothing
 * when it answered or is still going. The reason is the failure the run
 * recorded, else the last error the agent reported; `detail` is only what
 * Ambio had to infer itself (a turn it lost track of across a restart).
 */
export function turnEnding({ agent, outcome, answered, failure, items, detail, resume, next }: {
  agent: string
  outcome: TurnOutcome | undefined
  answered: boolean
  failure?: AgentFailure
  items: readonly WorkItem[]
  detail?: string
  resume?: ResumeEntry
  /** What the turn after this one did: `again` ran out of usage too, `went-on` did not. */
  next?: NextTurn
}): TurnEnding | undefined {
  if (answered || !outcome || outcome === 'starting' || outcome === 'running' || outcome === 'stopping') return undefined
  if (outcome === 'stopped') return { tone: 'quiet', text: 'Stopped.' }
  // A turn that only compacted (/compact) has that in its work to say so.
  if (outcome === 'completed' && items.some(item => item.kind === 'compacted')) return undefined
  if (outcome === 'completed') return { tone: 'quiet', text: `${agent} finished without replying.` }
  if (failure?.class === 'usage_limit') {
    // The client's own words for it, printed last, would say it twice. Tried
    // again and still out, only the latest turn says so.
    const last = items.at(-1)
    return { tone: 'usage', text: next === 'again' ? '' : next ? 'Ran out of usage.' : usageLimitWords(failure, resume), ...(last?.kind === 'error' && last.text.trim() ? { says: last.text.trim() } : {}) }
  }
  const lastError = items.findLast(item => item.kind === 'error' && !!item.text.trim())?.text.trim()
  const inferred = outcome === 'unknown' || outcome === 'interrupted' ? detail?.trim() : undefined
  const reason = failure?.message.trim() || lastError || inferred
  const says = lastError && lastError === reason ? lastError : undefined
  const headline = outcome === 'launch-failed' ? `${agent} didn't start.`
    : outcome === 'interrupted' ? `${agent} was cut off before it finished.`
      : outcome === 'unknown' ? `Ambio lost track of ${agent}.`
        : reason ? `${agent} stopped.` : `${agent} stopped without an answer.`
  const fallback = outcome === 'unknown' ? ' Check on your computer before sending this again.' : ''
  return { tone: 'failed', text: reason ? `${headline} ${sentence(reason)}` : headline + fallback, ...(says ? { says } : {}) }
}

// ─── The work ────────────────────────────────────────────────────────────────

const NO_TASKS: ReadonlySet<string> = new Set()

/**
 * The team tasks that came back to their lead during a turn, by the item that
 * brought them. One that came back twice, after a follow-up, is at the last.
 */
export function tasksReturned(items: readonly WorkItem[], teamTasks: ReadonlySet<string>): ReadonlyMap<string, string[]> {
  const at = new Map<string, string>()
  if (teamTasks.size) for (const item of items) {
    if (item.kind === 'sent') for (const id of teamWakeTasks(item.text)) if (teamTasks.has(id)) at.set(id, item.key)
  }
  const returned = new Map<string, string[]>()
  for (const [id, key] of at) returned.set(key, [...returned.get(key) ?? [], id])
  return returned
}

/** A client that prints an error and then reports it says it once: the report. */
function withoutEchoes<T extends WorkItem>(items: T[]): T[] {
  return items.filter((item, index) => {
    const next = items[index + 1]
    return !(item.kind === 'text' && next?.kind === 'error' && next.text.trim() === item.text.trim())
  })
}

/**
 * The work shown above a turn's answer or ending: without the streamed copy
 * of the answer, without the error its ending already says, and, while it may
 * still become the answer, without trailing prose. A compaction stays where it
 * happened, between the steps before and after it, and so does a team task
 * whose results reached its lead mid-turn (`teamTasks`, the ones the view can
 * draw): the item stands for the task's line, never for its words.
 */
export function turnWork<T extends WorkItem>(items: T[], { answer, ending, settling, teamTasks = NO_TASKS }: { answer?: string; ending?: TurnEnding; settling: boolean; teamTasks?: ReadonlySet<string> }): T[] {
  const returned = tasksReturned(items, teamTasks)
  const said = withoutEchoes(items).filter(item => !(item.kind === 'sent' && isTeamWake(item.text) && !returned.has(item.key)) && !(ending?.says && item.kind === 'error' && item.text.trim() === ending.says))
  const work = activityBeforeAnswer(said, answer)
  // What the person answered stays outside the folded work too (answeredInTurn).
  return settling ? activityWhileWorking(work) : work.filter(item => item.kind !== 'sent' || !questionAnswers(item.text))
}

/** Questions the person answered during a turn, each with what the agent said on hearing it. */
export function answeredInTurn(items: readonly WorkItem[], answer?: string): { answer: QuestionAnswer; said?: string }[] {
  return items.flatMap((item, index) => {
    const answers = item.kind === 'sent' ? questionAnswers(item.text) : undefined
    if (!answers) return []
    const after = items.slice(index + 1)
    const next = after.findIndex(later => later.kind === 'sent')
    const said = after.slice(0, next < 0 ? undefined : next).find(later => later.kind === 'text' && later.text.trim())?.text.trim()
    return answers.map((one, at) => ({ answer: one, ...(said && at === answers.length - 1 && said !== answer?.trim() ? { said } : {}) }))
  })
}

/** "Worked for 3 min, 12 steps": a finished turn's folded work. */
export function workSummary(work: readonly WorkItem[], startedAt?: number, lastAt?: number): string {
  const steps = work.filter(item => item.kind === 'tool').length
  const workedFor = startedAt !== undefined && lastAt !== undefined ? elapsed(lastAt - startedAt) : ''
  return [workedFor ? `Worked for ${workedFor}` : 'Work', steps ? `${steps} ${steps === 1 ? 'step' : 'steps'}` : ''].filter(Boolean).join(', ')
}

/** An error the agent reported, as a line: the project's paths shortened, no field separators. */
export const errorLine = (text: string, rootPath?: string) => toolActivityLabel(projectPath(text, rootPath))

/** A group of consecutive steps: its title, its breakdown, and the step under way while it works. */
export function stepGroup(items: WorkItem[], rootPath: string | undefined, working: boolean): { title: string; detail?: string; running?: string } {
  const running = working
    ? items.findLast(item => isLiveStep(item) && statusLabel(item.status ?? '') === 'running') ?? items.findLast(isLiveStep)
    : undefined
  return { ...toolGroupSummary(items), ...(running ? { running: stepLabel(running, rootPath) } : {}) }
}

/** A step on one line of a group, in the words its own row leads with: "Run npm test". */
export function stepLabel(item: WorkItem, rootPath: string | undefined): string {
  const { verb, name } = stepView(item, rootPath, false)
  return `${verb} ${name}`
}

/** Quiet for this long, an agent is no longer simply said to be thinking. */
const LONG_QUIET_MS = 5 * 60_000

/**
 * What an agent at work is doing while no step of its own says so: writing its
 * reply, or thinking, with how long it has been at it. An agent is quiet for
 * minutes on a hard problem, and that must never look like it stopped.
 */
export function betweenSteps(items: readonly WorkItem[], agent: string, quietMs: number, thinkingMs = quietMs): string | undefined {
  if (items.some(item => isLiveStep(item) && (item.kind === 'tool' || !!item.text.trim()))) return undefined
  const last = items.at(-1)
  if (last?.kind === 'text' && last.live) return 'Writing…'
  if (quietMs >= LONG_QUIET_MS) return `Nothing from ${agent} for ${elapsed(quietMs)}. It may still be thinking.`
  const time = thinkingTime(thinkingMs)
  return time ? `Thinking… ${time}` : 'Thinking…'
}

/** How long it has been thinking, once that is worth saying: the same words in a chat and on the map. */
export const thinkingTime = (ms: number): string => ms >= 3000 ? elapsed(ms) : ''

/**
 * When the thinking under way began: with the last thing the agent finished or
 * said, else with its first sign of life. More thinking does not start it over.
 */
export function thinkingSince(events: ReadonlyArray<{ kind: string; at: number }>): number | undefined {
  const others = events.filter(event => event.kind !== 'thinking')
  return others.length ? Math.max(...others.map(event => event.at)) : events[0]?.at
}

/** Ambio chat's parts as `thinkingSince` reads them. */
export const chatPartTimes = (parts: readonly ChatPart[]) => parts.flatMap(part => part.at ? [{ kind: part.kind === 'reasoning' ? 'thinking' : part.kind, at: part.at }] : [])

/** The same moment for work that carries no times: it is whenever this last changed. */
export function thinkingMark(items: readonly WorkItem[]): string {
  const others = items.filter(item => item.kind !== 'thinking'), last = others.at(-1)
  return `${items.length > 0}:${others.length}:${others.filter(isLiveStep).length}:${last?.key}:${last?.status}:${last?.text.length}`
}

// ─── One step ────────────────────────────────────────────────────────────────

/** What a call still being written is for, when only its tool is known: "Run a command". */
const COMPOSING: Partial<Record<ActivityBadge, string>> = { Run: 'a command', Edit: 'a file', Read: 'a file', Agent: 'a task' }
const FILE_STEPS = new Set(['Read', 'Edit', 'List'])
const FILE_STEP_VERBS = { read: 'Read', write: 'Write', edit: 'Edit', add: 'Add', delete: 'Remove' }

/** A path's last part and the folder before it, or nothing when it is not a path. */
function splitPath(path: string): { name: string; folder: string } | undefined {
  // A command ("sed -n 1,5p src/a.ts") is not a path.
  if (/\s-\w/.test(path)) return undefined
  const match = /^(.*[\\/])([^\\/]+)$/.exec(path.trim())
  if (!match || /\s/.test(match[2]) && !/\.\w+$/.test(match[2])) return undefined
  return { name: match[2], folder: match[1].replace(/[\\/]+$/, '') || match[1] }
}

/** A name without its leading verb ("Edit a.ts" under Edit reads "a.ts"), unless that is all it is. */
function withoutVerb(name: string, verb: string): string {
  const match = /^(\S+)\s+(\S.*)$/.exec(name)
  return match && match[1].toLowerCase().startsWith(verb.toLowerCase()) ? match[2] : name
}

/** Duplicate parts of a row: agy names the same file twice, once relative and once absolute. */
function sameFile(a: string, b: string): boolean {
  const last = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).pop()?.toLowerCase() ?? ''
  return /\./.test(last(a)) && last(a) === last(b)
}

export interface StepView {
  /** The word it leads with, for what it did: Read, Edit, Run… */
  verb: string
  /** What kind of step, for its colour: read, edit, run, search, web, agent, ambio, tool. */
  badge: string
  /** The subagent that did it, when one did. */
  subagent?: string
  /** What it acted on, said once: a file by its name. */
  name: string
  /** The whole of what `name` shortens, when it does. */
  fullName?: string
  /** Where, or more about it: a file's folder, an Ambio call's subject. */
  about: string
  /** Nothing when it finished; running, waiting, interrupted, declined, failed, "failed, exit 2". */
  state: string
  failed: boolean
  live: boolean
  /** What opens in place: what it was asked, what it changed, what came back. */
  details: { label: string; text: string }[]
}

/** What an agent asked with `screen` op `ask`, from the call's input. */
function askedOf(input: string | undefined): string | undefined {
  try {
    const { op, question, withdraw } = JSON.parse(input ?? '') as { op?: unknown; question?: unknown; withdraw?: unknown }
    return op === 'ask' && withdraw !== true && typeof question === 'string' ? question : undefined
  } catch { return undefined }
}

/**
 * One step: the word for what it did, then what it acted on, said once.
 * Nothing is said for a step that finished; one still going says so, and one
 * that failed says how. A step left running in a turn that ended was cut off.
 */
export function stepView(item: WorkItem, rootPath: string | undefined, working: boolean): StepView {
  const tool = toolRow(item.text, rootPath)
  const asked = tool.badge === 'Ambio' && tool.tool === 'screen' ? askedOf(item.input) : undefined
  const status = item.status ? statusLabel(item.status) : undefined
  // Drivers join a row's parts with a separator; each part is its own piece here.
  const parts = [tool.tool, ...(tool.target ? tool.target.split(' · ') : [])].map(part => part.trim()).filter(Boolean)
  const said = parts.filter((part, index) => !parts.slice(0, index).some(earlier => earlier === part || sameFile(earlier, part)))
  // "Bash", "Read", "Shell" only repeat the step's word; their target says what it did.
  const fileOperation = item.fileTargets?.[0]?.operation
  const verb = fileOperation ? FILE_STEP_VERBS[fileOperation] : STEP_VERBS[tool.badge]
  const named = (tool.badge === 'Ambio' ? [toolWords(tool.tool), ...said.slice(1)]
    : said.length > 1 && isGenericTool(said[0]) ? said.slice(1) : said)
    // "Edit fixture.txt", "Reading src/app.ts": the leading word is the step's own.
    .map((part, index) => index === 0 && tool.badge !== 'Ambio' && tool.badge !== 'Tool' ? withoutVerb(part, verb) : part)
  // A file is named by its name; the folder it is in follows, quieter, so a
  // narrow screen still shows which file it was.
  const file = named.length === 1 && FILE_STEPS.has(tool.badge) ? splitPath(named[0]) : undefined
  const structuredPath = item.fileTargets?.length === 1 ? projectPath(item.fileTargets[0].path, rootPath) : undefined
  const structuredFile = structuredPath ? splitPath(structuredPath) : undefined
  // Its command or file is not known until the agent has written the call.
  const composing = status === 'being written' && said.length === 1 && isGenericTool(said[0]) ? COMPOSING[tool.badge] : undefined
  const name = composing ? composing : asked ? 'Asked you' : structuredFile?.name ?? structuredPath ?? file?.name ?? named[0] ?? tool.tool
  const about = asked ? asked : structuredFile?.folder ?? (structuredPath ? '' : file ? file.folder : named.length > 1 ? named.slice(1).join(', ') : tool.badge === 'Ambio' ? inputSummary(item.input) : '')
  const failed = status === 'failed' || status === 'declined' || status === 'error' || (item.exitCode != null && item.exitCode !== 0)
  const state = failed ? (item.exitCode != null && item.exitCode !== 0 ? `failed, exit ${item.exitCode}` : status === 'declined' ? 'declined' : 'failed')
    : isLiveState(status) ? working ? status! : 'interrupted' : ''
  return {
    verb, badge: fileOperation ? fileOperation === 'read' ? 'read' : 'edit' : tool.badge.toLowerCase(),
    ...(tool.subagent !== undefined ? { subagent: tool.subagent || 'Subagent' } : {}),
    name, ...(file ? { fullName: named[0] } : {}), about, state, failed,
    live: isLiveState(state),
    details: [
      { label: 'Asked', text: item.input ?? '' },
      { label: 'Changes', text: item.diff ?? '' },
      { label: failed ? 'Error' : 'Answer', text: item.output ?? '' },
    ].filter(section => section.text),
  }
}
