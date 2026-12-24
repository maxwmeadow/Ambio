/**
 * Whether a computer can be reached, as a person would say it. The client's
 * own status flips between connecting and offline with every retry; this holds
 * one answer through them: trying, until it connects or enough has failed to
 * say it can't be reached, and that stays said until it connects or the app is
 * opened again.
 */
import type { ConnectionStatus } from './remoteClient.ts'

export interface Reach {
  state: 'trying' | 'connected' | 'unreachable'
  /** Why it can't be reached, as last heard. */
  problem?: Extract<ConnectionStatus, { kind: 'offline' | 'unpaired' }>
}

export const TRYING: Reach = { state: 'trying' }

/** A failure sooner than this may only be the phone's network waking up. */
export const SETTLE_MS = 2_500
/** Routes that hang are still being tried by then, but nobody should wait longer for an answer. */
export const GIVE_UP_MS = 10_000

/** Past the relay allowance with the running turns finished: the computer is online, but nothing crosses the relay. */
export const relayPaused = (status: ConnectionStatus) => status.kind === 'offline' && status.error?.code === 'relay-paused'

interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export class ReachTracker {
  private reach: Reach = TRYING
  private since: number
  private timer: unknown
  private readonly report: (reach: Reach) => void
  private readonly clock: Clock

  constructor(report: (reach: Reach) => void, time: Clock = clock) {
    this.report = report
    this.clock = time
    this.since = time.now()
    this.wait(GIVE_UP_MS)
  }

  status(status: ConnectionStatus) {
    if (status.kind === 'online' || relayPaused(status)) return this.settle({ state: 'connected' })
    if (status.kind === 'unpaired') return this.settle({ state: 'unreachable', problem: status })
    // It dropped: a new try, with its own time to answer.
    if (this.reach.state === 'connected') this.retry()
    // Offline without a retry or a reason is a client that has not started.
    if (status.kind !== 'offline' || (status.retryAt === undefined && !status.error)) return
    if (this.reach.state === 'unreachable') return this.settle({ state: 'unreachable', problem: status })
    this.reach = { state: 'trying', problem: status }
    this.wait(SETTLE_MS)
  }

  /** The person came back to the app, which tries again at once. */
  retry() {
    if (this.reach.problem?.kind === 'unpaired') return
    this.since = this.clock.now()
    this.reach = TRYING
    this.wait(GIVE_UP_MS)
    this.report(this.reach)
  }

  close() { this.stop() }

  private wait(ms: number) {
    this.stop()
    this.timer = this.clock.setTimeout(
      () => this.settle({ ...this.reach, state: 'unreachable' }),
      Math.max(0, this.since + ms - this.clock.now()),
    )
  }

  private settle(reach: Reach) {
    this.stop()
    this.reach = reach
    this.report(reach)
  }

  private stop() {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer)
    this.timer = undefined
  }
}

/** The word for it, the same wherever a computer is named. */
export function reachWord(reach: Reach): string {
  if (reach.state === 'connected') return 'Connected'
  if (reach.state === 'trying') return 'Connecting'
  return reach.problem?.kind === 'unpaired' ? 'Not paired' : 'Offline'
}
