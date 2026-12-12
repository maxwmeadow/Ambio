/**
 * The whole relay's usage today, against the global daily spending limit:
 * one Durable Object, internal only. Past the limit, new phone sessions are
 * refused until tomorrow (UTC). This guards Ambio's bill, apart from any
 * account's allowance (the accounts service keeps those).
 */

/** The Workers types used here, declared so the repository's type check needs no Workers package. */
export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
}
export interface DurableObjectNamespace { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request | string, init?: RequestInit): Promise<Response> } }

export interface LedgerEnv {
  LEDGER: DurableObjectNamespace
  /** The global daily limit on frames phones send (what Durable Objects bill), past which new sessions are refused. */
  DAILY_FRAME_LIMIT?: string
}

/** About $0.15 of Durable Object messages a day at Cloudflare's price. */
const DEFAULT_DAILY_FRAME_LIMIT = 20_000_000

interface LedgerDay { day: string; frames: number; bytes: number; sessions: number }

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const num = (value: unknown) => (typeof value === 'number' && value > 0 && Number.isFinite(value) ? Math.round(value) : 0)

export class Ledger {
  private readonly storage: DurableObjectStorage
  private readonly env: LedgerEnv
  constructor(ctx: { storage: DurableObjectStorage }, env: LedgerEnv) {
    this.storage = ctx.storage
    this.env = env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const day = new Date().toISOString().slice(0, 10)
    const stored = await this.storage.get<LedgerDay>('today')
    let today = stored?.day === day ? stored : { day, frames: 0, bytes: 0, sessions: 0 }
    if (url.pathname === '/charge' && request.method === 'POST') {
      const { frames, bytes, sessions } = await request.json() as Partial<LedgerDay>
      today = { day, frames: today.frames + num(frames), bytes: today.bytes + num(bytes), sessions: today.sessions + num(sessions) }
      await this.storage.put('today', today)
      // The last days' totals stay for the pilot's cost per active user.
      await this.storage.put(`day:${day}`, today)
    }
    const limit = Number(this.env.DAILY_FRAME_LIMIT) || DEFAULT_DAILY_FRAME_LIMIT
    return json({ ...today, limit, open: today.frames < limit })
  }
}

export const ledgerStub = (env: LedgerEnv) => env.LEDGER.get(env.LEDGER.idFromName('global'))
