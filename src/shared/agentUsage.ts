/**
 * How much of each client's plan limits is used, for the /usage command.
 * Each client is read the way it allows without spending a request
 * (electron/agentUsage.ts); these parsers turn what it prints into windows.
 * Their inputs are the shapes captured from real installs on 2026-11-12
 * (Claude Code 2.1.322, Codex 0.162.1, agy 1.5.6) 2026-12-02 (agy 1.5.22) and
 * 2026-12-22 (Copilot 1.0.129).
 */

export interface UsageWindow {
  /** "5-hour", "Weekly", "Weekly (Gemini models)". */
  label: string
  /** 0 to 100. */
  usedPercent: number
  /** When the window resets, as an ISO time, when the client says. */
  resetsAt?: string
  /** A reset the client gave as text only ("Nov 14, 3:59am (America/New_York)"). */
  resetsText?: string
}

export interface ClientUsage {
  hostId: string
  label: string
  /** read: windows below; text: the client's own words (unparsed); none: it gives no numbers here. */
  state: 'read' | 'text' | 'none' | 'error'
  windows: UsageWindow[]
  plan?: string
  /** The client's own /usage output, when Ambio cannot read its shape. */
  text?: string
  /** Where the numbers came from, or where to look when there are none. */
  note: string
}

/** A window this full is called out. */
export const USAGE_WARNING_PERCENT = 80

export const usageWarning = (usage: ClientUsage) => usage.windows.some(limit => limit.usedPercent >= USAGE_WARNING_PERCENT)

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value * 10) / 10))

/**
 * `claude -p "/usage"`: lines such as
 * "Current session: 55% used, resets Nov 12, 4:29am (America/New_York)", with
 * Claude Code's own separator (a middle dot) where this has the comma.
 */
export function parseClaudeUsage(text: string): UsageWindow[] {
  const windows: UsageWindow[] = []
  for (const line of text.split(/\r?\n/)) {
    const found = /^\s*(Current [^:]+):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*\S\s*resets\s+(.+?))?\s*$/i.exec(line)
    if (!found) continue
    const name = found[1].replace(/^Current\s+/i, '')
    const label = /^session$/i.test(name) ? '5-hour session' : name.replace(/^week\b/i, 'Weekly').replace(/\s*\(all models\)/i, '')
    windows.push({ label, usedPercent: clamp(Number(found[2])), ...(found[3] ? { resetsText: found[3].trim() } : {}) })
  }
  return windows
}

/** `agy usage --json` (or `agy -p "/usage" --output-format stream-json`): the command's groups of weekly and 5-hour buckets. */
export function parseAntigravityUsage(output: string): UsageWindow[] {
  for (const line of output.split(/\r?\n/)) {
    let event: any
    try { event = JSON.parse(line) } catch { continue }
    const data = event?.command?.data ?? event?.result?.command?.data
    if (!Array.isArray(data?.groups)) continue
    return data.groups.flatMap((group: any) => (Array.isArray(group?.buckets) ? group.buckets : []).flatMap((bucket: any) => {
      if (typeof bucket?.remaining_fraction !== 'number') return []
      const span = bucket.window === '5h' ? '5-hour' : bucket.window === 'weekly' ? 'Weekly' : String(bucket.name ?? bucket.window ?? 'Limit')
      return [{ label: `${span} (${String(group.name ?? 'models')})`, usedPercent: clamp((1 - bucket.remaining_fraction) * 100), ...(typeof bucket.reset_time === 'string' ? { resetsAt: bucket.reset_time } : {}) }]
    }))
  }
  return []
}

/** Codex App Server `account/rateLimits/read`: primary and secondary windows. */
export function parseCodexUsage(result: any): { windows: UsageWindow[]; plan?: string } {
  const limits = result?.rateLimits
  if (!limits) return { windows: [] }
  const windowsOf = (entry: any): UsageWindow[] => {
    if (typeof entry?.usedPercent !== 'number') return []
    const minutes = Number(entry.windowDurationMins)
    const label = minutes === 300 ? '5-hour' : minutes === 10080 ? 'Weekly' : minutes ? `${Math.round(minutes / 60)}-hour` : 'Limit'
    return [{ label, usedPercent: clamp(entry.usedPercent), ...(typeof entry.resetsAt === 'number' ? { resetsAt: new Date(entry.resetsAt * 1000).toISOString() } : {}) }]
  }
  const plan = typeof limits.planType === 'string' && limits.planType ? limits.planType.charAt(0).toUpperCase() + limits.planType.slice(1) : undefined
  return { windows: [...windowsOf(limits.primary), ...windowsOf(limits.secondary)], ...(plan ? { plan } : {}) }
}

/**
 * Copilot's `account.getQuota`: what agent requests draw on, and chat where a
 * plan limits it. Editor completions are not something Ambio uses.
 */
export function parseCopilotUsage(result: any): UsageWindow[] {
  return [['premium_interactions', 'Monthly allowance'], ['chat', 'Chat, monthly']].flatMap(([key, label]) => {
    const quota = result?.quotaSnapshots?.[key]
    if (!quota || quota.isUnlimitedEntitlement || !(quota.entitlementRequests > 0) || typeof quota.remainingPercentage !== 'number') return []
    return [{ label, usedPercent: clamp(100 - quota.remainingPercentage), ...(typeof quota.resetDate === 'string' ? { resetsAt: quota.resetDate } : {}) }]
  })
}

/** Where a client keeps its limits when it gives Ambio no numbers. */
export const USAGE_ELSEWHERE: Record<string, string> = {
  grok: 'Grok Build has no usage command; your weekly pool is in your xAI account’s usage and billing view.',
  muse: 'Muse Code has no usage command; your plan’s prompts per 5 hours are shown in your Meta account.',
  'cursor-cli': 'Cursor shows your plan meters with /usage in its own interactive session.',
  'devin-cli': 'Devin shows your ACU quota with /usage in its own session, and at app.devin.ai/settings/usage.',
}
