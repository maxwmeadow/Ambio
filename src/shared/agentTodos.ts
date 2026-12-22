/**
 * The agent's own to-do list: the steps it wrote for itself and how far it has
 * come. Every client that keeps one is read into this shape. It is not a plan
 * waiting for approval, and not work Ambio handed out.
 */
export interface AgentTodo {
  id: string
  text: string
  /** The step in the words of someone doing it ("Running the tests"), where the agent gives them. */
  active?: string
  /** dropped: the agent decided against it. It stays in the list but is not counted. */
  state: 'pending' | 'active' | 'done' | 'dropped'
}

export interface AgentTodoList {
  items: AgentTodo[]
  /** Why the agent last changed the list, where it says (Codex). */
  note?: string
}

const ITEMS_MAX = 100
const TEXT_MAX = 300
const NOTE_MAX = 600
const line = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** A step's status in any client's words: in_progress, inProgress, TODO_STATUS_IN_PROGRESS. */
export function todoState(status: unknown): AgentTodo['state'] {
  const word = String(status ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (word.endsWith('inprogress') || word === 'active') return 'active'
  if (word.endsWith('completed') || word === 'done') return 'done'
  if (/(?:cancelled|canceled|deleted|dropped)$/.test(word)) return 'dropped'
  return 'pending'
}

/** A client's list, whichever names it uses. A step without an id of its own is known by its place. */
export function todoItems(value: unknown): AgentTodo[] {
  return (Array.isArray(value) ? value : []).filter(record).slice(0, ITEMS_MAX).flatMap((item, index): AgentTodo[] => {
    const text = line(item.text ?? item.content ?? item.step ?? item.subject ?? item.title, TEXT_MAX)
    if (!text) return []
    const active = line(item.active ?? item.activeForm, TEXT_MAX)
    const id = typeof item.id === 'string' && item.id ? item.id.slice(0, 200) : String(index + 1)
    return [{ id, text, ...(active ? { active } : {}), state: todoState(item.state ?? item.status) }]
  })
}

export function todoList(items: unknown, note?: unknown): AgentTodoList {
  const words = line(note, NOTE_MAX)
  return { items: todoItems(items), ...(words ? { note: words } : {}) }
}

/** A list as another device was sent it. */
export function parseAgentTodos(value: unknown): AgentTodoList | undefined {
  if (!record(value)) return undefined
  const list = todoList(value.items, value.note)
  return list.items.length ? list : undefined
}

/**
 * The tools agents keep their list with: Claude Code's, Antigravity's and
 * Cursor's. The list shows what they did, so the transcript has no rows for them.
 */
export const isTodoTool = (name: unknown) => typeof name === 'string' && /^(?:TodoWrite|Task(?:Create|Update|List|Get)|update_steps|updateTodosToolCall|todowrite|todoread)$/.test(name)

export interface TodoProgress { done: number; total: number; finished: boolean; current?: AgentTodo }

/** How far a list has come, and the step the agent is on or would take up next. */
export function todoProgress(list: AgentTodoList): TodoProgress {
  const counted = list.items.filter(item => item.state !== 'dropped')
  const done = counted.filter(item => item.state === 'done').length
  const current = counted.find(item => item.state === 'active') ?? counted.find(item => item.state === 'pending')
  return { done, total: counted.length, finished: done === counted.length, ...(current ? { current } : {}) }
}

/** The list each turn of an Ambio chat left, oldest first. A turn begins with a message of the person's. */
export function chatTodoTurns(messages: readonly { role: 'user' | 'assistant'; parts: readonly { todos?: AgentTodoList }[] }[], working: boolean): { todos?: AgentTodoList; working: boolean }[] {
  const turns: { todos?: AgentTodoList; working: boolean }[] = []
  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push({ working: false })
    for (const part of message.parts) if (part.todos) turns[turns.length - 1].todos = part.todos
  }
  if (turns.length) turns[turns.length - 1].working = working
  return turns
}

/**
 * The list a conversation shows, from its turns, oldest first. A finished list
 * leaves with the next message. An unfinished one waits for the next reply, and
 * leaves when that reply ends without having touched it.
 */
export function currentTodos(turns: readonly { todos?: AgentTodoList; working: boolean }[]): AgentTodoList | undefined {
  const at = turns.findLastIndex(turn => turn.todos)
  const list = turns[at]?.todos
  if (!list) return undefined
  const { total, finished } = todoProgress(list)
  const later = turns.slice(at + 1)
  return !total || later.length && (finished || later.some(turn => !turn.working)) ? undefined : list
}
