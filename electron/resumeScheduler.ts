import fs from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentFailure } from '../src/shared/agentFailure.ts'
import type { ClientUsage } from '../src/shared/agentUsage.ts'
import type { ResumeEntry, ResumeState } from '../src/shared/agentResume.ts'

/**
 * Continues a conversation by itself once the agent's usage resets
 * (docs/AGENT_TEAMS_PLAN.md §6.3). One schedule for every client: a known
 * reset fires a minute after it; an unknown one is checked against the
 * client's /usage reading with a growing wait, and given up after a day.
 * The schedule is a file, so a restart keeps it.
 */

const MINUTE = 60_000
/** Waits between checks when the reset time is not known. */
const BACKOFF = [15, 30, 60, 120, 240].map(minutes => minutes * MINUTE)
const GIVE_UP = 24 * 60 * MINUTE
/** A reset is not always exact to the second. */
const AFTER_RESET = MINUTE

export interface ResumeOptions {
  file: string
  /** Continue the conversation with a new turn. Throws when it cannot. */
  resume(entry: ResumeEntry): Promise<void>
  /** The client's plan limits, when it can read them without a model turn. */
  usage?(hostId: string): Promise<ClientUsage | undefined>
  /** The conversation is working (a person sent something meanwhile). */
  working?(entry: ResumeEntry): boolean
  changed?(state: ResumeState): void
  now?(): number
}

export interface ScheduleInput {
  workspaceId: string
  kind: ResumeEntry['kind']
  threadId: string
  client: string
  clientLabel?: string
  model?: string
  thinking?: string
  access?: string
  failure: AgentFailure
  /** The turn that ran out; a later turn in the conversation cancels this. */
  failedTurn: string
  /** Team entries say which session and task to continue. */
  team?: ResumeEntry['team']
}

export class ResumeScheduler {
  private state: ResumeState = { enabled: true, entries: [] }
  private timer?: ReturnType<typeof setTimeout>
  private firing = new Set<string>()
  private readonly options: ResumeOptions

  constructor(options: ResumeOptions) {
    this.options = options
    try {
      const saved = JSON.parse(fs.readFileSync(options.file, 'utf8')) as ResumeState
      if (saved && Array.isArray(saved.entries)) this.state = { enabled: saved.enabled !== false, entries: saved.entries.filter(valid) }
    } catch { /* no schedule yet */ }
    this.arm()
  }

  private now() { return this.options.now?.() ?? Date.now() }

  get enabled() { return this.state.enabled }
  setEnabled(enabled: boolean) {
    this.state.enabled = enabled
    // Switching it back on picks up conversations that ran out meanwhile.
    this.state.entries = this.state.entries.map(entry => entry.state === 'off' && enabled ? { ...entry, state: 'scheduled' as const } : entry)
    this.save()
    this.arm()
  }

  list(workspaceId?: string): ResumeEntry[] {
    return this.state.entries.filter(entry => !workspaceId || entry.workspaceId === workspaceId).map(entry => ({ ...entry }))
  }

  /** Plan a resume for a turn that ran out of usage. Returns the entry, or undefined when switched off. */
  schedule(input: ScheduleInput): ResumeEntry | undefined {
    if (input.failure.class !== 'usage_limit') return undefined
    const now = this.now()
    const resetAt = input.failure.resetAt && Date.parse(input.failure.resetAt) > now ? input.failure.resetAt : undefined
    const entry: ResumeEntry = {
      id: randomUUID(), workspaceId: input.workspaceId, kind: input.kind, threadId: input.threadId,
      client: input.client, ...(input.clientLabel ? { clientLabel: input.clientLabel } : {}),
      ...(input.model ? { model: input.model } : {}), ...(input.thinking ? { thinking: input.thinking } : {}),
      ...(input.access ? { access: input.access } : {}), ...(input.team ? { team: input.team } : {}),
      ...(resetAt ? { resetAt } : {}),
      nextCheckAt: resetAt ? Date.parse(resetAt) + AFTER_RESET : now + BACKOFF[0],
      attempts: 0, createdAt: now, failedTurn: input.failedTurn,
      state: this.state.enabled ? 'scheduled' : 'off',
    }
    // One plan per conversation: the newest failure replaces an older one.
    this.state.entries = [...this.state.entries.filter(item => !(item.workspaceId === entry.workspaceId && item.threadId === entry.threadId)), entry]
    this.save()
    this.arm()
    return { ...entry }
  }

  /** The person moved on (sent, stopped, deleted) or said not to continue. */
  cancel(workspaceId: string, threadId: string) {
    const before = this.state.entries.length
    this.state.entries = this.state.entries.filter(entry => !(entry.workspaceId === workspaceId && entry.threadId === threadId))
    if (this.state.entries.length !== before) { this.save(); this.arm() }
  }

  /** Cancel by conversation alone (Ambio chat ids are unique across projects). */
  cancelThread(threadId: string) {
    const entry = this.state.entries.find(item => item.threadId === threadId)
    if (entry) this.cancel(entry.workspaceId, entry.threadId)
  }

  cancelId(id: string) {
    const entry = this.state.entries.find(item => item.id === id)
    if (entry) this.cancel(entry.workspaceId, entry.threadId)
  }

  /** Continue now, without waiting for the reset. */
  async continueNow(id: string) {
    const entry = this.state.entries.find(item => item.id === id)
    if (!entry) throw new Error('Nothing is waiting to continue in this conversation.')
    await this.fire(entry, true)
  }

  private arm() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const due = this.state.entries.filter(entry => entry.state === 'scheduled').map(entry => entry.nextCheckAt)
    if (!this.state.enabled || !due.length) return
    // Long waits are re-armed in steps, so a sleeping laptop catches up on wake.
    const wait = Math.max(1000, Math.min(Math.min(...due) - this.now(), 10 * MINUTE))
    this.timer = setTimeout(() => { void this.tick() }, wait)
    this.timer.unref?.()
  }

  /** Look at every plan that is due. Exposed for tests and for waking from sleep. */
  async tick() {
    const now = this.now()
    for (const entry of this.state.entries.filter(item => item.state === 'scheduled' && item.nextCheckAt <= now)) {
      if (this.firing.has(entry.id)) continue
      if (this.options.working?.(entry)) { this.cancel(entry.workspaceId, entry.threadId); continue }
      if (!entry.resetAt) {
        // An unknown reset: continue only once the client's own reading says it can.
        const usage = await this.options.usage?.(entry.client).catch(() => undefined)
        const blocked = usage?.windows.find(window => window.usedPercent >= 100)
        if (blocked) {
          const reset = blocked.resetsAt && Date.parse(blocked.resetsAt) > now ? blocked.resetsAt : undefined
          this.update(entry.id, reset ? { resetAt: reset, nextCheckAt: Date.parse(reset) + AFTER_RESET }
            : this.backoff(entry, now))
          continue
        }
        if (!usage || usage.state !== 'read') {
          // No reading to go by: try the turn after the first wait; a turn that
          // still runs out ends quickly and reschedules itself.
          if (entry.attempts === 0 && now - entry.createdAt < BACKOFF[0]) { this.update(entry.id, this.backoff(entry, now)); continue }
        }
      }
      await this.fire(entry, false)
    }
    this.arm()
  }

  private backoff(entry: ResumeEntry, now: number): Partial<ResumeEntry> {
    const attempts = entry.attempts + 1
    if (now - entry.createdAt > GIVE_UP) return { state: 'gave-up', attempts }
    return { attempts, nextCheckAt: now + BACKOFF[Math.min(attempts, BACKOFF.length - 1)] }
  }

  private async fire(entry: ResumeEntry, forced: boolean) {
    this.firing.add(entry.id)
    try {
      // The plan is used up as it fires; a turn that runs out again plans a new one.
      this.state.entries = this.state.entries.filter(item => item.id !== entry.id)
      this.save()
      await this.options.resume(entry)
    } catch (error) {
      if (forced) throw error
      const now = this.now()
      // Could not start the turn (the client is busy or gone): keep trying a while.
      this.state.entries.push({ ...entry, ...this.backoff(entry, now), lastError: error instanceof Error ? error.message.slice(0, 300) : String(error) })
      this.save()
    } finally {
      this.firing.delete(entry.id)
      this.arm()
    }
  }

  private update(id: string, change: Partial<ResumeEntry>) {
    this.state.entries = this.state.entries.map(entry => entry.id === id ? { ...entry, ...change } : entry)
    this.save()
  }

  private save() {
    try {
      fs.mkdirSync(dirname(this.options.file), { recursive: true })
      const temp = `${this.options.file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), { mode: 0o600 })
      fs.renameSync(temp, this.options.file)
    } catch { /* the schedule still runs from memory */ }
    this.options.changed?.({ enabled: this.state.enabled, entries: this.list() })
  }

  dispose() { if (this.timer) clearTimeout(this.timer) }
}

function valid(entry: any): entry is ResumeEntry {
  return entry && typeof entry.id === 'string' && typeof entry.workspaceId === 'string' && typeof entry.threadId === 'string'
    && typeof entry.client === 'string' && typeof entry.nextCheckAt === 'number'
}
