/**
 * A team conversation as another device follows it (docs/AGENT_TEAMS_PLAN.md
 * §8): the team, its lead, and each task with who does it and how it stands.
 * The computer's team engine keeps the sessions; `team.state` reads one.
 */

export type TeamTaskState = 'starting' | 'working' | 'waiting-reset' | 'done' | 'failed' | 'stopped'

export interface TeamTaskView {
  id: string
  title: string
  /** The role's name. */
  role: string
  /** Who is doing it (or did it last), with its model. */
  who: string
  state: TeamTaskState
  /** The task's own conversation, by its desktop id. */
  conversationId?: string
  /** What it reported when it ended. */
  summary?: string
  /** Approvals and questions waiting in its conversation. */
  waiting?: number
}

export interface TeamStateView {
  sessionId: string
  name: string
  lead: string
  tasks: TeamTaskView[]
}

export const TEAM_TASK_WORDS: Record<TeamTaskState, string> = {
  starting: 'Starting', working: 'Working', 'waiting-reset': 'Out of usage', done: 'Done', failed: 'Failed', stopped: 'Stopped',
}

/** Still under way, so worth asking again. */
export const teamTaskActive = (state: TeamTaskState) => state === 'starting' || state === 'working' || state === 'waiting-reset'

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** A team's state as the computer sent it; null when the conversation leads no team, or the answer cannot be read. */
export function parseTeamState(value: unknown): TeamStateView | null {
  if (!record(value) || !words(value.sessionId) || !words(value.name) || typeof value.lead !== 'string' || !Array.isArray(value.tasks)) return null
  const tasks = value.tasks.filter(record).flatMap((task): TeamTaskView[] => {
    if (!words(task.id) || typeof task.title !== 'string' || typeof task.role !== 'string' || typeof task.who !== 'string') return []
    if (typeof task.state !== 'string' || !(task.state in TEAM_TASK_WORDS)) return []
    return [{
      id: task.id, title: task.title, role: task.role, who: task.who, state: task.state as TeamTaskState,
      ...(words(task.conversationId) ? { conversationId: task.conversationId } : {}),
      ...(words(task.summary) ? { summary: task.summary } : {}),
      ...(typeof task.waiting === 'number' && task.waiting > 0 ? { waiting: task.waiting } : {}),
    }]
  })
  return { sessionId: value.sessionId, name: value.name, lead: value.lead, tasks }
}
