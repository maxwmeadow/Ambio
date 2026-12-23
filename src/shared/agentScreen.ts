/**
 * The `screen` tool: an agent sees what the person has open in Ambio, opens
 * something for them, and reads their Terminal panel. The main process asks
 * the window (electron/agentScreen.ts); the window answers
 * (src/renderer/app/agentScreen.ts).
 */

export const SCREEN_KINDS = ['system', 'sheet', 'infra', 'file', 'file_on_map', 'changes'] as const
export type ScreenKind = typeof SCREEN_KINDS[number]

export interface ScreenRequest {
  ticket: string
  workspaceId: string
  /** The conversation that asks. */
  threadId: string
  op: 'look' | 'open' | 'terminal'
  kind?: ScreenKind
  /** A name or id; for a file, its path in the project. */
  target?: string
  line?: number
  endLine?: number
  /** terminal: which tab, counted from 1; the one in front by default. */
  tab?: number
  /** terminal: how many of the last lines. */
  lines?: number
}

export type ScreenReply = { result: Record<string, unknown> } | { error: string }

export const TERMINAL_LINES = 100
export const TERMINAL_MAX_LINES = 500
const TERMINAL_CHARS = 24_000

/** The last lines of a terminal, without the empty screen below its prompt. */
export function terminalTail(lines: readonly string[], count = TERMINAL_LINES): { text: string; earlier: number } {
  let end = lines.length
  while (end > 0 && !lines[end - 1].trim()) end--
  let start = Math.max(0, end - Math.min(Math.max(1, Math.floor(count) || TERMINAL_LINES), TERMINAL_MAX_LINES))
  let size = 0
  for (let at = end - 1; at >= start; at--) {
    size += lines[at].length + 1
    // The last line always shows, cut if it alone is too long.
    if (size > TERMINAL_CHARS && at < end - 1) { start = at + 1; break }
  }
  return { text: lines.slice(start, end).map(line => line.trimEnd()).join('\n').slice(-TERMINAL_CHARS), earlier: start }
}

export interface Named { id: string; name: string; /** Tells two of the same name apart. */ within?: string }

/**
 * The one thing a name or id means. Two that fit are the agent's to choose
 * between, so the error names them.
 */
export function namedTarget<T extends Named>(items: readonly T[], wanted: string, what: string): T {
  const exact = items.find(item => item.id === wanted)
  if (exact) return exact
  // A system may be given by its path on the map, "Platform API > Billing".
  const key = (value: string) => value.trim().toLowerCase().replace(/\s*>\s*/g, ' > ')
  const full = (item: T) => key(item.within ? `${item.within} > ${item.name}` : item.name)
  const found = items.filter(item => key(item.name) === key(wanted))
  const matches = found.length ? found : items.filter(item => full(item) === key(wanted) || full(item).endsWith(` > ${key(wanted)}`))
  if (matches.length === 1) return matches[0]
  if (!matches.length) throw new Error(`There is no ${what} named "${wanted}".`)
  throw new Error(`More than one ${what} is named "${wanted}". Use an id: ${matches.slice(0, 8).map(item => `${item.id}${item.within ? ` (in ${item.within})` : ''}`).join(', ')}.`)
}

/** A project file by its path, or by the end of its path when only one fits. */
export function fileTarget<T extends { relPath: string }>(files: readonly T[], wanted: string): T | undefined {
  const key = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '')
  const path = key(wanted)
  const exact = files.find(file => key(file.relPath) === path) ?? files.find(file => key(file.relPath).toLowerCase() === path.toLowerCase())
  if (exact) return exact
  const ending = files.filter(file => key(file.relPath).toLowerCase().endsWith(`/${path.toLowerCase()}`))
  if (ending.length > 1) throw new Error(`More than one file ends in "${wanted}": ${ending.slice(0, 8).map(file => key(file.relPath)).join(', ')}.`)
  return ending[0]
}
