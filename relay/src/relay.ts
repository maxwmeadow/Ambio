/**
 * The relay's core (docs/REMOTE_AND_MOBILE_PLAN.md §7.12): it lets a phone
 * reach a computer that is behind a router, without a VPN. Both connect out
 * to it; it pairs each phone connection with the computer's and forwards
 * text frames both ways.
 *
 * It is content-blind. Phones may send only Noise handshake and sealed
 * frames (src/shared/remote/secure.ts), so what it forwards is encrypted
 * end to end with keys it never sees. It stores nothing: it keeps in memory
 * which computers are connected and, for metering, how many frames and bytes
 * each one's sessions carried.
 *
 * Portable: no Node or Workers APIs. Adapters give it the sockets (`node.ts`
 * for Node and Docker; a Cloudflare Durable Object adapter later) and the
 * crypto (`webcrypto.ts`).
 *
 * A computer connects to `/v1/host/<hostId>` and proves it holds the key its
 * id is the hash of, by signing the relay's challenge. A phone connects to
 * `/v1/connect/<hostId>`. Between relay and computer, frames are envelopes:
 * relay to computer `challenge`, `ready`, `open` (a phone connected, as
 * channel `c`, from address tag `a`), `data` and `close`; computer to relay
 * `auth`, `data`, `close` and `ping`.
 */

export const RELAY_VERSION = 1

export interface RelayPeer {
  send(text: string): void
  close(code: number, reason: string): void
}

/** What a connection hands the relay: call these as its frames arrive and when it closes. */
export interface RelayEndpoint {
  message(text: string): void
  closed(): void
}

export interface RelayCrypto {
  /** The host id of a raw Ed25519 public key (base64url): its SHA-256, first 16 bytes, base64url. */
  hostId(key: string): Promise<string>
  verify(key: string, message: string, signature: string): Promise<boolean>
  /** A fresh random challenge. */
  nonce(): string
}

export interface RelayLimits {
  /** The largest frame either side may send, in characters. */
  maxFrame: number
  /** Phone connections one computer may have at once. */
  maxChannelsPerHost: number
  /** Seconds a computer has to sign the challenge. */
  authSeconds: number
}

export const DEFAULT_LIMITS: RelayLimits = { maxFrame: 256 * 1024, maxChannelsPerHost: 16, authSeconds: 10 }

export type RelayToHost =
  | { t: 'challenge'; v: number; nonce: string }
  /** `activityBundle`: the app it may push to. `alerts`: it also carries notifications. */
  | { t: 'ready'; activityBundle?: string; alerts?: boolean }
  /** Nothing receives this push token any more. */
  | { t: 'gone'; token: string }
  /** `limited`: the account's relay allowance is used; the computer refuses new messages on this channel. */
  | { t: 'open'; c: number; a: string; limited?: boolean }
  /** The account ran out while this channel was open: from now on it is limited. */
  | { t: 'limit'; c: number }
  | { t: 'data'; c: number; d: string }
  | { t: 'close'; c: number }

export type HostToRelay =
  | ActivityFrame
  | AlertFrame
  | { t: 'auth'; key: string; signature: string }
  | { t: 'data'; c: number; d: string }
  | { t: 'close'; c: number; code?: number; reason?: string }
  | { t: 'ping' }

/** The relay chooses the APNs topic and alert strings, never the host. */
export interface ActivityFrame {
  t: 'activity'
  token: string
  box: string
  event: 'update' | 'waiting' | 'end'
  expires: number
  /** A notification already says the agent waits, so the activity changes without a second one. */
  quiet?: boolean
}

/** A notification: its words are in the box, which only the phone opens. */
export interface AlertFrame {
  t: 'alert'
  token: string
  box: string
  kind: 'waiting' | 'finished' | 'failed'
  /** The same for alerts about one conversation, so the latest replaces the one before; says nothing else. */
  collapse: string
  expires: number
}

/** What a computer signs to sign in to the relay. */
export const hostAuthTranscript = (hostId: string, nonce: string) => `ambio-relay-host:${RELAY_VERSION}:${hostId}:${nonce}`

/** The relay route a phone uses for a computer. */
export const relayRoute = (relayUrl: string, hostId: string) => `${relayUrl.replace(/\/+$/, '')}/v1/connect/${hostId}`

/** Frames a phone may send: Noise handshake messages and sealed frames, nothing readable. */
export const sealedOnly = (text: string) => text.startsWith('{"t":"noise"') || text.startsWith('{"t":"sealed"')

/** Counts only: what the metered pilot needs to price the relay, nothing about content. */
export interface HostUsage { sessions: number; framesIn: number; framesOut: number; bytesIn: number; bytesOut: number }

interface HostSession {
  peer: RelayPeer
  channels: Map<number, RelayPeer>
  next: number
  usage: HostUsage
}

export const CLOSE = {
  replaced: 4409,
  hostOffline: 4404,
  busy: 4429,
  tooLarge: 1009,
  notSealed: 4400,
  unauthenticated: 4401,
  /** The hosted relay: the phone or computer must sign in to an Ambio account. */
  accountRequired: 4410,
  /** The account's relay allowance for the month is used, or it is blocked. */
  allowanceUsed: 4412,
  /** Sent by the computer, not the relay: past the allowance, the running turns finished. The computer is online. */
  relayPaused: 4416,
  /** The phone and the computer are signed in to different Ambio accounts. */
  accountMismatch: 4413,
  /** The relay reached its daily spending limit; new sessions wait for tomorrow. */
  capacity: 4503,
  /** Too many connections from one address. */
  rateLimited: 4429,
} as const

export class Relay {
  private readonly hosts = new Map<string, HostSession>()
  private readonly crypto: RelayCrypto
  private readonly limits: RelayLimits
  private readonly timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

  constructor(crypto: RelayCrypto, limits: Partial<RelayLimits> = {}, timers?: Relay['timers']) {
    this.crypto = crypto
    this.limits = { ...DEFAULT_LIMITS, ...limits }
    this.timers = timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }
  }

  /** Computers connected now. */
  get online(): string[] { return [...this.hosts.keys()] }

  /** Usage per connected computer since it connected. */
  usage(): Record<string, HostUsage> {
    return Object.fromEntries([...this.hosts].map(([id, session]) => [id, { ...session.usage }]))
  }

  /** A computer connected. It must sign the challenge before anything else. */
  connectHost(hostId: string, peer: RelayPeer): RelayEndpoint {
    const nonce = this.crypto.nonce()
    let session: HostSession | undefined
    let authenticating = false
    let gone = false
    const deadline = this.timers.set(() => { if (!session) peer.close(CLOSE.unauthenticated, 'Sign in first') }, this.limits.authSeconds * 1000)
    peer.send(JSON.stringify({ t: 'challenge', v: RELAY_VERSION, nonce } satisfies RelayToHost))
    return {
      message: text => {
        if (gone) return
        if (text.length > this.limits.maxFrame) return peer.close(CLOSE.tooLarge, 'Frame too large')
        let frame: HostToRelay
        try { frame = JSON.parse(text) } catch { return peer.close(CLOSE.notSealed, 'Unreadable frame') }
        if (!session) {
          if (frame.t !== 'auth' || authenticating) return peer.close(CLOSE.unauthenticated, 'Sign in first')
          authenticating = true
          void this.authenticate(hostId, nonce, frame).then(ok => {
            this.timers.clear(deadline)
            if (gone) return
            if (!ok) return peer.close(CLOSE.unauthenticated, 'This computer could not prove its key')
            // A computer that reconnects replaces its old connection and the phones on it.
            const old = this.hosts.get(hostId)
            if (old) this.dropHost(hostId, old, CLOSE.replaced, 'The computer connected again')
            session = { peer, channels: new Map(), next: 1, usage: { sessions: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 } }
            this.hosts.set(hostId, session)
            peer.send(JSON.stringify({ t: 'ready' } satisfies RelayToHost))
          })
          return
        }
        switch (frame.t) {
          case 'data': {
            const device = session.channels.get(frame.c)
            if (!device || typeof frame.d !== 'string') return
            session.usage.framesOut++
            session.usage.bytesOut += frame.d.length
            return device.send(frame.d)
          }
          case 'close': {
            const device = session.channels.get(frame.c)
            if (!device) return
            session.channels.delete(frame.c)
            return device.close(validCode(frame.code), typeof frame.reason === 'string' ? frame.reason.slice(0, 120) : '')
          }
          case 'ping': return
          default: return peer.close(CLOSE.notSealed, 'Unexpected frame')
        }
      },
      closed: () => {
        gone = true
        this.timers.clear(deadline)
        if (session && this.hosts.get(hostId) === session) this.dropHost(hostId, session, CLOSE.hostOffline, 'The computer disconnected from the relay')
      },
    }
  }

  /** A phone connected for a computer. `address` is an opaque tag of where from, for the computer's rate limits. */
  connectDevice(hostId: string, peer: RelayPeer, address: string): RelayEndpoint {
    const session = this.hosts.get(hostId)
    const ignore: RelayEndpoint = { message: () => {}, closed: () => {} }
    if (!session) { peer.close(CLOSE.hostOffline, 'The computer is not connected to the relay'); return ignore }
    if (session.channels.size >= this.limits.maxChannelsPerHost) { peer.close(CLOSE.busy, 'Too many connections to this computer'); return ignore }
    const c = session.next++
    session.channels.set(c, peer)
    session.usage.sessions++
    session.peer.send(JSON.stringify({ t: 'open', c, a: address } satisfies RelayToHost))
    return {
      message: text => {
        if (session.channels.get(c) !== peer) return
        if (text.length > this.limits.maxFrame) return this.dropDevice(session, c, CLOSE.tooLarge, 'Frame too large')
        if (!sealedOnly(text)) return this.dropDevice(session, c, CLOSE.notSealed, 'The relay carries only end-to-end encrypted sessions')
        session.usage.framesIn++
        session.usage.bytesIn += text.length
        session.peer.send(JSON.stringify({ t: 'data', c, d: text } satisfies RelayToHost))
      },
      closed: () => {
        if (session.channels.get(c) !== peer) return
        session.channels.delete(c)
        session.peer.send(JSON.stringify({ t: 'close', c } satisfies RelayToHost))
      },
    }
  }

  private async authenticate(hostId: string, nonce: string, frame: Extract<HostToRelay, { t: 'auth' }>): Promise<boolean> {
    if (typeof frame.key !== 'string' || typeof frame.signature !== 'string') return false
    try {
      return (await this.crypto.hostId(frame.key)) === hostId && (await this.crypto.verify(frame.key, hostAuthTranscript(hostId, nonce), frame.signature))
    } catch {
      return false
    }
  }

  private dropDevice(session: HostSession, c: number, code: number, reason: string) {
    const device = session.channels.get(c)
    if (!device) return
    session.channels.delete(c)
    device.close(code, reason)
    session.peer.send(JSON.stringify({ t: 'close', c } satisfies RelayToHost))
  }

  private dropHost(hostId: string, session: HostSession, code: number, reason: string) {
    this.hosts.delete(hostId)
    for (const device of session.channels.values()) device.close(CLOSE.hostOffline, 'The computer disconnected from the relay')
    session.channels.clear()
    if (code === CLOSE.replaced) session.peer.close(code, reason)
  }
}

/** Close codes a computer may ask for: the normal one and the application range. */
export const validCode = (code: unknown) => (typeof code === 'number' && (code === 1000 || (code >= 4000 && code < 5000)) ? code : 1000)
