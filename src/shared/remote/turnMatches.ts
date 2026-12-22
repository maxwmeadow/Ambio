/**
 * Where a search's words appear in a conversation as the phone shows it: its
 * requests, its answers and the rows of its activity, in reading order.
 */
import { clientLabel } from '../agentDelivery.ts'
import { forkedRequest } from '../conversationFork.ts'
import { findMatches, type SearchPart } from '../conversationSearch.ts'
import { remoteWorkItems, turnEnding, turnWork } from '../turnPresentation.ts'
import { activityRows, type ActivityRow } from './activity.ts'
import { splitReply } from './messages.ts'
import type { TurnState } from './projection.ts'

export interface TurnMatch {
  turnId: string
  part: Exclude<SearchPart, 'title'>
  /** Which match in the message it is. A row of activity counts once. */
  nth: number
  /** The row of activity. */
  row?: string
}

/** What a screen lights up: every match, and the one it is at. */
export interface Marks { query: string; at?: number }

export const matchKey = (match: TurnMatch) => [match.turnId, match.part, match.row ?? '', match.nth].join('/')

/** The words a row of activity shows. Reasoning is not searched, as in the index. */
export function rowText(row: ActivityRow): string {
  if (row.message) return row.message.kind === 'thinking' ? '' : row.message.text
  return row.steps.map(step => [step.fullName ?? step.name, step.about].filter(Boolean).join('\n')).join('\n')
}

/** The matches in one turn. `readable`: an answer as the screen shows it, without its markup. */
export function turnMatches(turn: TurnState, query: string, readable: (text: string, rootPath?: string) => string): TurnMatch[] {
  const found = (part: TurnMatch['part'], text: string): TurnMatch[] => findMatches(text, query).map((_, nth) => ({ turnId: turn.id, part, nth }))
  const answer = turn.ended?.answer?.trim() || undefined
  const items = remoteWorkItems(turn.items)
  const ending = turnEnding({ agent: clientLabel(turn.route.client), outcome: turn.ended?.outcome, answered: !!answer, failure: turn.ended?.failure, items, detail: turn.ended?.detail })
  const rows = activityRows(turnWork(items, { answer, ending, settling: !turn.ended }), turn.rootPath, !turn.ended)
  return [
    ...found('request', splitReply(forkedRequest(turn.request.text).text).body),
    ...rows.flatMap((row): TurnMatch[] => findMatches(rowText(row), query).length ? [{ turnId: turn.id, part: 'step', nth: 0, row: row.key }] : []),
    ...(answer ? found('reply', readable(answer, turn.rootPath)) : []),
  ]
}

/** The match a search result was opened for: in its turn, in the part that matched when that is shown. */
export function landing(matches: readonly TurnMatch[], turnId: string, part: SearchPart): TurnMatch | undefined {
  const inside = matches.filter(match => match.turnId === turnId)
  return inside.find(match => match.part === part) ?? inside[0]
}

export interface MarkedRun { text: string; nth?: number }

/**
 * A message's text, in the pieces a screen draws it in, split where the query
 * matches: a match can run through several pieces ("**usage** reset").
 */
export function markPieces(pieces: readonly string[], query: string): MarkedRun[][] {
  const ranges = findMatches(pieces.join(''), query).flatMap((match, nth) => match.map(([start, end]) => ({ start, end, nth })))
  let from = 0
  return pieces.map(text => {
    const to = from + text.length
    const runs: MarkedRun[] = []
    let at = from
    for (const { start, end, nth } of ranges) {
      const first = Math.max(start, at), last = Math.min(end, to)
      if (first >= last) continue
      if (first > at) runs.push({ text: text.slice(at - from, first - from) })
      runs.push({ text: text.slice(first - from, last - from), nth })
      at = last
    }
    if (at < to || !runs.length) runs.push({ text: text.slice(at - from) })
    from = to
    return runs
  })
}
