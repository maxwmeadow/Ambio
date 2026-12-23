import { answersLine, questionAnswers } from '../agentQuestions.ts'
import { normalizeThinkingText } from '../agentChat.ts'
import { errorLine, stepView, type StepView, type WorkItem } from '../turnPresentation.ts'

export type ActivityState = 'done' | 'live' | 'waiting' | 'failed' | 'interrupted'
export interface ActivityRow {
  key: string
  label: string
  state: ActivityState
  steps: StepView[]
  message?: WorkItem
}

export function activityTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

const verbs: Record<string, [string, string]> = {
  Read: ['Read', 'Reading'], List: ['Listed', 'Listing'], Edit: ['Updated', 'Updating'],
  Add: ['Added', 'Adding'], Write: ['Wrote', 'Writing'], Remove: ['Removed', 'Removing'],
  Search: ['Searched for', 'Searching for'], Run: ['Ran', 'Running'], Fetch: ['Fetched', 'Fetching'],
}

/** Summarize familiar commands only when the command itself gives us that information. */
function commandLabel(command: string) {
  if (/^(?:npx )?tsc\b|^(?:npm run|yarn|pnpm|bun run) typecheck\b/i.test(command)) return 'TypeScript checks'
  if (/^git diff --check(?:\s|$)/.test(command)) return 'git diff --check'
  const test = /^(?:(?:npm|yarn|pnpm|bun) (?:run )?test|(?:npx )?(?:jest|vitest|pytest)|go test|node --test)(?:\s+(?:--\s+)?([\w-]+))?$/i.exec(command)
  return test ? (test[1] && !test[1].startsWith('-') ? test[1] + ' tests' : 'tests') : command
}

function toolLabel(step: StepView) {
  const name = step.verb === 'Run' ? commandLabel(step.name) : step.name
  const prefix = step.subagent ? step.subagent + ', ' : ''
  if (step.state && step.state !== 'running') return prefix + (step.name || step.verb) + ', ' + step.state
  const verb = verbs[step.verb]?.[step.live ? 1 : 0]
  const action = verb && name !== step.verb ? `${verb} ${name}` : name || step.verb
  return prefix + action + (step.live ? '…' : '')
}

/** Keep all work in order. Only adjacent successful reads by the same agent share a row. */
export function activityRows(items: readonly WorkItem[], rootPath: string | undefined, working: boolean): ActivityRow[] {
  const rows: ActivityRow[] = []
  for (const item of items) {
    const key = item.key
    if (item.kind !== 'tool') {
      const thinking = item.kind === 'thinking'
      const live = thinking && working && item === items.at(-1)
      const answers = item.kind === 'sent' ? questionAnswers(item.text) : undefined
      const label = item.kind === 'error' ? errorLine(item.text, rootPath)
        : thinking ? (live ? 'Thinking…' : 'Thinking')
        : item.kind === 'sent' ? answers ? answersLine(answers) : 'You  ' + item.text : item.text
      rows.push({ key, state: item.kind === 'error' ? 'failed' : live ? 'live' : 'done', label, steps: [],
        message: thinking ? { ...item, text: normalizeThinkingText(item.text) } : item })
      continue
    }
    const step = stepView(item, rootPath, working)
    const state = step.failed ? 'failed' : step.state === 'interrupted' ? 'interrupted'
      : step.state === 'waiting' ? 'waiting' : step.live ? 'live' : 'done'
    const last = rows.at(-1)
    if (state === 'done' && step.badge === 'read' && last?.state === 'done' &&
        last.steps[0]?.badge === 'read' && last.steps[0].subagent === step.subagent) {
      last.steps.push(step)
    } else {
      rows.push({ key, label: toolLabel(step), state, steps: [step] })
    }
  }
  for (const row of rows) {
    if (row.steps.length < 2) continue
    const files = new Set(row.steps.map(step => step.fullName ?? step.about + '/' + step.name))
    const agent = row.steps[0].subagent
    row.label = (agent ? agent + ', ' : '') + (files.size === 1 ? 'Read ' + row.steps[0].name : `Read ${files.size} files`)
  }
  return rows
}

/** A parallel operation can still be running behind newer, already completed calls. */
export function recentActivity(rows: ActivityRow[]): ActivityRow[] {
  const recent = rows.slice(-3)
  const active = rows.findLast(row => row.state === 'live' || row.state === 'waiting')
  if (active && !recent.includes(active)) recent[0] = active
  return recent
}
