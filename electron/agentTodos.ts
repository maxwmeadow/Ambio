import { todoItems, todoList, todoProgress, todoState, type AgentTodo, type AgentTodoList } from '../src/shared/agentTodos.ts'

/** The to-do list of one agent process, as its protocol reports it. */
export class TodoTracker {
  private list: AgentTodoList
  /** Claude's calls about its list, until their results say they were taken. */
  private calls = new Map<string, { name: string; input: any }>()
  /** Told each time the agent touches its list, also when that changes nothing. */
  changed: (list: AgentTodoList) => void = () => {}

  /** `earlier`: the list the conversation's last turn left, which this one can go on with. */
  constructor(earlier?: AgentTodoList) { this.list = earlier ?? { items: [] }; this.nextTurn() }

  /** A finished list is over once the next turn starts; what is added then is a new one. */
  nextTurn(): void {
    if (todoProgress(this.list).finished) this.list = { items: [] }
  }

  /** The agent's whole list, as every client but Claude and Cursor sends it each time. */
  replace(items: unknown, note?: unknown): void { this.set(todoList(items, note)) }

  /** Only the steps that changed. */
  merge(items: unknown): void {
    const next = new Map(this.list.items.map(item => [item.id, item]))
    for (const item of todoItems(items)) next.set(item.id, item)
    this.set({ items: [...next.values()] })
  }

  private set(list: AgentTodoList): void { this.list = list; this.changed(list) }

  /**
   * Claude Code keeps its list with TodoWrite (the whole list) or with
   * TaskCreate, TaskUpdate and TaskList (one step at a time, named by the id its
   * creation returned). A subagent's calls are about its own list.
   */
  readClaude(message: any): void {
    if (message?.parent_tool_use_id || !Array.isArray(message?.message?.content)) return
    for (const block of message.message.content) {
      if (message.type === 'assistant' && block?.type === 'tool_use' && /^(?:TodoWrite|TaskCreate|TaskUpdate|TaskList)$/.test(block.name)) this.calls.set(block.id, { name: block.name, input: block.input ?? {} })
      if (message.type !== 'user' || block?.type !== 'tool_result') continue
      const call = this.calls.get(block.tool_use_id)
      if (!call) continue
      this.calls.delete(block.tool_use_id)
      if (block.is_error !== true) this.claudeCall(call.name, call.input, message.tool_use_result, block.content)
    }
  }

  private claudeCall(name: string, input: any, result: any, content: unknown): void {
    if (name === 'TodoWrite') { this.replace(input.todos); return }
    if (name === 'TaskList') {
      if (!Array.isArray(result?.tasks)) return
      const known = new Map(this.list.items.map(item => [item.id, item]))
      this.replace(result.tasks.map((task: any) => ({ ...task, active: known.get(task?.id)?.active })))
      return
    }
    if (name === 'TaskCreate') {
      const said = typeof content === 'string' ? content : Array.isArray(content) ? content.map((part: any) => part?.text ?? '').join('') : ''
      const id = result?.task?.id ?? /Task #(\S+) created/.exec(said)?.[1]
      if (id !== undefined) this.merge([{ id: String(id), text: input.subject, active: input.activeForm }])
      return
    }
    const id = String(input.taskId ?? '')
    const known = this.list.items.find(item => item.id === id)
    if (!known || result?.success === false) return
    if (input.status === 'deleted') { this.set({ items: this.list.items.filter(item => item !== known) }); return }
    const next: Partial<AgentTodo> = { ...(input.subject ? { text: input.subject } : {}), ...(input.activeForm ? { active: input.activeForm } : {}), ...(input.status ? { state: todoState(input.status) } : {}) }
    this.merge([{ ...known, ...next }])
  }
}
