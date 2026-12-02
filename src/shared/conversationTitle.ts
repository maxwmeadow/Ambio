/**
 * Conversation titles. On a conversation's first turn Ambio asks the agent to
 * open its reply with a short title in a tag. The tag is taken out of every
 * piece of text the agent writes (whole messages and text still streaming) at
 * the one place Ambio reads it, so the title never appears in a reply, a
 * report, Review Changes or the turns handed to the next agent. A name the
 * agent's own app gives the session (Codex, Claude Code) replaces it, and a
 * name the person gives the conversation wins over both.
 */

const OPEN = '<ambio-title>'
const CLOSE = '</ambio-title>'
const TITLE_MAX = 80

export type ConversationTitleSource = 'agent' | 'native'

/** Added to the first turn's prompt. Never shown to the person. */
export const TITLE_INSTRUCTION = `## Conversation title

This is the first turn of a new conversation. Begin your reply with a title for the conversation, 3 to 6 words naming the task, alone on the first line as ${OPEN}Title here${CLOSE}. Ambio removes that line before anyone reads your reply. Write the rest of your reply as usual and do not mention the title.`

/** A title as a person reads it: one line, no markdown or quotes around it, not too long. */
export function cleanTitle(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').replace(/^[\s"'`*_#]+|[\s"'`*_.]+$/g, '').trim()
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…` : flat
}

/**
 * The text with any title tag taken out, and the first title it held.
 * `live` text is still being written, so a tag that has begun but not ended is
 * held back too, down to its first character, rather than flash on screen.
 */
export function hideTitle(text: string, live = false): { text: string; title?: string } {
  if (!text.includes('<')) return { text }
  let title: string | undefined
  let shown = text.replace(/`?<ambio-title>([\s\S]*?)<\/ambio-title>`?[ \t]*(\r?\n)?/gi, (_match, inner: string) => {
    const clean = cleanTitle(inner)
    if (!title && clean) title = clean
    return ''
  })
  const open = shown.toLowerCase().indexOf('<ambio-title')
  if (open >= 0) shown = shown.slice(0, open).replace(/`$/, '')
  else if (live) {
    for (let length = Math.min(OPEN.length - 1, shown.length); length > 0; length--) {
      const tail = shown.slice(-length).toLowerCase()
      if (OPEN.startsWith(tail)) { shown = shown.slice(0, -length).replace(/`$/, ''); break }
    }
  }
  if (shown === text) return { text }
  return { text: shown.replace(/^\s+/, ''), ...(title ? { title } : {}) }
}
