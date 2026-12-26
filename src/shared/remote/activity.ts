import { isLiveStep } from '../agentActivity.ts'
import { stepView, type StepView, type WorkItem } from '../turnPresentation.ts'

export function activityTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

const underway: Record<string, string> = {
  Read: 'Reading', List: 'Listing', Edit: 'Updating', Add: 'Adding', Write: 'Writing',
  Remove: 'Removing', Search: 'Searching for', Run: 'Running', Fetch: 'Fetching',
}

/** Summarize familiar commands only when the command itself gives us that information. */
function commandLabel(command: string) {
  if (/^(?:npx )?tsc\b|^(?:npm run|yarn|pnpm|bun run) typecheck\b/i.test(command)) return 'TypeScript checks'
  if (/^git diff --check(?:\s|$)/.test(command)) return 'git diff --check'
  const test = /^(?:(?:npm|yarn|pnpm|bun) (?:run )?test|(?:npx )?(?:jest|vitest|pytest)|go test|node --test)(?:\s+(?:--\s+)?([\w-]+))?$/i.exec(command)
  return test ? (test[1] && !test[1].startsWith('-') ? test[1] + ' tests' : 'tests') : command
}

/** A step under way or waiting, in words. */
function toolLabel(step: StepView) {
  const name = step.verb === 'Run' ? commandLabel(step.name) : step.name
  const prefix = step.subagent ? step.subagent + ', ' : ''
  if (step.state === 'being written') return prefix + (step.verb === 'Run' || step.verb === 'Edit' ? `Writing ${step.name}…` : `Preparing ${step.name}…`)
  if (step.state !== 'running') return prefix + (step.name || step.verb) + ', ' + step.state
  const verb = underway[step.verb]
  return prefix + (verb && name !== step.verb ? `${verb} ${name}` : name || step.verb) + '…'
}

/**
 * What an agent at work is doing now, in one line: the step under way, which
 * can be behind newer ones that already finished, else that it is thinking.
 */
export function currentActivity(work: readonly WorkItem[], rootPath?: string): string | undefined {
  const step = work.findLast(item => item.kind === 'tool' && isLiveStep(item))
  if (step) return toolLabel(stepView(step, rootPath, true))
  return work.at(-1)?.kind === 'thinking' ? 'Thinking…' : undefined
}
