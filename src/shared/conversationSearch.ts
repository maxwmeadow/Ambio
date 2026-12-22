/**
 * How conversation search compares text, the same in the host's index
 * (host/search/searchIndex.ts), in the results and where a conversation opens
 * at its match: case, accents and runs of white space do not matter. Pure: no
 * DOM, no Node (the phone bundles it).
 */

/** Where in a conversation a hit is. A step is what the agent wrote or ran before its reply. */
export type SearchPart = 'title' | 'request' | 'reply' | 'step'

/** One conversation that matches, at its best and newest match. */
export interface ConversationHit {
  workspaceId: string
  /** As the host knows it: an Ambio chat conversation is `chat:<id>`. */
  conversationId: string
  title: string
  client: string
  /** When the matching turn was sent; for a title, when the conversation last did something. */
  at: number
  /** The turn that matches; none for a title. */
  turnId?: string
  part: SearchPart
  /** The words around the match; the start of the conversation for a title. */
  snippet: string
}

export const SEARCH_QUERY_MAX = 200
const SNIPPET_LENGTH = 200

export interface FoldedText {
  text: string
  /** For each folded character, where it starts and ends in the original; unset when they are the same. */
  starts?: number[]
  ends?: number[]
}

/** Text as search compares it, and where each folded character came from. */
export function foldText(original: string): FoldedText {
  if (/^[\x20-\x7e]*$/.test(original) && !original.includes('  ')) return { text: original.toLowerCase() }
  let text = ''
  const starts: number[] = [], ends: number[] = []
  let at = 0
  for (const char of original) {
    const end = at + char.length
    const code = char.charCodeAt(0)
    if (/\s/.test(char)) {
      if (text.endsWith(' ')) ends[ends.length - 1] = end
      else { text += ' '; starts.push(at); ends.push(end) }
    } else {
      const folded = code < 128 ? char.toLowerCase() : char.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase().replace(/[\u0300-\u036f]/g, '')
      // A combining accent written on its own belongs to the letter before it.
      if (!folded && ends.length) ends[ends.length - 1] = end
      for (let index = 0; index < folded.length; index++) { starts.push(at); ends.push(end) }
      text += folded
    }
    at = end
  }
  return { text, starts, ends }
}

/** What was typed, folded; and its words, without repeats. */
export function searchTerms(query: string): { phrase: string; words: string[] } {
  const phrase = foldText(query.slice(0, SEARCH_QUERY_MAX)).text.trim()
  return { phrase, words: [...new Set(phrase.split(' ').filter(Boolean))].slice(0, 12) }
}

export type TextRange = [start: number, end: number]

function occurrences(folded: FoldedText, needle: string): TextRange[] {
  const found: TextRange[] = []
  for (let at = folded.text.indexOf(needle); at >= 0; at = folded.text.indexOf(needle, at + needle.length)) {
    const last = at + needle.length - 1
    found.push([folded.starts?.[at] ?? at, folded.ends?.[last] ?? last + 1])
  }
  return found
}

/**
 * The matches in one message, each as the ranges it lights up: every place
 * the query appears as typed, or else, when all its words appear, one match
 * that lights them all.
 */
export function findMatches(text: string, query: string): TextRange[][] {
  const { phrase, words } = searchTerms(query)
  if (!phrase) return []
  const folded = foldText(text)
  const whole = occurrences(folded, phrase)
  if (whole.length) return whole.map(range => [range])
  if (words.length < 2) return []
  const each = words.map(word => occurrences(folded, word))
  if (each.some(ranges => !ranges.length)) return []
  // Words can overlap ("use", "user"): one lit range covers both.
  const merged: TextRange[] = []
  for (const [start, end] of each.flat().sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return [merged]
}

/** A line or two around the first match, cut at words. */
export function searchSnippet(text: string, query: string, length = SNIPPET_LENGTH): string {
  const first = findMatches(text, query)[0]?.[0]
  const at = first?.[0] ?? 0
  // Mostly what follows the match, with enough before it to read as a sentence.
  let start = Math.max(0, at - Math.floor(length / 4))
  if (start > 0) {
    const space = text.slice(start, at).search(/\s/)
    if (space >= 0) start += space + 1
  }
  let end = Math.min(text.length, Math.max(start + length, first?.[1] ?? 0))
  if (end < text.length) {
    const space = text.slice(0, end).search(/\s\S*$/)
    if (space > (first?.[1] ?? start)) end = space
  }
  const flat = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${flat}${end < text.length ? '…' : ''}`
}

/** Text split where the query matches, for a view to light up. */
export function markedText(text: string, query: string): { text: string; hit: boolean }[] {
  const pieces: { text: string; hit: boolean }[] = []
  let at = 0
  for (const [start, end] of findMatches(text, query).flat()) {
    if (start > at) pieces.push({ text: text.slice(at, start), hit: false })
    pieces.push({ text: text.slice(start, end), hit: true })
    at = end
  }
  if (at < text.length || !pieces.length) pieces.push({ text: text.slice(at), hit: false })
  return pieces
}
