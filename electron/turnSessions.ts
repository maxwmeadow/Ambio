/**
 * Every agent turn Ambio runs is a work session that Ambio opens and closes
 * itself, so agents never declare their work (DECISIONS 2026-11-18). The
 * session carries what the map shows about the turn: who is working, on what
 * request, and what they said when they finished. Opening it also returns
 * what the person changed on the map since that agent last worked here, which
 * goes into the turn's prompt.
 */
import fs from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface MapBriefingChange { what: string; at: number }
export interface MapBriefingFinding {
  kind: string
  filePath: string
  systemName: string
  homeFolder?: string
  otherSystemName?: string
}
export interface MapBriefing {
  since: number
  changes: MapBriefingChange[]
  decisions?: MapBriefingChange[]
  codeDisagrees?: MapBriefingFinding[]
}

export interface TurnSessionStart {
  workspaceId: string
  /** The checkout the turn runs in; archd finds its root and branch. */
  cwd: string
  agent: string
  /** The request, in the person's words. */
  goal: string
}

type Post = (path: string, body: unknown) => Promise<{ status: number; body: any }>

/** Longest summary kept on a session: the agent's final answer, which can be long. */
const SUMMARY_LIMIT = 4000
/** Longest goal: a request can carry pasted text. */
const GOAL_LIMIT = 300

function finding(item: MapBriefingFinding): string {
  if (item.kind === 'coupling' && item.otherSystemName) return `\`${item.filePath}\` is in ${item.systemName} but works mostly with ${item.otherSystemName}.`
  if (item.homeFolder) return `\`${item.filePath}\` belongs to ${item.systemName}, whose code is in \`${item.homeFolder}\`.`
  return `\`${item.filePath}\` does not match ${item.systemName} yet.`
}

/** The briefing as a section of the turn's prompt; empty when there is nothing to say. */
export function briefingText(briefing?: MapBriefing | null): string {
  if (!briefing || (!briefing.changes?.length && !briefing.decisions?.length)) return ''
  const parts = ['## Since you last worked here']
  if (briefing.changes?.length) {
    parts.push('The person changed the architecture map. These are decisions: build on them, and ask before reversing one.')
    parts.push(briefing.changes.map(change => `- ${change.what}`).join('\n'))
  }
  if (briefing.decisions?.length) {
    parts.push('They decided on earlier proposals:')
    parts.push(briefing.decisions.map(decision => `- ${decision.what}`).join('\n'))
  }
  if (briefing.codeDisagrees?.length) {
    parts.push('Where the code does not match the map yet (change it only if asked):')
    parts.push(briefing.codeDisagrees.map(item => `- ${finding(item)}`).join('\n'))
  }
  return parts.join('\n\n')
}

interface OpenSession { workspaceId: string; id: string; ownerKey: string }

export class TurnSessions {
  private readonly post: Post
  /** Where open sessions are listed, so ones Ambio quit during are closed next time. */
  private readonly file: string
  private readonly swept = new Set<string>()

  constructor(post: Post, file: string) {
    this.post = post
    this.file = file
  }

  private read(): OpenSession[] {
    try {
      const listed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return Array.isArray(listed) ? listed.filter(item => item && typeof item.id === 'string' && typeof item.workspaceId === 'string') : []
    } catch { return [] }
  }

  private write(sessions: OpenSession[]) {
    try {
      fs.mkdirSync(dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(sessions), { mode: 0o600 })
    } catch { /* a leftover session only shows an agent working for longer */ }
  }

  /** Opens the turn's session. Never throws: a turn runs without one if archd can't record it. */
  async open(start: TurnSessionStart): Promise<{ id?: string; briefing: string }> {
    await this.sweep(start.workspaceId)
    // Each turn is its own owner, so turns running side by side keep their sessions.
    const ownerKey = `ambio-turn:${randomUUID()}`
    try {
      const goal = start.goal.trim().split('\n')[0].slice(0, GOAL_LIMIT) || 'Agent turn'
      const response = await this.post('/api/work/start', { workspaceId: start.workspaceId, cwd: start.cwd, ownerKey, agent: start.agent, goal })
      if (response.status !== 200 || typeof response.body?.id !== 'string') return { briefing: '' }
      this.write([...this.read(), { workspaceId: start.workspaceId, id: response.body.id, ownerKey }])
      return { id: response.body.id, briefing: briefingText(response.body.mapChanges) }
    } catch {
      return { briefing: '' }
    }
  }

  /** Closes it with what the agent said at the end, or how the turn ended. */
  async close(workspaceId: string, id: string | undefined, summary: string): Promise<void> {
    if (!id) return
    const listed = this.read()
    const session = listed.find(item => item.id === id)
    this.write(listed.filter(item => item.id !== id))
    try {
      await this.post('/api/work/finish', { workspaceId, sessionId: id, ...(session ? { ownerKey: session.ownerKey } : {}), summary: summary.trim().slice(0, SUMMARY_LIMIT) })
    } catch { /* archd keeps it open; the map shows the agent working for longer */ }
  }

  /** Sessions of turns that were running when Ambio last quit end now, once per workspace. */
  private async sweep(workspaceId: string) {
    if (this.swept.has(workspaceId)) return
    this.swept.add(workspaceId)
    const leftover = this.read().filter(item => item.workspaceId === workspaceId)
    for (const session of leftover) await this.close(workspaceId, session.id, 'Cut off when Ambio closed.')
  }
}
