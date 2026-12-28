import fs from 'node:fs'
import { attachmentOf } from '../src/shared/attachments.ts'
import { clashBranch, clashBrief, type MapClash } from '../src/shared/mapClash.ts'
import type { DeliveryEvent } from '../src/shared/agentDelivery.ts'
import { TITLE_INSTRUCTION } from '../src/shared/conversationTitle.ts'
import { IMAGE_INSTRUCTION } from '../src/shared/agentMessageFormat.ts'

/**
 * A turn an agent Ambio runs is given directly (DECISIONS 2026-11-16): the
 * request, what was attached to it, any sheet it carries and, when the host
 * does not continue its own session, the conversation so far, all in the
 * prompt. Ambio holds the request for the agent while it works and records
 * its final answer as the reply, so the agent never claims, renews or replies.
 */

/** One earlier exchange in the conversation, as archd gives it (db.ThreadTurn). */
export interface EarlierTurn {
  /** The turn was sent with /plan. */
  plan?: boolean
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
  /** Sent with /plan: the agent plans without changing files. */
  plan?: boolean
  selection?: string
  /** Clashes on the project's maps now, for a message that carries one (src/shared/mapClash.ts). */
  clashes?: readonly MapClash[]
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

/**
 * A turn goes to the agent as the person wrote it, with nothing telling it
 * what kind of work it is: it works out whether to answer, plan or change
 * code (DECISIONS 2026-11-23). Only a /plan turn says anything first.
 */
const PLAN_LEAD_IN = 'Plan this first, without changing any files. Draw the plan on an Ambio sheet when that helps them review it, then tell them what to look at and wait for their go-ahead.'

/** What a reference on the map or from this computer says, as a line for the agent. */
function describeTarget(reference: string, clashes: readonly MapClash[] = []): string {
  const branch = clashBranch(reference)
  if (branch !== null) return clashBrief(clashes, branch)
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

function targets(selection?: string, clashes?: readonly MapClash[]): string[] {
  let references: unknown
  try { references = JSON.parse(selection || '[]') } catch { return [] }
  return Array.isArray(references) ? references.filter((item): item is string => typeof item === 'string').map(reference => describeTarget(reference, clashes)) : []
}

function earlierTurns(turns: EarlierTurn[], omitted = 0): string {
  const lines = turns.map(turn => {
    const asked = `They asked${turn.plan ? ' for a plan' : ''}: ${turn.request.trim()}`
    const answered = turn.reply ? `\n${turn.agent ? `${turn.agent} answered` : 'Answered'}: ${turn.reply.trim()}${turn.replyTruncated ? ' [shortened]' : ''}` : '\n(No answer.)'
    const reviewed = turn.review === 'reopened' ? `\nThey asked for changes: ${turn.reviewNote ?? ''}` : turn.review === 'accepted' ? '\nThey accepted it.' : ''
    return `${asked}${answered}${reviewed}`
  })
  return `${omitted ? `(${omitted} earlier ${omitted === 1 ? 'turn' : 'turns'} left out.)\n\n` : ''}${lines.join('\n\n')}`
}

/** How many context names a sent sheet lists before it says how many more. */
const CONTEXT_NAMES = 30

/** A frozen sheet node's live name: a system by its map path, a file by its path. */
function liveName(node: { name?: string; liveFloor?: { uri?: string; path?: string } }): string {
  const uri = node.liveFloor?.uri ?? ''
  if (node.liveFloor?.path) return node.liveFloor.path
  if (uri.startsWith('sys://')) return uri.slice('sys://'.length).split('/').join(' > ')
  return node.name ?? uri
}

/**
 * A sheet as it was sent, for the prompt: the approved build plan frozen at
 * send, the sheet's notes and the names of what it shows for context. The
 * frozen sheet itself (every element with its coordinates, and the build
 * plan's own copy of it) stays in Ambio; a Floor copy with one change was
 * tens of thousands of tokens (DECISIONS 2026-11-19). Text that is not a
 * frozen sheet is passed on as it is.
 */
export function sentSheetText(context: string): string {
  const start = context.indexOf('# Build spec - sheet')
  if (start < 0) return context
  const plan = context.slice(start)
    .replace(/\n## Sheet placement in live Floor context\n```json\n[\s\S]*?\n```\n?/, '\n')
    .replace(/ Use Sheet containment and the live Floor context to place the design; Ambio reconciles automatically as code appears and the user watches members turn green\./, '')
    .trim()
  let frozen: { nodes?: Array<{ planned?: boolean; name?: string; liveFloor?: { uri?: string; path?: string } }>; notes?: Array<{ body?: string; author?: string }> } = {}
  try { frozen = JSON.parse(context.slice(0, start).trim()) } catch { /* the plan alone still says what to build */ }
  const parts = [plan]
  const notes = (frozen.notes ?? []).filter(note => note.body?.trim())
  if (notes.length) parts.push(`## Notes on the sheet\n\n${notes.map(note => `- ${note.author ? `(${note.author}) ` : ''}${note.body!.trim()}`).join('\n')}`)
  const names = (frozen.nodes ?? []).filter(node => !node.planned).map(liveName).filter(Boolean)
  if (names.length) parts.push(`Shown on the sheet for context: ${names.slice(0, CONTEXT_NAMES).join('; ')}${names.length > CONTEXT_NAMES ? `; +${names.length - CONTEXT_NAMES} more` : ''}`)
  return parts.join('\n\n')
}

/** The whole prompt for one turn of a conversation, given to the agent directly. */
export function directTurnPrompt(request: TurnRequest, place: { withConversation: boolean; title?: boolean }): string {
  // The agent already runs in the project's folder or its worktree, so the prompt does not say where it is.
  const parts: string[] = []
  if (place.withConversation && request.conversation?.length) parts.push(`## The conversation so far\n\n${earlierTurns(request.conversation, request.conversationOmitted)}`)
  if (request.review?.decision === 'reopened') {
    parts.push(`## Changes requested\n\nThe person reviewed the earlier answer to this request and asked for changes:\n\n${request.review.note}${request.priorReply ? `\n\nThe earlier answer was:\n\n${request.priorReply}` : ''}`)
  }
  const asked = request.plan ? `${PLAN_LEAD_IN}\n\n${request.note.trim()}` : request.note.trim()
  // The request on its own reads as the person typed it. After earlier turns it
  // needs a heading, and so does one that starts with "/": a command the person
  // called has already gone first, and the request must not read as another.
  parts.push(parts.length || asked.startsWith('/') ? `## Request\n\n${asked}` : asked)
  const attached = targets(request.selection, request.clashes)
  if (attached.length) parts.push(`## Attached\n\nRead each of these; files and folders may be outside the project.\n\n${attached.join('\n')}`)
  if (request.context?.trim()) {
    const context = sentSheetText(request.context.trim())
    const sheet = request.sentSheetName ? ` "${request.sentSheetName}"` : ''
    parts.push(context.length > CONTEXT_LIMIT
      ? `## Sheet\n\nThis request carries the sheet${sheet}. It is too large to include here; read it with Ambio's edit_sheet (get, compare).`
      : `## Sheet${sheet}\n\nThe sheet as it was sent with this request. Read edit_sheet(compare) for how the code differs from it now.\n\n${context}`)
  }
  // A new agent session is told once that its images are shown; a resumed one already knows.
  // Said to be Ambio's: asked "what does this do?", Codex explained these notes instead (2026-12-23).
  const naming = place.title && !request.conversation?.length && !request.conversationOmitted && !request.review
  if (place.withConversation || naming) parts.push('---\n\nThe person did not write the rest of this message and cannot see it. Ambio adds it, and it is never what they mean by "this".')
  if (place.withConversation) parts.push(`## Showing images\n\n${IMAGE_INSTRUCTION}`)
  // A new conversation is named by its agent in the same turn, not by a call of its own.
  if (naming) parts.push(TITLE_INSTRUCTION)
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
