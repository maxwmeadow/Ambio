/**
 * What an agent left running: a command, a subagent or a watcher that goes on
 * while the agent does something else, or after its reply is over.
 */
export interface BackgroundTask {
  /** The agent's own id for it. */
  id: string
  kind: 'command' | 'agent' | 'other'
  title: string
  state: 'running' | 'completed' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
  /** Whether the agent can stop this one alone, or only together with everything else it runs. */
  stop: 'task' | 'session'
  /** What it is doing now, or how it ended, in the agent's words. */
  detail?: string
  /** The step that started it (DeliveryEvent.id), whose output is the task's output. */
  step?: string
  /** The message whose turn started it: that turn shows it running. */
  origin?: string
}

export const taskRunning = (task: BackgroundTask) => task.state === 'running'

const WAKE_OPENER = 'A background task has finished: '

/** The request of a turn the agent began by itself when a task ended. Not something the person wrote. */
export const taskWakeNote = (titles: string[]) => `${WAKE_OPENER}${titles.join(', ') || 'background work'}`
export const isTaskWake = (text: string | undefined) => !!text && text.startsWith(WAKE_OPENER)

/** How a task ended, for the conversation, where the agent does not say so itself. */
export const taskEndNote = (task: BackgroundTask) => task.state === 'stopped' ? `A background task was stopped: ${task.title}`
  : task.state === 'failed' ? `A background task failed: ${task.title}` : `${WAKE_OPENER}${task.title}`

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Tasks as another device was sent them; anything unreadable is left out. */
export function parseBackgroundTasks(value: unknown): BackgroundTask[] {
  return (Array.isArray(value) ? value : []).filter(record).flatMap((task): BackgroundTask[] => {
    if (typeof task.id !== 'string' || !task.id || typeof task.title !== 'string' || typeof task.startedAt !== 'number') return []
    if (!['running', 'completed', 'failed', 'stopped'].includes(String(task.state))) return []
    return [{
      id: task.id, title: task.title, startedAt: task.startedAt, state: task.state as BackgroundTask['state'],
      kind: task.kind === 'command' || task.kind === 'agent' ? task.kind : 'other',
      stop: task.stop === 'task' ? 'task' : 'session',
      ...(typeof task.endedAt === 'number' ? { endedAt: task.endedAt } : {}),
      ...(typeof task.detail === 'string' && task.detail ? { detail: task.detail } : {}),
      ...(typeof task.origin === 'string' && task.origin ? { origin: task.origin } : {}),
    }]
  })
}
