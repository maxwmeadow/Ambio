/**
 * How full an agent's context window is, and when it compacted, in one shape
 * for every client that says. Pure: no DOM, no Node (the phone bundles it).
 */
export interface ContextPart { id: string; label: string; tokens: number }

export interface ContextReading {
  /** Tokens in the window now. */
  used: number
  /** Tokens the window holds. */
  window: number
  /** Where the agent compacts by itself, when it says. */
  compactsAt?: number
  /** What fills the window, where the agent breaks it down. */
  parts?: ContextPart[]
  /** The last model call, where that is all the agent breaks down. */
  last?: { input: number; cached: number; output: number }
  /** The agent is compacting now. */
  compacting?: boolean
}

/** Tokens in the window before and after a compaction, where the agent says. */
export interface Compaction { before?: number; after?: number }

const tokens = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/** A reading, or nothing when the agent does not know both numbers yet. */
export function contextReading(used: unknown, size: unknown, more: Pick<ContextReading, 'compactsAt' | 'parts' | 'last'> = {}): ContextReading | undefined {
  return tokens(used) && tokens(size) ? { used: tokens(used), window: tokens(size), ...more } : undefined
}

export const contextPercent = (reading: ContextReading) => Math.min(100, Math.round(reading.used / reading.window * 100))

/** high: close to where it compacts, or to the end of the window. full: nothing more fits. */
export function contextLevel(reading: ContextReading): 'normal' | 'high' | 'full' {
  if (reading.used >= reading.window * 0.98) return 'full'
  return reading.used >= (reading.compactsAt ?? reading.window * 0.9) * 0.9 ? 'high' : 'normal'
}

/** "840", "6.1K", "156K", "1M": short enough for a table and a sentence. */
export function tokenCount(count: number): string {
  if (count < 1000) return String(Math.round(count))
  const [value, unit] = count < 999_500 ? [count / 1000, 'K'] : [count / 1_000_000, 'M']
  return `${value < 100 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)}${unit}`
}

export const contextWords = (reading: ContextReading) => `${tokenCount(reading.used)} of ${tokenCount(reading.window)} tokens`

/** The line under the bar: that it compacts, or that it has to. */
export function contextLine(reading: ContextReading, agent: string): string | undefined {
  if (reading.compacting) return 'Compacting the conversation…'
  if (contextLevel(reading) === 'full') return `Full. ${agent} needs to compact to continue.`
  return reading.compactsAt ? `Compacts by itself at ${tokenCount(reading.compactsAt)}.` : undefined
}

/** The rows under it: each part and what is free, or the last model call. */
export function contextRows(reading: ContextReading): (ContextPart & { free?: boolean })[] {
  if (reading.parts?.length) return [...reading.parts, { id: 'free', label: 'Free', tokens: Math.max(0, reading.window - reading.used), free: true }]
  if (!reading.last) return []
  return [
    { id: 'read', label: 'Read by the last reply', tokens: reading.last.input },
    { id: 'cached', label: 'From cache', tokens: reading.last.cached },
    { id: 'written', label: 'Written', tokens: reading.last.output },
  ]
}

export function compactionNote(agent: string, { before, after }: Compaction): string {
  const change = tokens(before) && tokens(after) ? `: ${tokenCount(before!)} to ${tokenCount(after!)} tokens` : ''
  return `${agent} compacted the conversation${change}`
}

const PART_COLORS: Record<string, [light: string, dark: string]> = {
  system_prompt: ['#8a958d', '#9aa8a0'], system_tools: ['#6f8fa8', '#85a9c4'], mcp_tools: ['#9a7fc4', '#ab93d3'], mcp_instructions: ['#b9a5d6', '#c9b8e2'],
  custom_agents: ['#b5755c', '#cf8f75'], memory_files: ['#c9a35a', '#d9b76f'], skills: ['#7ab08f', '#8cc7a3'], messages: ['#2d625c', '#5fa595'],
}

/** A part's colour in light and dark, the same on the desktop and the phone. */
export const partColor = (id: string): [light: string, dark: string] => PART_COLORS[id] ?? PART_COLORS.system_prompt
