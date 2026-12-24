/**
 * The client runtime for a remote host (docs/REMOTE_AND_MOBILE_PLAN.md §9.2):
 * the phone uses it now, the desktop renderer from Phase B, so connection and
 * reconnect behaviour cannot diverge. It runs anywhere a WebSocket does; the
 * crypto, ids and socket are passed in.
 *
 * Its rules:
 * - one owner of retries per host, jittered capped backoff, reset only after
 *   the connection has stayed up;
 * - on foreground or a network change, `probe()` the connection; a socket
 *   that died while the phone was suspended gives no close event, so a probe
 *   that gets no answer replaces it;
 * - connection health and data freshness are separate: a followed stream
 *   keeps its last state and cursor while offline and is marked stale;
 * - reconnecting never resends a command. A command interrupted by a lost
 *   connection fails with `unavailable` and its request id; sending it again
 *   with the same id is safe (the host keeps a receipt per id).
 */
import { applyChange, type ConversationState } from '../projection.ts'
import type { CommittedChange, ConversationSummary } from '../changes.ts'
import {
  PROTOCOL_VERSION, authTranscript, challengeTranscript, isRelayRoute, pairingTranscript,
  type ClientFrame, type DeviceGrantsView, type ErrorCode, type FeedChange, type FeedState, type HostFrame, type HostInfo, type PairingLink, type StreamRef,
} from '../protocol.ts'
import type { KeyPair, NoiseCrypto } from '../noise.ts'
import { fromBase64url, pairingPsk, pairingTag, toBase64url } from '../secure.ts'
import { SecureSocket } from './secureSocket.ts'

/** What the client needs from the platform. */
export interface ClientPlatform {
  /** A WebSocket constructor: the global one in Node 22+, browsers and React Native. */
  WebSocket: new (url: string) => WebSocketLike
  /** The device's Ed25519 pairing key. */
  devicePublicKey: string
  sign(message: string): Promise<string>
  verify(publicKey: string, message: string, signature: string): Promise<boolean>
  hmacSha256(key: string, message: string): Promise<string>
  newId(): string
  /** The URL to open for a route: the phone adds its relay account token to relay routes. */
  routeUrl?: (route: string) => string
  /** Noise primitives and this device's static key, for end-to-end sessions. Without them only plain routes work. */
  noise?: { crypto: NoiseCrypto; keyPair: KeyPair }
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  random?: () => number
}

export interface WebSocketLike {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((event: unknown) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
}

/** A host this device is paired with: what it pinned and how to reach it. */
export interface PairedHost {
  host: HostInfo
  deviceId: string
  routes: string[]
  /** The host's static Noise key, base64url: reconnects run end to end (IK) when it is known. */
  noiseKey?: string
}

export type ConnectionStatus =
  | { kind: 'connecting'; attempt: number }
  /** `paused`: the account's relay allowance is used; reading works, the computer refuses new messages until `until`. */
  | { kind: 'online'; route: string; grants: DeviceGrantsView; paused?: { reason: 'allowance-used'; until: number; finishing?: boolean } }
  | { kind: 'offline'; retryAt?: number; error?: { code: ErrorCode; message: string } }
  /** The host refused this device: it must pair again. No retries. */
  | { kind: 'unpaired'; message: string }

export class RemoteError extends Error {
  readonly code: ErrorCode
  readonly requestId?: string
  constructor(code: ErrorCode, message: string, requestId?: string) {
    super(message)
    this.code = code
    this.requestId = requestId
  }
}

export interface ConversationView { state?: ConversationState; stale: boolean }
export interface FeedView { conversations: ConversationSummary[]; stale: boolean }

interface Follower<T> { repairing?: boolean; stream: StreamRef; view: T; listeners: Set<(view: T) => void> }

const OPEN = 1
const BACKOFF_MIN_MS = 500
const BACKOFF_MAX_MS = 30_000
const PAUSED_RETRY_MS = 10 * 60_000
const STABLE_MS = 30_000
const PROBE_MS = 3_000
const REQUEST_TIMEOUT_MS = 30_000
/** A route that has not answered by then is given up for the next: an address only Tailscale reaches can hang on cellular. */
const CONNECT_TIMEOUT_MS = 8_000

/** What a device learned about a host while connected, to keep with its pairing. */
export interface PairingUpdate { noiseKey?: string; routes?: string[] }

const validRoutes = (routes: unknown): string[] | undefined =>
  Array.isArray(routes) && routes.length && routes.length <= 8 && routes.every(route => typeof route === 'string' && /^wss?:\/\//.test(route)) ? routes as string[] : undefined

/**
 * Pairs with a host from its QR link. Resolves with what to keep (in the
 * Keychain): the pinned host and this device's id.
 */
export async function pairWithHost(platform: ClientPlatform, link: PairingLink, deviceName: string): Promise<PairedHost & { grants: DeviceGrantsView }> {
  if (link.version !== PROTOCOL_VERSION) throw new RemoteError('version', 'This pairing code is for another version of Ambio. Update the older side.')
  if ((platform.now ?? Date.now)() > link.expiresAt) throw new RemoteError('unauthenticated', 'This pairing code has expired. Show a new one on the computer.')
  let lastError: unknown
  // The relay carries only end-to-end sessions.
  const secureCapable = !!(link.noiseKey && platform.noise)
  for (const route of link.routes.filter(route => secureCapable || !isRelayRoute(route))) {
    try {
      return await new Promise((resolve, reject) => {
        const raw = new platform.WebSocket(platform.routeUrl?.(route) ?? route)
        const timer = (platform.setTimeout ?? setTimeout)(() => done(new RemoteError('unavailable', `Could not reach ${route}`)), CONNECT_TIMEOUT_MS)
        // End to end when both sides can: the QR code's secret is the PSK, and the computer must hold the key the code names.
        const secure = link.noiseKey && platform.noise
          ? new SecureSocket(raw, { crypto: platform.noise.crypto, s: platform.noise.keyPair, pattern: 'XXpsk3', psk: pairingPsk(link.secret), tag: pairingTag(platform.noise.crypto, link.secret), remoteKey: fromBase64url(link.noiseKey) })
          : undefined
        const socket: WebSocketLike = secure ?? raw
        let grants: DeviceGrantsView | undefined
        const done = (error?: Error) => { (platform.clearTimeout ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>)))(timer); socket.onmessage = null; socket.onclose = null; if (error) { reject(error); try { socket.close() } catch { /* closed */ } } }
        socket.onopen = () => socket.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, app: 'ambio-mobile', capabilities: [] } satisfies ClientFrame))
        socket.onerror = () => done(new RemoteError('unavailable', `Could not reach ${route}`))
        socket.onclose = event => done(new RemoteError(relayRefusal(event.code) ?? 'unavailable', event.reason || `Could not reach ${route}`))
        socket.onmessage = async event => {
          const frame = parse(event.data)
          if (!frame) return done(new RemoteError('invalid', 'The computer sent something unreadable'))
          if (frame.t === 'error') return done(new RemoteError(frame.error.code, frame.error.message))
          if (frame.t === 'challenge') {
            // The host must be the one in the QR code, whatever route reached it.
            if (frame.host.key !== link.hostKey || frame.host.id !== link.hostId || !(await platform.verify(link.hostKey, challengeTranscript(frame.nonce, frame.host.id, frame.v), frame.signature))) {
              return done(new RemoteError('unauthenticated', 'This is not the computer in the pairing code.'))
            }
            const transcript = pairingTranscript(frame.nonce, link.hostKey, platform.devicePublicKey, PROTOCOL_VERSION)
            const [proof, signature] = await Promise.all([platform.hmacSha256(link.secret, transcript), platform.sign(transcript)])
            socket.send(JSON.stringify({ t: 'pair', deviceKey: platform.devicePublicKey, name: deviceName, proof, signature } satisfies ClientFrame))
            return
          }
          if (frame.t === 'paired') { grants = frame.grants; return }
          if (frame.t === 'welcome') {
            done()
            socket.close(1000, 'Paired')
            const noiseKey = secure?.remoteStatic ? toBase64url(secure.remoteStatic) : undefined
            resolve({ host: frame.host, deviceId: frame.deviceId, routes: link.routes, grants: grants ?? frame.grants, ...(noiseKey ? { noiseKey } : {}) })
          }
        }
      })
    } catch (error) {
      lastError = error
      if (error instanceof RemoteError && error.code !== 'unavailable') throw error
    }
  }
  throw lastError instanceof Error ? lastError : new RemoteError('unavailable', 'Could not reach the computer')
}

/** A live, self-healing connection to one paired host. */
export class RemoteClient {
  private readonly platform: ClientPlatform
  private readonly paired: PairedHost
  private readonly learnedListeners = new Set<(update: PairingUpdate) => void>()
  private connectTimer?: unknown
  /** Routes tried since the last success or backoff: the next is tried at once until all have been. */
  private triedThisRound = 0
  /** Why the relay last refused, until a connection succeeds. */
  private relayProblem: { code: ErrorCode; message: string } | undefined
  private socket?: WebSocketLike
  private status: ConnectionStatus = { kind: 'offline' }
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>()
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: unknown }>()
  private readonly conversations = new Map<string, Follower<ConversationView>>()
  private feed?: Follower<FeedView>
  private finishRefresh?: () => void
  private attempt = 0
  private retryTimer?: unknown
  private stableTimer?: unknown
  private probeTimer?: unknown
  private probeAt?: number
  private lastReceived = 0
  private startedAt = 0
  private routeIndex = 0
  /** The host continues a stream from a reader's rev and says when it is current: what was kept can be resumed. */
  private resumes = false
  private closed = true
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  constructor(platform: ClientPlatform, paired: PairedHost) {
    this.platform = platform
    this.paired = paired
    this.now = platform.now ?? Date.now
    this.setTimer = platform.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = platform.clearTimeout ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  /** The inbox already has the title before the first turn snapshot arrives. */
  feedSummary(workspaceId: string, conversationId: string) {
    return this.feed?.view.conversations.find(item => item.workspaceId === workspaceId && item.id === conversationId)
  }

  get connection(): ConnectionStatus { return this.status }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener)
    listener(this.status)
    return () => this.statusListeners.delete(listener)
  }

  /**
   * What the host told this device to keep with its pairing: its Noise key,
   * learned over a plain route by a device paired before end-to-end sessions,
   * and its current routes (a relay set later, a new address). Kept, later
   * connections run end to end and can use the relay.
   */
  onLearned(listener: (update: PairingUpdate) => void): () => void {
    this.learnedListeners.add(listener)
    return () => this.learnedListeners.delete(listener)
  }

  connect() {
    if (!this.closed) return
    this.closed = false
    this.open()
  }

  close() {
    this.closed = true
    this.finishRefresh?.()
    this.stopTimers()
    const socket = this.socket
    this.socket = undefined
    try { socket?.close(1000, 'Closed') } catch { /* already closed */ }
    this.failPending('The connection was closed')
    this.markStale()
    this.setStatus({ kind: 'offline' })
  }

  private stopTimers() {
    for (const timer of [this.retryTimer, this.stableTimer, this.probeTimer, this.connectTimer]) {
      if (timer !== undefined) this.clearTimer(timer)
    }
    this.retryTimer = this.stableTimer = this.probeTimer = this.connectTimer = undefined
    this.probeAt = undefined
  }

  /** Called only while the phone is awake. Live traffic needs no extra ping. */
  checkIdle() {
    if (this.status.kind === 'online' && this.now() - this.lastReceived >= 15_000) this.probe()
  }

  /**
   * Checks the connection is really alive, for when the app returns to the
   * foreground or the network changes. Without an answer it reconnects.
   */
  probe() {
    if (this.closed) return
    const now = this.now()
    // A burst of foreground/refresh events must not restart a healthy handshake
    // or keep extending the deadline of a ping that will never return.
    if (this.socket && this.status.kind === 'connecting' && now - this.startedAt < CONNECT_TIMEOUT_MS) return
    if (!this.socket || this.socket.readyState !== OPEN || this.status.kind !== 'online') {
      this.reconnectNow()
      return
    }
    if (this.probeAt !== undefined) {
      if (now - this.probeAt >= PROBE_MS) this.reconnectNow()
      return
    }
    const socket = this.socket
    this.probeAt = now
    this.probeTimer = this.setTimer(() => {
      if (this.socket === socket && this.probeAt === now) this.reconnectNow()
    }, PROBE_MS)
    this.sendFrame({ t: 'ping', at: now })
  }

  /**
   * Connects again with a fresh account token, so sending resumes once the
   * relay allows it again (Ambio Pro bought, or a new month), and a relay
   * refused for want of a token is tried again once the token has arrived.
   */
  renew() {
    if (this.closed) return
    if ((this.status.kind === 'online' && this.status.paused) || this.relayProblem?.code === 'relay-paused' || (this.status.kind !== 'online' && this.relayProblem?.code === 'account-required')) this.reconnectNow()
  }

  /** Runs an operation on the host. Pass the same `id` to retry a command safely. */
  request<T = unknown>(op: string, args: unknown, id = this.platform.newId()): Promise<T> {
    if (this.status.kind !== 'online') return Promise.reject(new RemoteError('unavailable', 'Not connected to the computer', id))
    if (this.pending.has(id)) return Promise.reject(new RemoteError('unavailable', 'This request is already in progress', id))
    return new Promise<T>((resolve, reject) => {
      const timer = this.setTimer(() => {
        this.pending.delete(id)
        reject(new RemoteError('unavailable', 'The computer did not answer in time', id))
        this.probe()
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer })
      this.sendFrame({ t: 'req', id, op, args })
    })
  }

  /** Follows a conversation; the listener gets its folded state on every change. */
  /**
   * `cached`: what this device kept from before, shown (stale) until the host
   * answers, which then sends only what changed after it.
   */
  followConversation(workspaceId: string, conversationId: string, listener: (view: ConversationView) => void, cached?: ConversationState): () => void {
    let follower = this.conversations.get(conversationId)
    if (!follower) {
      follower = { stream: { kind: 'conversation', workspaceId, conversationId }, view: cached ? { state: cached, stale: true } : { stale: true }, listeners: new Set() }
      this.conversations.set(conversationId, follower)
      if (this.status.kind === 'online') this.sendFrame({ t: 'sub', stream: follower.stream, ...this.cursor(follower.view) })
    }
    follower.listeners.add(listener)
    listener(follower.view)
    const current = follower
    return () => {
      current.listeners.delete(listener)
      if (current.listeners.size) return
      this.conversations.delete(conversationId)
      if (this.status.kind === 'online') this.sendFrame({ t: 'unsub', stream: current.stream })
    }
  }

  /** Replace the feed subscription in place. Keep the current rows until the
   * host sends its new, permission-filtered snapshot. */
  refreshFeed(): Promise<void> {
    this.finishRefresh?.()
    if (!this.feed || this.closed) return Promise.resolve()
    const stream = this.feed.stream
    return new Promise(resolve => {
      const done = () => {
        this.clearTimer(timer)
        this.finishRefresh = undefined
        resolve()
      }
      const timer = this.setTimer(done, 8000)
      this.finishRefresh = done
      if (this.status.kind === 'online') this.sendFrame({ t: 'sub', stream })
      this.probe() // Also recover a half-open socket while pull-to-refresh is visible.
    })
  }

  /** Follows the list of conversations this device may see. */
  /** `cached`: the list this device kept from before, shown (stale) until the host sends its own. */
  followFeed(listener: (view: FeedView) => void, cached: ConversationSummary[] = []): () => void {
    if (!this.feed) {
      this.feed = { stream: { kind: 'feed' }, view: { conversations: cached, stale: true }, listeners: new Set() }
      if (this.status.kind === 'online') this.sendFrame({ t: 'sub', stream: this.feed.stream })
    }
    const feed = this.feed
    feed.listeners.add(listener)
    listener(feed.view)
    return () => {
      feed.listeners.delete(listener)
      if (feed.listeners.size) return
      this.finishRefresh?.()
      this.feed = undefined
      if (this.status.kind === 'online') this.sendFrame({ t: 'unsub', stream: feed.stream })
    }
  }

  /** The routes this device can use: the relay's only end to end. */
  private usableRoutes(): string[] {
    const secure = !!(this.paired.noiseKey && this.platform.noise)
    return this.paired.routes.filter(route => secure || !isRelayRoute(route))
  }

  private open() {
    if (this.closed) return
    const routes = this.usableRoutes()
    if (!routes.length) return this.scheduleRetry()
    const route = routes[this.routeIndex % routes.length]!
    this.startedAt = this.now()
    this.triedThisRound++
    this.attempt++
    this.setStatus({ kind: 'connecting', attempt: this.attempt })
    let socket: WebSocketLike
    try {
      const raw = new this.platform.WebSocket(this.platform.routeUrl?.(route) ?? route)
      const noise = this.platform.noise
      socket = this.paired.noiseKey && noise
        ? new SecureSocket(raw, { crypto: noise.crypto, s: noise.keyPair, pattern: 'IK', remoteKey: fromBase64url(this.paired.noiseKey) })
        : raw
    } catch { return this.lost() }
    this.socket = socket
    if (this.connectTimer) this.clearTimer(this.connectTimer)
    this.connectTimer = this.setTimer(() => {
      if (this.socket !== socket || this.status.kind === 'online') return
      this.socket = undefined
      socket.onclose = null
      try { socket.close(4000, 'No answer') } catch { /* gone */ }
      this.lost()
    }, CONNECT_TIMEOUT_MS)
    socket.onopen = () => {
      if (this.socket === socket) this.sendFrame({ t: 'hello', v: PROTOCOL_VERSION, app: 'ambio-mobile', capabilities: [] })
    }
    socket.onerror = () => { /* the close event follows */ }
    socket.onclose = event => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.lost(event.code, event.reason)
    }
    socket.onmessage = event => {
      if (this.socket !== socket || this.closed) return
      void this.receive(socket, route, event.data).catch(() => {
        if (this.socket === socket) this.disconnect(socket)
      })
    }
  }

  private async receive(socket: WebSocketLike, route: string, data: unknown) {
    const frame = parse(data)
    if (!frame) return
    this.lastReceived = this.now()
    switch (frame.t) {
      case 'challenge': {
        // Whatever route answered, it must be the host this device pinned.
        const pinned = this.paired.host
        if (frame.host.key !== pinned.key || frame.host.id !== pinned.id || !(await this.platform.verify(pinned.key, challengeTranscript(frame.nonce, frame.host.id, frame.v), frame.signature))) {
          if (this.socket === socket) socket.close(4003, 'Unexpected host')
          return
        }
        if (this.socket !== socket) return
        const signature = await this.platform.sign(authTranscript(frame.nonce, pinned.id, this.paired.deviceId, PROTOCOL_VERSION))
        if (this.socket === socket) this.sendFrame({ t: 'auth', deviceId: this.paired.deviceId, signature })
        return
      }
      case 'welcome': {
        if (this.connectTimer) this.clearTimer(this.connectTimer)
        this.triedThisRound = 0
        this.relayProblem = undefined
        const update: PairingUpdate = {}
        if (!this.paired.noiseKey && typeof frame.host.noise === 'string' && /^[A-Za-z0-9_-]{43}$/.test(frame.host.noise)) {
          this.paired.noiseKey = update.noiseKey = frame.host.noise
        }
        const routes = validRoutes(frame.routes)
        if (routes && routes.join('\n') !== this.paired.routes.join('\n')) {
          this.paired.routes = update.routes = routes
          // Stay on the route that answered.
          this.routeIndex = Math.max(0, this.usableRoutes().indexOf(route))
        }
        if (update.noiseKey || update.routes) for (const listener of this.learnedListeners) listener(update)
        this.resumes = Array.isArray(frame.capabilities) && frame.capabilities.includes('resume')
        this.setStatus({ kind: 'online', route, grants: frame.grants })
        this.stableTimer = this.setTimer(() => { this.attempt = 0 }, STABLE_MS)
        // Resume every followed stream from its cursor.
        if (this.feed) this.sendFrame({ t: 'sub', stream: this.feed.stream })
        for (const follower of this.conversations.values()) this.sendFrame({ t: 'sub', stream: follower.stream, ...this.cursor(follower.view) })
        return
      }
      case 'res': {
        const pending = this.pending.get(frame.id)
        if (!pending) return
        this.pending.delete(frame.id)
        this.clearTimer(pending.timer)
        if (frame.ok) pending.resolve(frame.result)
        else pending.reject(new RemoteError(frame.error.code, frame.error.message, frame.id))
        return
      }
      case 'snapshot':
      case 'change':
      case 'reset':
        return this.streamFrame(frame)
      case 'current': {
        if (frame.stream?.kind !== 'conversation') return
        const follower = this.conversations.get(frame.stream.conversationId)
        if (!follower || follower.repairing || !follower.view.stale) return
        if (!follower.view.state || follower.view.state.rev !== frame.rev) return this.repair(follower)
        follower.view = { ...follower.view, stale: false }
        for (const listener of follower.listeners) listener(follower.view)
        return
      }
      case 'grants':
        if (this.status.kind === 'online') this.setStatus({ ...this.status, grants: frame.grants })
        return
      case 'limits': {
        if (this.status.kind !== 'online') return
        const { paused: _, ...online } = this.status
        const paused = frame.paused && typeof frame.paused.until === 'number' ? { reason: 'allowance-used' as const, until: frame.paused.until, ...(frame.paused.finishing ? { finishing: true } : {}) } : undefined
        this.setStatus(paused ? { ...online, paused } : online)
        return
      }
      case 'pong':
        if (frame.at !== this.probeAt) return
        this.probeAt = undefined
        if (this.probeTimer !== undefined) this.clearTimer(this.probeTimer)
        this.probeTimer = undefined
        return
      case 'error':
        if (frame.error.code === 'unauthenticated') {
          this.socket = undefined
          try { socket.close(4001, 'Pairing refused') } catch { /* already closed */ }
          this.lost(4001, frame.error.message)
        } else if (this.status.kind === 'online') {
          // A refused subscription; the stream stays stale.
        } else {
          this.setStatus({ kind: 'offline', error: frame.error })
        }
        return
      default:
        return
    }
  }

  private streamFrame(frame: Extract<HostFrame, { t: 'snapshot' | 'change' | 'reset' }>) {
    if (frame.stream.kind === 'feed') {
      const feed = this.feed
      if (!feed) return
      if (frame.t === 'snapshot') feed.view = { conversations: (frame.state as FeedState).conversations, stale: false }
      else if (frame.t === 'change') {
        const { summary } = frame.change as FeedChange
        feed.view = { conversations: [summary, ...feed.view.conversations.filter(item => item.id !== summary.id)], stale: false }
      } else return
      for (const listener of feed.listeners) listener(feed.view)
      if (frame.t === 'snapshot') this.finishRefresh?.()
      return
    }
    const follower = this.conversations.get(frame.stream.conversationId)
    if (!follower) return
    if (frame.t === 'reset') {
      // The host could not continue from the cursor; a snapshot follows.
      follower.repairing = true
      follower.view = { ...follower.view, stale: true }
    } else if (frame.t === 'snapshot') {
      follower.repairing = false
      follower.view = { state: frame.state as ConversationState, stale: false }
    } else {
      if (follower.repairing) return
      try {
        const state = applyChange(follower.view.state, frame.change as CommittedChange)
        if (state === follower.view.state) return
        // A cursor replay ends with 'current'. Publish it once, never mark
        // the first partial answer as read or cache every intermediate rev.
        const replay = this.resumes && follower.view.stale && !!follower.view.state
        follower.view = { state, stale: replay }
        if (replay) return
      } catch {
        return this.repair(follower)
      }
    }
    for (const listener of follower.listeners) listener(follower.view)
  }

  /** Ignore the rest of a broken replay until one authoritative snapshot. */
  private repair(follower: Follower<ConversationView>) {
    follower.repairing = true
    if (!follower.view.stale) {
      follower.view = { ...follower.view, stale: true }
      for (const listener of follower.listeners) listener(follower.view)
    }
    this.sendFrame({ t: 'sub', stream: follower.stream })
  }

  private lost(code?: number, reason?: string) {
    this.stopTimers()
    this.failPending('The connection to the computer was lost')
    this.markStale()
    if (code === 4001 || code === 4003) {
      this.closed = true
      this.finishRefresh?.()
      this.setStatus({ kind: 'unpaired', message: reason || 'This device is no longer paired. Pair it again.' })
      return
    }
    this.routeIndex++
    // The hosted relay said why it refused: keep the reason for the person while trying the other routes.
    const refusal = relayRefusal(code)
    if (refusal) this.relayProblem = { code: refusal, message: reason || 'The relay refused the connection' }
    // Another route not yet tried this round (cellular after Tailscale, say): try it now.
    if (this.triedThisRound < this.usableRoutes().length) {
      this.setStatus({ kind: 'connecting', attempt: this.attempt })
      this.retryTimer = this.setTimer(() => this.open(), 50)
      return
    }
    this.scheduleRetry()
  }

  private reconnectNow() {
    if (this.closed) return
    this.stopTimers()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; try { socket.close(4000, 'Probe failed') } catch { /* already gone */ } }
    this.failPending('The connection to the computer was lost')
    this.markStale()
    this.open()
  }

  private scheduleRetry() {
    if (this.closed) return
    this.triedThisRound = 0
    // Paused relay: the computer is there, but nothing will cross until the reset. Look in now and then, to keep showing it is online.
    const ceiling = this.relayProblem?.code === 'relay-paused' ? PAUSED_RETRY_MS : Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(this.attempt, 10))
    const delay = Math.round(ceiling / 2 + (this.platform.random ?? Math.random)() * (ceiling / 2))
    const retryAt = this.now() + delay
    this.setStatus({ kind: 'offline', retryAt, ...(this.relayProblem ? { error: this.relayProblem } : {}) })
    this.retryTimer = this.setTimer(() => this.open(), delay)
  }

  private failPending(message: string) {
    for (const [id, pending] of this.pending) {
      this.clearTimer(pending.timer)
      pending.reject(new RemoteError('unavailable', message, id))
    }
    this.pending.clear()
  }

  private markStale() {
    if (this.feed && !this.feed.view.stale) { this.feed.view = { ...this.feed.view, stale: true }; for (const listener of this.feed.listeners) listener(this.feed.view) }
    for (const follower of this.conversations.values()) {
      follower.repairing = false
      if (follower.view.stale) continue
      follower.view = { ...follower.view, stale: true }
      for (const listener of follower.listeners) listener(follower.view)
    }
  }

  /**
   * Where a stream resumes from. A host that cannot say a reader is current
   * would leave an unchanged conversation stale, so it sends everything.
   */
  private cursor(view: ConversationView): { afterRev?: number } {
    return view.state && this.resumes ? { afterRev: view.state.rev } : {}
  }

  private disconnect(socket: WebSocketLike) {
    this.socket = undefined
    try { socket.close(4000, 'Connection lost') } catch { /* already closed */ }
    this.lost()
  }

  private sendFrame(frame: ClientFrame) {
    const socket = this.socket
    if (!socket || this.closed) return
    const data = JSON.stringify(frame)
    if (socket.readyState === OPEN) {
      try { socket.send(data); return } catch { /* network switched during the write */ }
    }
    if (this.socket === socket) this.disconnect(socket)
  }

  private setStatus(status: ConnectionStatus) {
    this.status = status
    for (const listener of this.statusListeners) listener(status)
  }
}

function parse(data: unknown): HostFrame | undefined {
  try {
    const frame = JSON.parse(typeof data === 'string' ? data : String(data))
    return frame && typeof frame.t === 'string' ? frame : undefined
  } catch {
    return undefined
  }
}

/** The hosted relay's close codes (relay/src/relay.ts CLOSE) as errors the app can explain. */
function relayRefusal(code: number | undefined): ErrorCode | undefined {
  return code === 4410 ? 'account-required' : code === 4412 ? 'allowance-used' : code === 4413 ? 'account-mismatch' : code === 4416 ? 'relay-paused' : code === 4503 || code === 4429 ? 'relay-busy' : undefined
}
