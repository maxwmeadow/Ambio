import { agentName } from '../../shared/agentDelivery.ts'
import { cut, firstWords } from '../../shared/remote/alerts.ts'
import { turnRequest } from '../components/inboxModel.ts'
import type { CanvasMessage } from './sheetStore'

/**
 * What a system notification says when an agent Ambio did not start answers a
 * work order left for anyone. Everything else, and an update already seen, says
 * nothing: the agents Ambio runs are told of by the host (projectNews.ts).
 * Pure, so the rules are tested.
 */
export interface WorkOrderNotice {
  title: string
  body: string
}

export function workOrderNotice(previous: CanvasMessage | undefined, next: CanvasMessage, title?: string): WorkOrderNotice | null {
  if (next.deliveryMode === 'addressed' || next.status !== 'answered' || !next.reply) return null
  if (previous?.status === 'answered' && previous.reply?.createdAt === next.reply.createdAt) return null
  const name = title || next.sentSheetName || turnRequest(next).text
  const said = firstWords(next.reply.body)
  return {
    title: `${agentName(next.reply.agent || next.agent || next.deliveredTo || 'An agent')} finished`,
    body: [cut(name, 60) || 'Your work order', ...(said ? [cut(said, 140)] : [])].join('\n'),
  }
}
