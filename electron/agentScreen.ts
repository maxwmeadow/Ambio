import { isAbsolute, posix, relative } from 'node:path'
import { SCREEN_KINDS, type ScreenKind, type ScreenReply, type ScreenRequest } from '../src/shared/agentScreen.ts'

/**
 * The `screen` tool's main-process half: checks a call, asks the window and
 * waits for its answer. The window answers only for the caller's own project,
 * and nothing here brings Ambio forward or takes the keyboard.
 */

const ANSWER_MS = 8000

export interface ScreenHost {
  /** Ambio's window, when it has one that can answer. */
  window(): { send(request: ScreenRequest): void; state: 'in front' | 'behind other windows' | 'minimized' } | undefined
  /** The turn a conversation is running now; `rootPath` is the checkout it works in. */
  caller(workspaceId: string, threadId: string): { teamTask: boolean; rootPath?: string } | undefined
  projectRoot(workspaceId: string): string | undefined
  newTicket(): string
}

const whole = (value: unknown) => Number.isFinite(Number(value)) && Number(value) >= 1 ? Math.floor(Number(value)) : undefined
const samePath = (a: string, b: string) => relative(a, b) === ''

export class AgentScreen {
  private readonly waiting = new Map<string, (reply: ScreenReply) => void>()
  private readonly host: ScreenHost
  private readonly answerMs: number
  constructor(host: ScreenHost, answerMs = ANSWER_MS) { this.host = host; this.answerMs = answerMs }

  /** The window's answer to a request it was sent. */
  answered(ticket: string, reply: ScreenReply): void { this.waiting.get(ticket)?.(reply) }

  async call(workspaceId: string, threadId: string, op: unknown, args: Record<string, unknown>): Promise<unknown> {
    const caller = this.host.caller(workspaceId, threadId)
    if (!caller) throw new Error('This session has no turn running in Ambio.')
    if (op !== 'look' && op !== 'open' && op !== 'terminal') throw new Error('Unknown op. Use look, open, terminal or ask.')
    const request: ScreenRequest = { ticket: this.host.newTicket(), workspaceId, threadId, op }
    const root = this.host.projectRoot(workspaceId)
    const elsewhere = !!caller.rootPath && !!root && !samePath(caller.rootPath, root)
    if (op === 'terminal') { request.tab = whole(args.tab); request.lines = whole(args.lines) }
    if (op === 'open') {
      if (caller.teamTask) throw new Error('A team task cannot move what the person is looking at. Say in your result what they should see.')
      if (!SCREEN_KINDS.includes(args.kind as ScreenKind)) throw new Error(`Give a kind: ${SCREEN_KINDS.join(', ')}.`)
      request.kind = args.kind as ScreenKind
      const target = typeof args.target === 'string' ? args.target.trim() : ''
      if (!target && request.kind !== 'changes') throw new Error('Give a target: its name or id, or a file\'s path.')
      if (target) request.target = ['file', 'file_on_map', 'changes'].includes(request.kind) ? this.inProject(target, [caller.rootPath, root]) : target
      request.line = whole(args.line)
      request.endLine = whole(args.endLine)
    }
    const window = this.host.window()
    if (!window) throw new Error('Ambio has no window open, so there is nothing on screen.')
    const reply = await this.ask(window, request)
    if ('error' in reply) throw new Error(reply.error)
    return {
      ...reply.result,
      ...(op === 'terminal' ? {} : { window: window.state }),
      ...(op === 'open' && window.state !== 'in front' ? { note: 'Ambio is not in front, so they may not have seen it. Say in your reply what you opened.' } : {}),
      ...(elsewhere && op === 'open' && ['file', 'changes'].includes(request.kind!) ? { checkout: 'Ambio shows the project\'s own checkout, not the worktree you work in, so your changes may not be in it.' } : {}),
    }
  }

  /** A file's path as the project writes it, from a path in the project or in the caller's worktree. */
  private inProject(target: string, roots: Array<string | undefined>): string {
    if (!isAbsolute(target)) {
      const path = posix.normalize(target.replace(/\\/g, '/'))
      if (path !== '..' && !path.startsWith('../')) return path
    }
    else for (const root of roots) {
      const path = root && relative(root, target)
      if (path && !path.startsWith('..') && !isAbsolute(path)) return path.replace(/\\/g, '/')
    }
    throw new Error('That file is outside this project.')
  }

  private ask(window: { send(request: ScreenRequest): void }, request: ScreenRequest): Promise<ScreenReply> {
    return new Promise(resolve => {
      const done = (reply: ScreenReply) => { clearTimeout(timer); this.waiting.delete(request.ticket); resolve(reply) }
      const timer = setTimeout(() => done({ error: 'The person does not have this project open in Ambio right now.' }), this.answerMs)
      this.waiting.set(request.ticket, done)
      window.send(request)
    })
  }
}
