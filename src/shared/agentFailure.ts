/**
 * Why an agent's turn stopped, in one shape for every client (docs/AGENT_TEAMS_PLAN.md §6).
 * Drivers that know their client's signals say so directly; everything else
 * goes through `classifyFailure`, so a client added later is covered too.
 */

export type AgentFailureClass = 'usage_limit' | 'auth' | 'provider' | 'transient' | 'other'

export interface AgentFailure {
  class: AgentFailureClass
  /** Plain words for the person. */
  message: string
  /** When the limit resets, as an ISO time, when known. */
  resetAt?: string
  /** Trying again later can work. */
  retryable: boolean
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// What only an exhausted plan or rate limit says. "limit" alone is too common
// (context limits, file limits), so each pattern carries its own subject.
const USAGE = [
  /\busage limit\b/i,
  /\brate[ -]?limit(?:ed|s)?\b/i,
  /\bhit your (?:\S+ )?limit\b/i,
  /\b(?:quota|credits?|tokens?)\s+(?:exhausted|exceeded|used up|ran out)\b/i,
  /\b(?:exceeded|exhausted|reached|ran out of|out of) (?:your |the )?(?:\S+ )?(?:quota|usage|credits?|limit|allowance)\b/i,
  /\blimit (?:reached|exceeded|hit)\b/i,
  /\bRESOURCE_EXHAUSTED\b/,
  /\bQUOTA_EXHAUSTED\b/,
  /\binsufficient_quota\b/,
  /\busageLimitExceeded\b/,
  /usage_limit/i,
  /\btoo many requests\b/i,
  /(?:^|[\s:(\[])429(?:[\s:)\]]|$)/,
  /\boverloaded_error\b/,
]
// Words that make the failure an account problem instead.
const AUTH = /\b(?:not (?:logged|signed) in|please run \/login|unauthori[sz]ed|invalid api key|authentication (?:failed|required)|failed to authenticate|oauth\b[^\n.]*\bexpired|401\b|sign in again)/i
const TRANSIENT = /\b(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up|network error|503|502|504|temporarily unavailable|service unavailable|timed out)\b/i

/** A failure from an error's text, with the reset time when it says one. */
export function classifyFailure(text: string, now = Date.now()): AgentFailure | undefined {
  const value = (text ?? '').trim()
  if (!value) return undefined
  if (AUTH.test(value)) return { class: 'auth', message: firstLine(value), retryable: false }
  if (USAGE.some(pattern => pattern.test(value))) {
    // Anthropic's "overloaded" is a busy service, not the person's plan.
    if (/\boverloaded_error\b/.test(value) && !/\b(?:usage|quota|limit)\b/i.test(value)) {
      return { class: 'transient', message: 'The service is busy. Try again shortly.', retryable: true }
    }
    const resetAt = parseResetAt(value, now)
    return { class: 'usage_limit', message: firstLine(value), retryable: true, ...(resetAt ? { resetAt } : {}) }
  }
  if (TRANSIENT.test(value)) return { class: 'transient', message: firstLine(value), retryable: true }
  return undefined
}

/**
 * Why a turn failed, from a reason Ambio already has in words (a launch
 * error, an agent's own error): classified when it can be, else as it was said.
 */
export function failureFrom(text: string, now = Date.now()): AgentFailure | undefined {
  const value = (text ?? '').trim()
  if (!value) return undefined
  return classifyFailure(value, now) ?? { class: 'other', message: firstLine(value), retryable: false }
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(Boolean)?.slice(0, 400) ?? text.slice(0, 400)
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * When a limit resets, from the wording clients use: "resets 10pm",
 * "resets Nov 12, 4:29am", "try again in 3h 20m", "in 45 minutes",
 * "at 2026-12-01T21:00:00Z", Unix seconds. Clock times are read in local
 * time and land in the future (tomorrow when today's has passed).
 */
export function parseResetAt(text: string, now = Date.now()): string | undefined {
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\b/.exec(text)
  if (iso) {
    const at = Date.parse(iso[1])
    if (Number.isFinite(at) && at > now - MINUTE) return new Date(at).toISOString()
  }
  const epoch = /\b(?:resets?|reset_at|resetsAt|retry[_ ]after)["':=\s]*(1\d{9})\b/i.exec(text)
  if (epoch) return future(Number(epoch[1]) * 1000, now)

  const relative = /\b(?:in|after)\s+((?:\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)[\s,]*(?:and\s+)?)+)/i.exec(text)
    ?? /\breset after\s+((?:\d+\s*[dhms]\s*)+)/i.exec(text)
  if (relative) {
    let ms = 0
    for (const part of relative[1].matchAll(/(\d+)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b/gi)) {
      const unit = part[2].toLowerCase()
      const amount = Number(part[1])
      ms += amount * (unit.startsWith('d') ? DAY : unit.startsWith('h') ? HOUR : unit.startsWith('s') ? 1000 : MINUTE)
    }
    if (ms > 0 && ms <= 31 * DAY) return new Date(now + ms).toISOString()
  }

  // "resets Nov 12, 4:29am", "resets on December 1 at 9 pm", "resets 10pm".
  const clock = /\bresets?\s+(?:on\s+|at\s+)?(?:(?:mon|tue|wed|thu|fri|sat|sun)\w*,?\s+)?(?:([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text)
  if (clock && (clock[5] || clock[4] || clock[1])) {
    const date = new Date(now)
    let hour = Number(clock[3])
    const minute = clock[4] ? Number(clock[4]) : 0
    const meridiem = clock[5]?.toLowerCase()
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
    if (hour > 23 || minute > 59) return undefined
    if (clock[1]) {
      const month = MONTHS.indexOf(clock[1].slice(0, 3).toLowerCase())
      if (month < 0) return undefined
      date.setMonth(month, Number(clock[2]))
    }
    date.setHours(hour, minute, 0, 0)
    let at = date.getTime()
    if (at <= now) at += clock[1] ? 365 * DAY : DAY
    return at - now <= 366 * DAY ? new Date(at).toISOString() : undefined
  }
  return undefined
}

function future(at: number, now: number): string | undefined {
  return Number.isFinite(at) && at > now - MINUTE && at - now <= 366 * DAY ? new Date(at).toISOString() : undefined
}

/** "10:00 pm", or "Tue 10:00 pm" beyond today, in the person's own time. */
export function resetWords(resetAt: string | undefined, now = Date.now()): string | undefined {
  if (!resetAt) return undefined
  const at = new Date(resetAt)
  if (Number.isNaN(at.getTime())) return undefined
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const sameDay = new Date(now).toDateString() === at.toDateString()
  return sameDay ? time : `${at.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`
}

/** The later of two failures' facts: a structured one wins over text. */
export function mergeFailure(primary: AgentFailure | undefined, fallback: AgentFailure | undefined): AgentFailure | undefined {
  if (!primary) return fallback
  if (!fallback) return primary
  return { ...fallback, ...primary, resetAt: primary.resetAt ?? fallback.resetAt }
}
