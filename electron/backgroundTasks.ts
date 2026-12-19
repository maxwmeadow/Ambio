import type { BackgroundTask } from '../src/shared/backgroundTasks.ts'

const TITLE_MAX = 300
const DETAIL_MAX = 1000
const line = (text: unknown, max: number) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The tasks of one agent process, as its protocol reports them. They outlive the turns that start them. */
export class TaskTracker {
  private tasks = new Map<string, BackgroundTask>()
  /** Told after every change that shows. */
  changed: () => void = () => {}

  start(task: Pick<BackgroundTask, 'id' | 'kind' | 'title' | 'stop'> & Partial<BackgroundTask>): void {
    const prior = this.tasks.get(task.id)
    if (prior && prior.state !== 'running') return
    const next: BackgroundTask = { ...prior, ...task, title: line(task.title, TITLE_MAX) || prior?.title || 'Background work', startedAt: prior?.startedAt ?? task.startedAt ?? Date.now(), state: 'running' }
    if (prior && JSON.stringify(prior) === JSON.stringify(next)) return
    this.tasks.set(task.id, next)
    this.changed()
  }

  detail(id: string, text: unknown): void {
    const task = this.tasks.get(id)
    const detail = line(text, DETAIL_MAX)
    if (!task || !detail || task.detail === detail) return
    task.detail = detail
    this.changed()
  }

  end(id: string, state: Exclude<BackgroundTask['state'], 'running'> = 'completed'): void {
    const task = this.tasks.get(id)
    // An agent can drop a task from its list before it says how it went; a stop is final.
    if (!task || task.state === state || task.state === 'stopped' || task.state !== 'running' && state === 'completed') return
    task.state = state
    task.endedAt ??= Date.now()
    this.changed()
  }

  /** The agent's whole list of what is running: anything else has ended. */
  only(ids: ReadonlySet<string>): void {
    for (const task of this.running()) if (!ids.has(task.id)) this.end(task.id)
  }

  endAll(state: Exclude<BackgroundTask['state'], 'running'>): void {
    for (const task of this.running()) this.end(task.id, state)
  }

  get(id: unknown): BackgroundTask | undefined { return typeof id === 'string' ? this.tasks.get(id) : undefined }
  all(): BackgroundTask[] { return [...this.tasks.values()].map(task => ({ ...task })) }
  running(): BackgroundTask[] { return [...this.tasks.values()].filter(task => task.state === 'running') }

  /** Finished tasks stay with the turn they finished in. */
  forgetEnded(): void {
    for (const [id, task] of this.tasks) if (task.state !== 'running') this.tasks.delete(id)
  }
}

/** A finished status in any agent's words. */
export function endedState(status: unknown, failed = false): Exclude<BackgroundTask['state'], 'running'> {
  if (/kill|stop|cancel|terminat|interrupt|declin/i.test(String(status ?? ''))) return 'stopped'
  return failed || /fail|error/i.test(String(status ?? '')) ? 'failed' : 'completed'
}

/** What a Claude Code message says about its background tasks. */
export function readClaudeTasks(tasks: TaskTracker, message: any): void {
  if (message?.type !== 'system') return
  if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
    // The whole set, each time. Ambient tasks are Claude's own housekeeping.
    const running = message.tasks.filter((task: any) => typeof task?.task_id === 'string' && !task.ambient)
    for (const task of running) tasks.start({
      id: task.task_id, title: task.description, stop: 'task',
      kind: task.task_type === 'local_bash' ? 'command' : /agent/.test(String(task.task_type)) ? 'agent' : 'other',
    })
    tasks.only(new Set(running.map((task: any) => task.task_id)))
  } else if (message.subtype === 'task_progress') tasks.detail(message.task_id, message.summary || message.last_tool_name)
  else if (message.subtype === 'task_updated') {
    if (['completed', 'failed', 'killed', 'stopped'].includes(message.patch?.status)) tasks.end(message.task_id, endedState(message.patch.status))
  } else if (message.subtype === 'task_notification') {
    tasks.detail(message.task_id, message.summary)
    tasks.end(message.task_id, endedState(message.status))
  }
}
