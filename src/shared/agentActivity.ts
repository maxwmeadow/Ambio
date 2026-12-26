import { questionAnswers } from './agentQuestions.ts'
import type { AgentFileTarget } from './agentFileActivity.ts'

/**
 * How an agent's activity row reads, the same for every agent and every place
 * that shows one (a conversation's turn, setup's mapping log). Agents name
 * their tools differently (Claude Code's `Bash`, Codex's `Shell`, an ACP
 * agent's own titles), and drivers label a row `Tool · target`, with
 * `Ambio · tool · target` for Ambio's own tools and a `Subagent · …` prefix for
 * work a subagent did (Codex adds the subagent's name after it).
 */

export type ActivityBadge = 'Ambio' | 'Read' | 'List' | 'Search' | 'Run' | 'Edit' | 'Web' | 'Agent' | 'Tool'

export interface ToolRow {
  badge: ActivityBadge
  /** The tool as the agent named it. */
  tool: string
  /** What it acted on, with the project's own paths shortened. */
  target: string
  /** The subagent that did it: its name, or '' when the agent gave none. */
  subagent?: string
}

/** Each agent's tool names, by what the tool does. */
const BADGES: Array<[ActivityBadge, RegExp]> = [
  ['Run', /^(bash|powershell|shell|run|exec|execute|terminal|command|cmd|killshell|bashoutput)\b/i],
  ['Edit', /^(edit|multiedit|write|notebookedit|apply_patch|patch|create|delete|move)\b/i],
  // Antigravity titles a file it reads "File <path>".
  ['Read', /^(read|view|notebookread|open|cat|file)\b/i],
  ['Search', /^(grep|glob|search|find|websearch|toolsearch)\b/i],
  ['List', /^(ls|list|dir)\b/i],
  ['Web', /^(webfetch|fetch|browse)\b/i],
  // Claude Code's Task/Agent; Codex's collaboration tools (spawn_agent, send_input, wait…).
  ['Agent', /^(task|[a-z_]*agent|send_input|wait)\b/i],
]

function badgeFor(tool: string): ActivityBadge {
  for (const [badge, pattern] of BADGES) if (pattern.test(tool.trim())) return badge
  // ACP agents title a call in words ("Reading src/app.ts", "Run tests").
  const lower = tool.toLowerCase()
  if (/\b(read|view)/.test(lower)) return 'Read'
  if (/\b(search|grep|find)/.test(lower)) return 'Search'
  if (/\b(list|director)/.test(lower)) return 'List'
  if (/\b(run|command|shell|exec)\b/.test(lower)) return 'Run'
  if (/\b(edit|writ|patch)/.test(lower)) return 'Edit'
  return 'Tool'
}

const KNOWN_TOOL = (part: string) => BADGES.some(([, pattern]) => pattern.test(part.trim()))

/** Whether a tool's own name only says its kind (Bash, Shell, Read, Grep…), so its target says the rest. */
export function isGenericTool(tool: string): boolean {
  return /^\S+$/.test(tool.trim()) && KNOWN_TOOL(tool)
}

/** The word a step leads with, by what its tool does. */
export const STEP_VERBS: Record<ActivityBadge, string> = {
  Ambio: 'Ambio', Read: 'Read', List: 'List', Search: 'Search', Run: 'Run', Edit: 'Edit', Web: 'Fetch', Agent: 'Agent', Tool: 'Tool',
}

/**
 * What an Ambio call was about, from its arguments, when its row names no
 * target: `{"op":"overview"}` reads "overview".
 */
export function inputSummary(input: string | undefined): string {
  if (!input) return ''
  let value: unknown
  try { value = JSON.parse(input) } catch { return '' }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const record = value as Record<string, unknown>
  const leading = ['op', 'scope', 'action', 'kind', 'name', 'query', 'path', 'target', 'sheet', 'title']
  const said = [...leading.filter(key => key in record), ...Object.keys(record).filter(key => !leading.includes(key))]
    .map(key => record[key]).filter((item): item is string | number => (typeof item === 'string' && !!item.trim() && item.length <= 80) || typeof item === 'number')
  return said.slice(0, 2).map(String).join(', ')
}

/**
 * A path inside the project as it is written in the project (`src/app.ts`),
 * whichever slashes the agent used; anything else is left as it is.
 */
export function projectPath(text: string, rootPath?: string): string {
  if (!rootPath) return text
  const root = rootPath.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!root) return text
  const escaped = root.replace(/[.*+?^${}()|[\]]/g, '\\$&').replace(/\//g, '[\\\\/]')
  // Windows paths compare without case; a POSIX root keeps it.
  return text.replace(new RegExp(`${escaped}[\\\\/]([^\\s'"\`]*)`, /^[a-z]:/i.test(root) ? 'gi' : 'g'), (_match, rest: string) => rest.replace(/\\/g, '/') || '.')
}

/**
 * An MCP tool as agents name it outside Ambio's own label: Antigravity's
 * `mcp_ambio_get_inbox` (titled `Run mcp_ambio_get_inbox`), Claude Code's
 * `mcp__ambio__get_inbox`. The server and the tool.
 */
const MCP_NAME = /^(?:run\s+)?mcp__?([a-z0-9-]+?)__?([a-z0-9_]+)$/i

/** A tool's own name as words: `get_architecture` reads "Get architecture". */
export function toolWords(tool: string): string {
  if (!/^[a-z0-9]+(_[a-z0-9]+)+$/i.test(tool)) return tool
  const words = tool.replace(/_/g, ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A tool row's parts: badge, tool name, target and the subagent, if any. */
export function toolRow(text: string, rootPath?: string): ToolRow {
  let parts = projectPath(text, rootPath).split(' · ')
  let subagent: string | undefined
  if (parts[0] === 'Subagent' && parts.length > 1) {
    parts = parts.slice(1)
    // Codex names the subagent before the tool ("nickname · role", so up to
    // the first part that is a tool); Claude Code does not.
    const tool = parts.findIndex(part => KNOWN_TOOL(part) || part === 'Ambio')
    const named = tool >= 0 ? tool : parts.length > 1 ? 1 : 0
    subagent = parts.slice(0, named).join(', ')
    parts = parts.slice(named)
  }
  if (parts[0] === 'Ambio' && parts.length > 1) return { badge: 'Ambio', tool: parts[1], target: parts.slice(2).join(' · '), ...(subagent !== undefined ? { subagent } : {}) }
  const mcp = MCP_NAME.exec((parts[0] ?? '').trim())
  if (mcp) return { badge: mcp[1].toLowerCase() === 'ambio' ? 'Ambio' : 'Tool', tool: mcp[1].toLowerCase() === 'ambio' ? mcp[2] : `${mcp[1]} ${mcp[2]}`, target: parts.slice(1).join(' · '), ...(subagent !== undefined ? { subagent } : {}) }
  // "File <path>" is the path itself, read.
  if (/^file\s+\S/i.test(parts[0] ?? '')) return { badge: 'Read', tool: (parts[0] ?? '').replace(/^file\s+/i, ''), target: parts.slice(1).join(' · '), ...(subagent !== undefined ? { subagent } : {}) }
  const tool = parts[0] ?? ''
  return { badge: badgeFor(tool), tool, target: parts.slice(1).join(' · '), ...(subagent !== undefined ? { subagent } : {}) }
}

/** A tool call's status in words, whichever agent's vocabulary it came in (Codex, ACP, Claude). */
export function statusLabel(status: string): string {
  return ({ inProgress: 'running', in_progress: 'running', pending: 'waiting', writing: 'being written', completed: 'done', failed: 'failed', declined: 'declined' } as Record<string, string>)[status] ?? status
}

type SummaryStep = { kind: string; text: string; status?: string; live?: boolean; fileTargets?: AgentFileTarget[] }

type TimelineItem = { key: string; kind: string; text: string; live?: boolean }
type ActivityBlock<T extends TimelineItem> = { kind: 'item'; item: T } | { kind: 'group'; key: string; items: T[] }

/** Only adjacent tool calls share a group. Thinking and updates keep their place in the timeline. */
export function activityBlocks<T extends TimelineItem>(items: readonly T[]): ActivityBlock<T>[] {
  const blocks: ActivityBlock<T>[] = []
  for (const item of items) {
    const last = blocks.at(-1)
    if (item.kind === 'tool') {
      if (last?.kind === 'group') last.items.push(item)
      else blocks.push({ kind: 'group', key: `steps:${item.key}`, items: [item] })
    } else blocks.push({ kind: 'item', item })
  }
  return blocks.map(block => block.kind === 'group' && block.items.length === 1
    ? { kind: 'item', item: block.items[0] } : block)
}

/** Remove the streamed copy of the answer and keep any later tool or status events. */
export function activityBeforeAnswer<T extends TimelineItem>(items: T[], answer: string | undefined): T[] {
  if (!answer?.trim()) return items
  const closingText = items.findLastIndex(item => item.kind === 'text' && !!item.text.trim())
  let text = ''
  let partial = -1
  const expected = answer.trim()
  for (let index = closingText; index >= 0 && items[index].kind === 'text'; index--) {
    const part = items[index].text.trim()
    if (part) text = text ? `${part}\n\n${text}` : part
    if (text === expected) return [...items.slice(0, index), ...items.slice(closingText + 1)]
    if (items[closingText].live && expected.startsWith(text)) partial = index
    if (text.length >= expected.length) break
  }
  return partial < 0 ? items : [...items.slice(0, partial), ...items.slice(closingText + 1)]
}

/**
 * Until the turn completes, trailing prose may become its answer. A later step
 * makes it an update; what follows the person's answer to a question is one at
 * once, so they see it was heard.
 */
export function activityWhileWorking<T extends TimelineItem>(items: T[]): T[] {
  const lastStep = items.findLastIndex(item => item.kind === 'tool' || item.kind === 'thinking')
  return items.filter((item, index) => index <= lastStep || item.kind !== 'text' || items[index - 1]?.kind === 'sent' && !!questionAnswers(items[index - 1].text))
}

function stepBadge(item: SummaryStep): ActivityBadge {
  const operation = item.fileTargets?.[0]?.operation
  return operation ? operation === 'read' ? 'Read' : 'Edit' : toolRow(item.text).badge
}

const CALL_COUNTS: Record<ActivityBadge, [string, string]> = {
  Run: ['command', 'commands'], Read: ['read', 'reads'], List: ['folder listed', 'folders listed'],
  Search: ['search', 'searches'], Edit: ['edit', 'edits'], Web: ['fetch', 'fetches'], Agent: ['subagent call', 'subagent calls'],
  Ambio: ['Ambio call', 'Ambio calls'], Tool: ['tool call', 'tool calls'],
}

export function toolGroupSummary(items: SummaryStep[]): { title: string; detail?: string } {
  const counts = new Map<ActivityBadge, number>()
  for (const item of items) {
    const badge = stepBadge(item)
    counts.set(badge, (counts.get(badge) ?? 0) + 1)
  }
  const failed = items.filter(item => item.status && /fail|declin|error/i.test(item.status)).length
  const counted = (badge: ActivityBadge, count: number) => `${count} ${CALL_COUNTS[badge][count === 1 ? 0 : 1]}`
  // Calls of one kind are named once; among others, an unnamed kind is just the rest.
  const [only] = counts.size === 1 ? counts.keys() : []
  const title = only === 'Read' ? `${items.length} files read` : only ? counted(only, items.length) : `${items.length} tool calls`
  const breakdown = only ? [] : [...counts].sort(([a], [b]) => Number(a === 'Tool') - Number(b === 'Tool')).map(([badge, count]) => badge === 'Tool' ? `${count} other` : counted(badge, count))
  if (failed) breakdown.push(`${failed} failed`)
  return { title, detail: breakdown.join(', ') || undefined }
}

/** What a step still going is doing. "Being written": the agent is still composing the call, a long command for one. */
const LIVE_STATES = new Set(['running', 'waiting', 'being written'])
export const isLiveState = (state: string | undefined): boolean => !!state && LIVE_STATES.has(state)

export function isLiveStep(item: SummaryStep): boolean {
  if (item.kind === 'thinking') return !!item.live
  return item.kind === 'tool' && isLiveState(statusLabel(item.status ?? ''))
}

/** Formats a tool activity label without displaying its stored field separator. */
/** A step in a few words, by its verb and the file's name: "Edit ik.py", "Run pytest -q". */
export function stepInWords(text: string): string {
  const row = toolRow(text)
  const first = row.target.split(' \u00b7 ')[0]
  // A file goes by its name; a command stays whole.
  const target = row.badge === 'Read' || row.badge === 'Edit' || row.badge === 'List' ? first?.split(/[\\/]/).pop() : first
  const verb = row.badge === 'Tool' || row.badge === 'Ambio' ? row.tool : STEP_VERBS[row.badge]
  return target ? `${verb} ${target}` : row.tool
}

/** What an agent is doing now, from its latest step or sentence: "Edit ik.py", "Building the widget." */
export function nowDoing(events: readonly { kind: string; text: string }[] = []): string | undefined {
  const last = events.findLast(event => event.kind === 'tool' || (event.kind === 'text' && event.text.trim()))
  if (!last) return undefined
  return last.kind === 'text' ? last.text.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '') : stepInWords(last.text)
}

export function toolActivityLabel(text: string): string {
  return text.replaceAll(' \u00b7 ', ', ')
}
