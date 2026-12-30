/**
 * News of the conversations in every project, for the desktop: what waits on
 * the person now, and what just ended. The host sends it whichever project is
 * open, because agents work on in the others (src/renderer/store/projectNewsStore.ts).
 */
import { agentName } from './agentDelivery.ts'
import { alertWords, cut, firstWords, type AlertEvent, type AlertKind } from './remote/alerts.ts'
import { deskConversationId } from './remote/changes.ts'
import { singleQuestion } from './remote/liveInbox.ts'

export interface ProjectNewsItem {
  /** The request's or the turn's id. */
  id: string
  kind: AlertKind
  workspaceId: string
  project: string
  /** The conversation as the desktop names it. */
  threadId: string
  title: string
  agent: string
  /** What happened, in one sentence. */
  text: string
  /** The first words of the reply, for a turn that finished. */
  reply?: string
  /** What it asks for, when it waits. */
  asks?: string
  at: number
}

export interface ProjectNews {
  /** Every request open now, in every project: one that is gone has been answered. */
  waiting: ProjectNewsItem[]
  /** Turns that ended since the last news. */
  ended: ProjectNewsItem[]
}

export function newsItem(event: AlertEvent & { id: string; at: number }, project: string): ProjectNewsItem {
  const { summary, kind } = event
  const said = alertWords(event)
  const finished = `${agentName(summary.client)} finished.`
  const asks = event.request && (event.request.kind === 'permission' ? event.request.title : singleQuestion(event.request)?.question)
  return {
    id: event.id, kind, workspaceId: summary.workspaceId, project, threadId: deskConversationId(summary.id),
    title: summary.title || 'Conversation', agent: summary.client, at: event.at,
    text: kind === 'finished' ? finished : said, ...(kind === 'finished' && said !== finished ? { reply: said.slice(0, 240) } : {}),
    ...(kind === 'waiting' && asks ? { asks } : {}),
  }
}

/** One system notification: the agent and what happened, then which conversation, then its own words. */
export interface SystemNotice { title: string; body: string; tag: string; workspaceId: string; threadId: string }

export const newsTag = (workspaceId: string, threadId: string) => `project-news:${workspaceId}:${threadId}`

export function systemNotice(item: ProjectNewsItem, open: string | null): SystemNotice {
  const agent = agentName(item.agent)
  const title = item.kind === 'finished' ? `${agent} finished`
    : item.kind === 'failed' ? item.text.replace(/\.$/, '')
    : item.text.startsWith(`${agent} needs your approval`) ? `${agent} needs your approval` : `${agent} has a question`
  const name = cut(item.title, 60)
  const said = item.reply ?? item.asks
  return {
    title, tag: newsTag(item.workspaceId, item.threadId), workspaceId: item.workspaceId, threadId: item.threadId,
    body: [isAway(item, open) ? `${item.project}: ${name}` : name, ...(said ? [cut(firstWords(said), 140)] : [])].join('\n'),
  }
}

/** Whether its project is another than the one open: the open one tells its own news. */
export const isAway = (item: ProjectNewsItem, open: string | null) => item.workspaceId !== open

/** How a project stands for someone in another one. */
export interface ProjectMark { waiting: number; ended: number }

export function projectMarks(waiting: ProjectNewsItem[], ended: ProjectNewsItem[], open: string | null): Map<string, ProjectMark> {
  const marks = new Map<string, ProjectMark>()
  const count = (items: ProjectNewsItem[], kind: keyof ProjectMark) => {
    const seen = new Set<string>()
    for (const item of items) {
      const key = `${item.workspaceId}\0${item.threadId}`
      if (!isAway(item, open) || seen.has(key)) continue
      seen.add(key)
      const mark = marks.get(item.workspaceId) ?? { waiting: 0, ended: 0 }
      marks.set(item.workspaceId, { ...mark, [kind]: mark[kind] + 1 })
    }
  }
  count(waiting, 'waiting')
  count(ended, 'ended')
  return marks
}

/** "2 need you, 1 finished". */
export function markWords({ waiting, ended }: ProjectMark): string {
  return [waiting && (waiting === 1 ? '1 needs you' : `${waiting} need you`), ended && (ended === 1 ? '1 finished' : `${ended} finished`)].filter(Boolean).join(', ')
}
