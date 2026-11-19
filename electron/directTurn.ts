import fs from 'node:fs'
import { attachmentOf } from '../src/shared/attachments.ts'
import { AGENT_RESPONSE_GUIDANCE } from '../src/shared/agentWorkflow.ts'
import type { DeliveryEvent } from '../src/shared/agentDelivery.ts'

/**
 * A turn an agent Ambio runs is given directly (DECISIONS 2026-11-16): the
 * request, what was attached to it, any sheet it carries and, when the host
 * does not continue its own session, the conversation so far, all in the
 * prompt. Ambio holds the request for the agent while it works and records
 * its final answer as the reply, so the agent never claims, renews or replies.
 */

/** One earlier exchange in the conversation, as archd gives it (db.ThreadTurn). */
export interface EarlierTurn {
  mode?: string
  request: string
  sheetName?: string
  status?: string
  reply?: string
  replyTruncated?: boolean
  agent?: string
  review?: string
  reviewNote?: string
}

/** The request as archd holds it, with what the agent needs from it. */
export interface TurnRequest {
  note: string
  mode?: string
  selection?: string
  sheetId?: string | null
  sentSheetName?: string
  /** The sheet and build spec sent with the request, in full. */
  context?: string
  /** The person's feedback when they asked for changes to an earlier answer. */
  review?: { decision: string; note: string }
  /** The answer that feedback is about. */
  priorReply?: string
  conversation?: EarlierTurn[]
  conversationOmitted?: number
}

/** Longest pasted text put in a prompt in full. */
const PASTED_TEXT_LIMIT = 200_000
/** Longest sheet context put in a prompt; a larger sheet is read with Ambio's tools. */
const CONTEXT_LIMIT = 60_000

const MODE_RULES: Record<string, string> = {
  ask: 'This is a question. Answer it; do not change files or the architecture map.',
  propose: 'This is a request for a plan. Do not change files. Draw the plan on an Ambio sheet so the person can review it, and tell them what to review.',
  build: 'This is a build. Make the change. Ambio records what you change for the person to review, so you do not need to list files or checks; say what you did, what you could not do and anything they should look at.',
}

/** What a reference on the map or from this computer says, as a line for the agent. */
function describeTarget(reference: string): string {
  const attached = attachmentOf(reference)
  if (attached) {
    if (attached.kind === 'text') {
      let text = ''
      try { text = fs.readFileSync(attached.path, 'utf8') } catch { return `- Pasted text (missing; it was at ${attached.path})` }
      return `- Pasted text:\n\n${text.length > PASTED_TEXT_LIMIT ? `${text.slice(0, PASTED_TEXT_LIMIT)}\n[truncated; the full text is at ${attached.path}]` : text}`
    }
    const missing = fs.existsSync(attached.path) ? '' : ' (missing)'
    return `- ${attached.kind === 'folder' ? 'Folder' : attached.kind === 'image' ? 'Image' : 'File'} ${attached.path}${missing}`
  }
  try {
    const url = new URL(reference)
    const label = url.searchParams.get('label')
    const lines = url.searchParams.get('lines')
    const id = decodeURIComponent(url.pathname.slice(1))
    const kind = url.host === 'infra' ? 'infrastructure' : url.host
    return `- ${kind} ${label ? `"${label}"` : id}${label ? ` (${id})` : ''}${lines ? `, lines ${lines}` : ''}`
  } catch { return `- ${reference}` }
}

function targets(selection?: string): string[] {
  let references: unknown
  try { references = JSON.parse(selection || '[]') } catch { return [] }
  return Array.isArray(references) ? references.filter((item): item is string => typeof item === 'string').map(describeTarget) : []
}

function earlierTurns(turns: EarlierTurn[], omitted = 0): string {
  const lines = turns.map(turn => {
    const asked = `They asked${turn.mode ? ` (${turn.mode})` : ''}: ${turn.request.trim()}`
    const answered = turn.reply ? `\n${turn.agent ? `${turn.agent} answered` : 'Answered'}: ${turn.reply.trim()}${turn.replyTruncated ? ' [shortened]' : ''}` : '\n(No answer.)'
    const reviewed = turn.review === 'reopened' ? `\nThey asked for changes: ${turn.reviewNote ?? ''}` : turn.review === 'accepted' ? '\nThey accepted it.' : ''
    return `${asked}${answered}${reviewed}`
  })
  return `${omitted ? `(${omitted} earlier ${omitted === 1 ? 'turn' : 'turns'} left out.)\n\n` : ''}${lines.join('\n\n')}`
}

/** The whole prompt for one turn of a conversation, given to the agent directly. */
export function directTurnPrompt(request: TurnRequest, place: { projectName: string; projectRoot: string; checkoutPath?: string; withConversation: boolean; briefing?: string }): string {
  const parts: string[] = [AGENT_RESPONSE_GUIDANCE]
  parts.push(place.checkoutPath
    ? `You are working on "${place.projectName}" in its Git worktree at ${place.checkoutPath} (the project is at ${place.projectRoot}). Keep file operations in the worktree and keep its branch.`
    : `You are working on "${place.projectName}" at ${place.projectRoot}.`)
  // What the person changed on the map since this agent last worked here (electron/turnSessions.ts).
  if (place.briefing) parts.push(place.briefing)
  if (place.withConversation && request.conversation?.length) parts.push(`## The conversation so far\n\n${earlierTurns(request.conversation, request.conversationOmitted)}`)
  if (request.review?.decision === 'reopened') {
    parts.push(`## Changes requested\n\nThe person reviewed the earlier answer to this request and asked for changes:\n\n${request.review.note}${request.priorReply ? `\n\nThe earlier answer was:\n\n${request.priorReply}` : ''}`)
  }
  parts.push(`## Request\n\n${MODE_RULES[request.mode ?? 'build'] ?? MODE_RULES.build}\n\n${request.note.trim()}`)
  const attached = targets(request.selection)
  if (attached.length) parts.push(`## Attached\n\nRead each of these; files and folders may be outside the project.\n\n${attached.join('\n')}`)
  if (request.context?.trim()) {
    const context = request.context.trim()
    const sheet = request.sentSheetName ? ` "${request.sentSheetName}"` : ''
    parts.push(context.length > CONTEXT_LIMIT
      ? `## Sheet\n\nThis request carries the sheet${sheet}. It is too large to include here; read it with Ambio's edit_sheet (get, compare) and get_build_plan.`
      : `## Sheet${sheet}\n\nThe sheet as it was sent with this request. Read edit_sheet(compare) for how the code differs from it now.\n\n${context}`)
  }
  return parts.join('\n\n')
}

/** The agent's final answer in a turn: the last thing it wrote. */
export function turnAnswer(events: readonly DeliveryEvent[]): string {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.kind === 'text' && event.text?.trim()) return event.text.trim()
  }
  return ''
}
