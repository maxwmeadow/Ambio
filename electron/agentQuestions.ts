import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { namedTarget, type Named } from '../src/shared/agentScreen.ts'
import { answerMessage, NATIVE_OPTION_MAX, NATIVE_OPTIONS_MAX, NATIVE_QUESTION_MAX, type NativeQuestion, QUESTION_ANSWER_MAX, QUESTION_MAX, QUESTION_OPTIONS_MAX, type PinnedQuestion, type QuestionOption, type QuestionPlace } from '../src/shared/agentQuestions.ts'

/**
 * Questions agents put to the person (`screen` op `ask`), pinned to a system or
 * sheet when they are about one, and carry on from or end their turn with. Each is kept here until the session that asked has the answer, so
 * neither a finished turn nor a closed Ambio loses one. While one is open it
 * also waits at the daemon's desk, which is where a paired phone finds it and
 * answers it.
 */

/** Open questions a session may have: more is a conversation, not a tag. */
export const MAX_OPEN = 4
/** A question the agent has the answer to stays this long, for the map to say so. */
const RECEIVED_MS = 60_000
const AGAIN_MS = 3000

export interface QuestionAsker { client: string; agent: string; teamTask: boolean; rootPath?: string; allows?: string }
export interface QuestionHost {
  /** The turn a conversation is running now. */
  caller(workspaceId: string, threadId: string): QuestionAsker | undefined
  places(workspaceId: string, kind: QuestionPlace['kind']): Promise<Named[]>
  /** Waits at the desk under the question's own id. Undefined when it ended without anyone answering. */
  raise(question: PinnedQuestion & { allows?: string }, signal: AbortSignal): Promise<{ answer: string } | undefined>
  /** Gives the desk the answer. False when nothing waits there under that id. */
  decide(question: PinnedQuestion, answer: string): Promise<boolean>
  /** Hands the agent's message to the session's own lane (electron/agentSessions.ts). */
  tell(workspaceId: string, threadId: string, id: string, text: string): void
  changed(workspaceId: string, questions: PinnedQuestion[]): void
}

type Kept = PinnedQuestion & { allows?: string }
const words = (value: unknown, max: number, what: string) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (text.length > max) throw new Error(`Keep ${what} under ${max} characters.`)
  return text
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export class AgentQuestions {
  private readonly file: string
  private readonly host: QuestionHost
  private readonly againMs: number
  private questions: Kept[] = []
  private readonly raised = new Map<string, AbortController>()
  private readonly leaving = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(dir: string, host: QuestionHost, options: { againMs?: number } = {}) {
    this.file = join(dir, 'agent-questions.json')
    this.host = host
    this.againMs = options.againMs ?? AGAIN_MS
    try { const read = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (Array.isArray(read)) this.questions = read.filter(item => item?.id && item.state !== 'received') } catch { /* none yet */ }
  }

  /** Takes up what was open, and answers no session had read, when Ambio last closed. */
  start(): void {
    for (const question of this.questions) {
      if (question.state === 'open') this.raise(question)
      else this.send(question)
    }
  }

  list(workspaceId: string): PinnedQuestion[] {
    return this.questions.filter(item => item.workspaceId === workspaceId).map(({ allows: _allows, ...item }) => item)
  }

  /** Projects with an open question, for the host to keep looking at. */
  asking(): Array<{ workspaceId: string }> {
    return [...new Set(this.questions.filter(item => item.state === 'open').map(item => item.workspaceId))].map(workspaceId => ({ workspaceId }))
  }

  // ─── The agent's side ──────────────────────────────────────────────────────

  async ask(workspaceId: string, threadId: string, args: Record<string, unknown>): Promise<unknown> {
    const caller = this.host.caller(workspaceId, threadId)
    if (!caller) throw new Error('This session has no turn running in Ambio.')
    if (caller.teamTask) throw new Error('A team task cannot ask the person. Say in your result what is undecided and what you assumed.')
    const text = words(args.question, QUESTION_MAX, 'the question')
    const open = this.questions.filter(item => item.workspaceId === workspaceId && item.threadId === threadId && item.state === 'open')
    if (args.withdraw === true) {
      const gone = open.filter(item => !text || same(item.question, text) || item.id === text)
      if (!gone.length) throw new Error('You have no open question like that.')
      for (const item of gone) this.remove(item)
      this.save(workspaceId)
      return { withdrawn: gone.map(item => item.question) }
    }
    if (!text) throw new Error('Give the question.')
    const meanwhile = words(args.meanwhile, QUESTION_MAX, '`meanwhile`')
    const already = open.find(item => same(item.question, text))
    const next = meanwhile
      ? 'Carry on with what you assumed; do not wait or ask again. The answer comes to this session as a message, during this turn or after it.'
      : 'They see it as a card. Do what does not depend on it, then end your turn without repeating the question; the answer starts your next turn.'
    if (already) return { asked: already.id, next }
    if (open.length >= MAX_OPEN) throw new Error(`You already have ${open.length} open questions. Withdraw one that no longer matters, or decide this yourself and say so.`)
    const options = this.options(args.options)
    const about = await this.place(workspaceId, args)
    const question: Kept = {
      id: randomUUID(), workspaceId, threadId, client: caller.client, agent: caller.agent, question: text, options, ...(meanwhile ? { meanwhile } : {}),
      ...(about ? { about } : {}), ...(caller.rootPath ? { rootPath: caller.rootPath } : {}), ...(caller.allows ? { allows: caller.allows } : {}),
      askedAt: Date.now(), state: 'open',
    }
    this.questions.push(question)
    this.save(workspaceId)
    this.raise(question)
    return { asked: question.id, ...(about ? { on: about.name } : {}), next }
  }

  /**
   * Questions a client asked with its own tool, which its agent does not wait
   * for (Codex's request_user_input_async). They are kept and answered like any
   * other. False when they cannot be, so the conversation shows them as text.
   */
  asked(workspaceId: string, threadId: string, questions: readonly NativeQuestion[]): boolean {
    const caller = this.host.caller(workspaceId, threadId)
    const asks = questions.map(({ question, options }) => ({ question: question.trim(), options: [...new Set(options.map(option => option.trim()).filter(Boolean))] }))
    if (!caller || caller.teamTask || !asks.length || asks.some(({ question, options }) =>
      !question || question.length > NATIVE_QUESTION_MAX || options.length > NATIVE_OPTIONS_MAX || options.some(option => option.length > NATIVE_OPTION_MAX))) return false
    const added = asks.filter(({ question }) => !this.questions.some(item => item.workspaceId === workspaceId && item.threadId === threadId && item.state === 'open' && same(item.question, question)))
      .map(({ question, options }): Kept => ({
        id: randomUUID(), workspaceId, threadId, client: caller.client, agent: caller.agent, question, options: options.map(label => ({ label })),
        ...(caller.rootPath ? { rootPath: caller.rootPath } : {}), ...(caller.allows ? { allows: caller.allows } : {}), askedAt: Date.now(), state: 'open',
      }))
    this.questions.push(...added)
    this.save(workspaceId)
    for (const question of added) this.raise(question)
    return true
  }

  private options(value: unknown): QuestionOption[] {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > QUESTION_OPTIONS_MAX) throw new Error(`Offer up to ${QUESTION_OPTIONS_MAX} options.`)
    const options = value.map(item => {
      const label = words(typeof item === 'string' ? item : item?.label, 80, 'an option')
      const description = words(typeof item === 'string' ? '' : item?.description, 160, 'an option’s description')
      if (!label) throw new Error('Each option needs a label.')
      return { label, ...(description ? { description } : {}) }
    })
    if (new Set(options.map(item => item.label.toLowerCase())).size !== options.length) throw new Error('Two options have the same label.')
    return options
  }

  private async place(workspaceId: string, args: Record<string, unknown>): Promise<QuestionPlace | undefined> {
    const target = typeof args.target === 'string' ? args.target.trim() : ''
    if (!target) return undefined
    const kind = args.kind === undefined ? 'system' : args.kind
    if (kind !== 'system' && kind !== 'sheet') throw new Error('Pin a question to a system or a sheet, or leave out the target.')
    const found = namedTarget(await this.host.places(workspaceId, kind), target, kind)
    return { kind, id: found.id, name: found.name }
  }

  // ─── The person's side ─────────────────────────────────────────────────────

  /** The person's answer; blank leaves it to the agent. The desk hears it first, so a phone answering at the same moment cannot answer twice. */
  async answer(workspaceId: string, id: string, answer: string): Promise<void> {
    const question = this.questions.find(item => item.id === id && item.workspaceId === workspaceId)
    if (!question || question.state !== 'open') return
    const text = answer.trim().slice(0, QUESTION_ANSWER_MAX)
    if (await this.host.decide(question, text).catch(() => false)) return
    this.settle(id, text)
  }

  private raise(question: Kept): void {
    const stop = new AbortController()
    this.raised.set(question.id, stop)
    const again = () => {
      if (stop.signal.aborted || !this.questions.some(item => item.id === question.id && item.state === 'open')) return
      const timer = setTimeout(() => { if (!stop.signal.aborted) this.raise(question) }, this.againMs)
      timer.unref?.()
    }
    this.host.raise(question, stop.signal).then(result => { if (result) this.settle(question.id, result.answer); else again() }, again)
  }

  private settle(id: string, answer: string): void {
    const question = this.questions.find(item => item.id === id)
    if (!question || question.state !== 'open') return
    this.raised.get(id)?.abort(); this.raised.delete(id)
    question.state = 'sending'
    question.answer = answer
    question.answeredAt = Date.now()
    this.save(question.workspaceId)
    this.send(question)
  }

  private send(question: Kept): void {
    this.host.tell(question.workspaceId, question.threadId, question.id, answerMessage({
      id: question.id, question: question.question, answer: question.answer ?? '', ...(question.about ? { about: question.about.name } : {}),
    }))
  }

  /** What became of answers on their way to the session. */
  told(workspaceId: string, ids: string[], how: 'received' | 'later'): void {
    let changed = false
    for (const question of this.questions) {
      if (!ids.includes(question.id) || question.state !== 'sending' || (how === 'later' && question.afterTurn)) continue
      changed = true
      if (how === 'later') { question.afterTurn = true; continue }
      question.state = 'received'
      const timer = setTimeout(() => { this.leaving.delete(question.id); this.remove(question); this.save(workspaceId) }, RECEIVED_MS)
      timer.unref?.()
      this.leaving.set(question.id, timer)
    }
    if (changed) this.save(workspaceId)
  }

  /** The person deleted the conversation. */
  forget(threadId: string): void {
    const gone = this.questions.filter(item => item.threadId === threadId)
    for (const item of gone) this.remove(item)
    for (const workspaceId of new Set(gone.map(item => item.workspaceId))) this.save(workspaceId)
  }

  private remove(question: Kept): void {
    this.questions = this.questions.filter(item => item !== question)
    this.raised.get(question.id)?.abort(); this.raised.delete(question.id)
  }

  private save(workspaceId: string): void {
    fs.mkdirSync(join(this.file, '..'), { recursive: true })
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.questions, null, 2), { mode: 0o600 })
    fs.renameSync(`${this.file}.tmp`, this.file)
    this.host.changed(workspaceId, this.list(workspaceId))
  }

  dispose(): void {
    for (const stop of this.raised.values()) stop.abort()
    for (const timer of this.leaving.values()) clearTimeout(timer)
  }
}
