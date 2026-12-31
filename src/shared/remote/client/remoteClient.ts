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
 * - connecting tries its routes a moment apart and keeps the first that
 *   answers: an address that hangs never holds up one that works;
 * - connection health and data freshness are separate: a followed stream
 *   keeps its last state and cursor while offline and is marked stale;
 * - being online proves nothing about a stream: each one asked for must be
 *   answered, and is asked for again until it is. The feed carries each
 *   conversation's rev, so one that fell behind is noticed and catches up;
 * - reconnecting never resends a command. A command interrupted by a lost
 *   connection fails with `unavailable` and its request id; sending it again
 *   with the same id is safe (the host keeps a receipt per id).
 */
import { applyChange, continueFrom, withEarlier, withItem, type ConversationPage, type ConversationState } from '../projection.ts'
import type { CommittedChange, ConversationSummary, TurnItem } from '../changes.ts'
import {
  PAGES, PROTOCOL_VERSION, authTranscript, challengeTranscript, isRelayRoute, pairingTranscript,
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
  /** Part of a large frame arrived: the connection works, though there is nothing to read yet. */
  onactivity?: (() => void) | null
  /** A frame larger than a client takes was skipped; the connection goes on. */
  ontoolarge?: (() => void) | null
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

export interface ConversationView {
  state?: ConversationState
  stale: boolean
  /** What the list says of it, while that is newer than `state`. */
  listed?: ConversationSummary
  /** The computer will not show it: it is gone, or this device may not see it. */
  refused?: { code: ErrorCode; message: string }
}
/** Whether what is shown may be out of date and is being brought up to date. */
export const catchingUp = (view: ConversationView) => !view.refused && (view.stale || !!view.listed)
export interface FeedView { conversations: ConversationSummary[]; stale: boolean }

interface Follower<T> {
  /** Older turns on their way. */
  paging?: Promise<void>
  repairing?: boolean
  stream: StreamRef
  view: T
  listeners: Set<(view: T) => void>
  /** Waiting for the host to bring it up to date: when it is asked again, how often it was, and when it last heard. */
  timer?: unknown
  asks: number
  heardAt: number
  /** Since when the person has been looking at something old. */
  since: number
}
type AnyFollower = Follower<ConversationView> | Follower<FeedView>

/** Routes being tried at once; the first to answer becomes the connection. */
interface Race { queue: string[]; trying: Map<WebSocketLike, unknown>; next?: unknown }

const OPEN = 1
const BACKOFF_MIN_MS = 500
const BACKOFF_MAX_MS = 30_000
const PAUSED_RETRY_MS = 10 * 60_000
const STABLE_MS = 30_000
const PROBE_MS = 3_000
const REQUEST_TIMEOUT_MS = 30_000
/** A route that has not answered by then is given up for the next: an address only Tailscale reaches can hang on cellular. */
const CONNECT_TIMEOUT_MS = 8_000
/** How long a route is tried alone before the next is tried beside it. */
const HEAD_START_MS = 1_000
/** A stream the host has said nothing about for this long is asked for again; twice as long each time. */
const ANSWER_MS = 3_000
const ANSWER_MAX_MS = 60_000
/** After the host dropped a stream because this device fell behind. */
const DRAIN_MS = 1_000
/** Opening a conversation checks a connection that has been quiet this long. */
const QUIET_MS = 2_000
/** A conversation that was old for this long is reported to the computer's log, at most this often. */
const SLOW_MS = 3_000
const REPORT_EVERY_MS = 30_000
const TRAIL = 40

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
  private race?: Race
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
  /** Like lastReceived, without pongs: an old pong says nothing about the connection now. */
  private lastData = 0
  /** What the connection went through lately, to explain a slow catch-up. */
  private trail: { at: number; what: string }[] = []
  private reportedAt = -REPORT_EVERY_MS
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

  /** Which computer this is. */
  get hostId(): string { return this.paired.host.id }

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
    this.endRace()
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
    if ((this.socket || this.race) && this.status.kind === 'connecting' && now - this.startedAt < CONNECT_TIMEOUT_MS) return
    if (!this.socket || this.socket.readyState !== OPEN || this.status.kind !== 'online') {
      this.reconnectNow()
      return
    }
    if (this.probeAt !== undefined) {
      if (this.silent(this.probeAt)) this.reconnectNow()
      return
    }
    this.probeAt = now
    this.note('check')
    this.awaitPong(this.socket, now)
    this.sendFrame({ t: 'ping', at: now })
  }

  /** Nothing has arrived for too long since a ping. A pong queued behind other frames is only late. */
  private silent(at: number) { return this.now() - Math.max(at, this.lastData) >= PROBE_MS }

  private awaitPong(socket: WebSocketLike, at: number) {
    this.probeTimer = this.setTimer(() => {
      if (this.socket !== socket || this.probeAt !== at) return
      if (this.silent(at)) this.reconnectNow()
      else this.awaitPong(socket, at)
    }, Math.max(at, this.lastData) + PROBE_MS - this.now())
  }

  /** The person came back to the app: what they see is checked, and only now does a wait count. */
  resumed() {
    this.note('resumed')
    for (const follower of this.conversations.values()) follower.since = this.now()
    this.probe()
  }

  /** The phone is on another network. Its connection may be dead without a word, and a direct route may be back. */
  networkChanged() {
    if (this.closed) return
    this.note('network')
    this.routeIndex = 0
    if (this.status.kind === 'online') this.probe()
    else this.reconnectNow()
  }

  private note(what: string) {
    this.trail.push({ at: this.now(), what })
    if (this.trail.length > TRAIL) this.trail.shift()
  }

  /** Tells the computer's log how a conversation came to be old for so long. Never what it says or which it is. */
  private report(since: number) {
    const now = this.now()
    if (now - since < SLOW_MS || now - this.reportedAt < REPORT_EVERY_MS || this.status.kind !== 'online') return
    this.reportedAt = now
    const trail = this.trail.filter(item => item.at >= since - ANSWER_MS).map(item => [item.at - since, item.what])
    this.request('connection.report', { waitedMs: now - since, trail }).catch(() => { /* an older computer keeps no such log */ })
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
      follower = { stream: { kind: 'conversation', workspaceId, conversationId }, view: cached ? { state: cached, stale: true } : { stale: true }, listeners: new Set(), asks: 0, heardAt: 0, since: this.now() }
      this.conversations.set(conversationId, follower)
      this.note('open')
      const listed = this.feed && !this.feed.view.stale ? this.feedSummary(workspaceId, conversationId) : undefined
      if (listed) this.compare(follower, listed)
      if (this.status.kind === 'online') {
        this.ask(follower)
        // Asking over a connection that died says nothing: find out now, not when the answer is overdue.
        if (this.now() - this.lastReceived >= QUIET_MS) this.probe()
      }
    }
    follower.listeners.add(listener)
    listener(follower.view)
    const current = follower
    return () => {
      current.listeners.delete(listener)
      if (current.listeners.size) return
      if (this.conversations.get(conversationId) !== current) return
      this.conversations.delete(conversationId)
      this.settle(current)
      if (this.status.kind === 'online') this.sendFrame({ t: 'unsub', stream: current.stream })
    }
  }

  /**
   * Reads the turns before the first one a followed conversation has: one page,
   * or as many as it takes for `until` to hold. Calls share a page on its way.
   */
  async loadEarlier(conversationId: string, until: (state: ConversationState) => boolean = () => true): Promise<void> {
    for (;;) {
      const follower = this.conversations.get(conversationId)
      if (!follower?.view.state?.earlier) return
      follower.paging ??= this.readEarlier(follower, conversationId).finally(() => { follower.paging = undefined })
      await follower.paging
      if (!follower.view.state || until(follower.view.state)) return
    }
  }

  private async readEarlier(follower: Follower<ConversationView>, conversationId: string) {
    const before = follower.view.state?.turns[0]?.id
    if (!before) return
    for (let attempt = 0; ; attempt++) {
      let page: ConversationPage
      try {
        page = await this.request<ConversationPage>('conversation.earlier', { conversationId, before })
      } catch (error) {
        // Reading a long conversation to its start asks faster than the computer lets one device.
        if (!(error instanceof RemoteError) || error.code !== 'rate-limited' || attempt >= 6) throw error
        await new Promise<void>(resolve => { this.setTimer(resolve, 400 * (attempt + 1)) })
        continue
      }
      const { state } = follower.view
      // The conversation was sent anew meanwhile: this page may no longer meet it.
      if (state?.turns[0]?.id !== before) return
      // Changes to these turns that came before the page would be lost with it.
      if (state.rev > page.rev && attempt < 6) continue
      follower.view = { ...follower.view, state: withEarlier(state, page) }
      return this.publish(follower)
    }
  }

  /** Reads what a step was asked and answered, which a page left out. */
  async loadItem(conversationId: string, turnId: string, itemId: string): Promise<void> {
    const item = await this.request<TurnItem>('conversation.item', { conversationId, turnId, itemId })
    const follower = this.conversations.get(conversationId)
    if (!follower?.view.state) return
    follower.view = { ...follower.view, state: withItem(follower.view.state, turnId, item) }
    this.publish(follower)
  }

  /** The computer sent more than this device takes, which only one without pages does: whatever was still awaited is refused. */
  private tooLarge() {
    this.note('too-large')
    for (const follower of this.conversations.values()) {
      if (follower.timer === undefined || !follower.view.stale) continue
      this.settle(follower)
      follower.view = { ...follower.view, refused: { code: 'unavailable', message: 'This conversation is too long to open here. Update Ambio on your computer.' } }
      this.publish(follower)
    }
  }

  /** Replace the feed subscription in place. Keep the current rows until the
   * host sends its new, permission-filtered snapshot. */
  refreshFeed(): Promise<void> {
    this.finishRefresh?.()
    if (!this.feed || this.closed) return Promise.resolve()
    const feed = this.feed
    return new Promise(resolve => {
      const done = () => {
        this.clearTimer(timer)
        this.finishRefresh = undefined
        resolve()
      }
      const timer = this.setTimer(done, 8000)
      this.finishRefresh = done
      if (this.status.kind === 'online') this.ask(feed)
      this.probe() // Also recover a half-open socket while pull-to-refresh is visible.
    })
  }

  /** Follows the list of conversations this device may see. */
  /** `cached`: the list this device kept from before, shown (stale) until the host sends its own. */
  followFeed(listener: (view: FeedView) => void, cached: ConversationSummary[] = []): () => void {
    if (!this.feed) {
      this.feed = { stream: { kind: 'feed' }, view: { conversations: cached, stale: true }, listeners: new Set(), asks: 0, heardAt: 0, since: this.now() }
      if (this.status.kind === 'online') this.ask(this.feed)
    }
    const feed = this.feed
    feed.listeners.add(listener)
    listener(feed.view)
    return () => {
      feed.listeners.delete(listener)
      if (feed.listeners.size) return
      this.finishRefresh?.()
      this.settle(feed)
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
    // The one that last answered first, then the others beside it.
    const first = this.routeIndex % routes.length
    const race: Race = { queue: [...routes.slice(first), ...routes.slice(0, first)], trying: new Map() }
    this.race = race
    this.startedAt = this.now()
    this.attempt++
    this.setStatus({ kind: 'connecting', attempt: this.attempt })
    this.tryNext(race)
  }

  /** Tries the next route beside those still trying. */
  private tryNext(race: Race): void {
    if (this.race !== race) return
    if (race.next !== undefined) this.clearTimer(race.next)
    race.next = undefined
    const route = race.queue.shift()
    if (route === undefined) {
      if (!race.trying.size) { this.race = undefined; this.lost() }
      return
    }
    let socket: WebSocketLike
    try {
      const raw = new this.platform.WebSocket(this.platform.routeUrl?.(route) ?? route)
      const noise = this.platform.noise
      socket = this.paired.noiseKey && noise
        ? new SecureSocket(raw, { crypto: noise.crypto, s: noise.keyPair, pattern: 'IK', remoteKey: fromBase64url(this.paired.noiseKey) })
        : raw
    } catch { return this.tryNext(race) }
    this.note(isRelayRoute(route) ? 'try-relay' : 'try-direct')
    race.trying.set(socket, this.setTimer(() => {
      this.outOfRace(race, socket)
      try { socket.close(4000, 'No answer') } catch { /* gone */ }
    }, CONNECT_TIMEOUT_MS))
    if (race.queue.length) race.next = this.setTimer(() => this.tryNext(race), HEAD_START_MS)
    socket.onopen = () => { if (this.race === race) this.won(race, socket, route) }
    socket.onerror = () => { /* the close event follows */ }
    socket.onclose = event => this.outOfRace(race, socket, event.code, event.reason)
    socket.onactivity = () => { if (this.socket === socket) this.lastReceived = this.lastData = this.now() }
    socket.ontoolarge = () => {
      if (this.socket !== socket) return
      this.lastReceived = this.lastData = this.now()
      this.tooLarge()
    }
    socket.onmessage = event => {
      if (this.closed || (this.socket !== socket && !(this.race === race && race.trying.has(socket)))) return
      void this.receive(socket, route, event.data).catch(() => {
        if (this.socket === socket) this.disconnect(socket)
      })
    }
  }

  /** A route answered, and end to end that proves it is the computer: the others stop trying. */
  private won(race: Race, socket: WebSocketLike, route: string) {
    this.clearTimer(race.trying.get(socket))
    race.trying.delete(socket)
    this.endRace()
    this.socket = socket
    this.routeIndex = Math.max(0, this.usableRoutes().indexOf(route))
    socket.onclose = event => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.lost(event.code, event.reason)
    }
    this.connectTimer = this.setTimer(() => {
      if (this.socket !== socket || this.status.kind === 'online') return
      this.socket = undefined
      socket.onclose = null
      try { socket.close(4000, 'No answer') } catch { /* gone */ }
      this.lost()
    }, CONNECT_TIMEOUT_MS)
    this.sendFrame({ t: 'hello', v: PROTOCOL_VERSION, app: 'ambio-mobile', capabilities: [PAGES] })
  }

  /** A route failed; the next need not wait for its turn. */
  private outOfRace(race: Race, socket: WebSocketLike, code?: number, reason?: string) {
    if (this.race !== race || !race.trying.has(socket)) return
    this.clearTimer(race.trying.get(socket))
    race.trying.delete(socket)
    socket.onclose = null
    if (code === 4001 || code === 4003) return this.lost(code, reason)
    this.noteRefusal(code, reason)
    this.tryNext(race)
  }

  private endRace() {
    const race = this.race
    this.race = undefined
    if (!race) return
    if (race.next !== undefined) this.clearTimer(race.next)
    for (const [socket, timer] of race.trying) {
      this.clearTimer(timer)
      socket.onclose = null
      try { socket.close(1000, 'Another route answered') } catch { /* gone */ }
    }
  }

  private async receive(socket: WebSocketLike, route: string, data: unknown) {
    const frame = parse(data)
    if (!frame) return
    this.lastReceived = this.now()
    if (frame.t !== 'pong') this.lastData = this.lastReceived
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
        this.connectTimer = undefined
        this.relayProblem = undefined
        this.note(isRelayRoute(route) ? 'online-relay' : 'online-direct')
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
        for (const follower of this.followers()) {
          follower.asks = 0
          this.ask(follower)
        }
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
        if (!follower || follower.repairing) return
        if (!follower.view.state || follower.view.state.rev < frame.rev) return this.repair(follower)
        if (!follower.view.stale && !follower.view.listed) return this.settle(follower)
        return this.current(follower, follower.view.state)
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
          const follower = frame.stream?.kind === 'conversation' ? this.conversations.get(frame.stream.conversationId) : undefined
          if (!follower) return
          // It will say the same however often it is asked; the next connection asks again.
          this.note('refused')
          this.settle(follower)
          follower.view = { ...follower.view, stale: true, refused: frame.error }
          this.publish(follower)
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
      if (frame.t === 'reset') return this.dropped(feed)
      const listed = frame.t === 'snapshot' ? (frame.state as FeedState).conversations : [(frame.change as FeedChange).summary]
      if (frame.t === 'snapshot') {
        feed.view = { conversations: listed, stale: false }
        this.settle(feed)
      } else {
        // One change is not the whole list: a list still waiting for its snapshot stays old.
        const [summary] = listed
        feed.view = { ...feed.view, conversations: [summary!, ...feed.view.conversations.filter(item => item.id !== summary!.id)] }
      }
      this.publish(feed)
      if (this.conversations.size) for (const summary of listed) {
        const follower = this.conversations.get(summary.id)
        if (follower && this.compare(follower, summary)) this.publish(follower)
      }
      if (frame.t === 'snapshot') this.finishRefresh?.()
      return
    }
    const follower = this.conversations.get(frame.stream.conversationId)
    if (!follower) return
    follower.heardAt = this.now()
    if (frame.t === 'reset') {
      if (frame.reason === 'budget') return this.dropped(follower)
      // The host could not continue from the cursor; a snapshot follows.
      follower.repairing = true
      follower.view = { ...follower.view, stale: true }
      return this.publish(follower)
    }
    if (frame.t === 'snapshot') {
      follower.repairing = false
      const kept = follower.view.state
      const latest = frame.state as ConversationState
      return this.current(follower, kept && frame.changed ? continueFrom(kept, latest, frame.changed) : latest)
    }
    if (follower.repairing) return
    let state: ConversationState | undefined
    try { state = applyChange(follower.view.state, frame.change as CommittedChange) } catch { return this.repair(follower) }
    if (!state || state === follower.view.state) return
    // A cursor replay ends with 'current'. Publish it once, never mark
    // the first partial answer as read or cache every intermediate rev.
    if (this.resumes && follower.view.stale && follower.view.state) follower.view = { ...follower.view, state }
    else this.current(follower, state)
  }

  /** What the host just said of a conversation is all there is, unless the list already knows more. */
  private current(follower: Follower<ConversationView>, state: ConversationState) {
    const { listed } = follower.view
    const behind = !!listed && (listed.rev ?? 0) > state.rev
    follower.view = { state, stale: false, ...(behind ? { listed } : {}) }
    if (!behind) {
      if (follower.timer !== undefined) {
        this.note('current')
        this.report(follower.since)
      }
      this.settle(follower)
    }
    this.publish(follower)
  }

  /** Notes that the list is ahead of a conversation, which then has a moment to catch up before it is asked for again. */
  private compare(follower: Follower<ConversationView>, listed: ConversationSummary): boolean {
    const { state } = follower.view
    if (!state || !listed.rev || listed.rev <= state.rev || listed.rev <= (follower.view.listed?.rev ?? 0)) return false
    follower.view = { ...follower.view, listed }
    if (follower.timer === undefined && !follower.view.stale) {
      this.note('behind')
      follower.since = this.now()
      this.awaitAnswer(follower)
    }
    return true
  }

  private publish(follower: AnyFollower) {
    for (const listener of follower.listeners as Set<(view: AnyFollower['view']) => void>) listener(follower.view)
  }

  private followers(): AnyFollower[] { return [...(this.feed ? [this.feed] : []), ...this.conversations.values()] }

  /** Asks the host for a stream, from its cursor where it can continue, and again until it answers. */
  private ask(follower: AnyFollower) {
    this.sendFrame({ t: 'sub', stream: follower.stream, ...('conversations' in follower.view || follower.repairing ? {} : this.cursor(follower.view)) })
    this.awaitAnswer(follower)
  }

  private awaitAnswer(follower: AnyFollower, wait = Math.min(ANSWER_MAX_MS, ANSWER_MS * 2 ** Math.min(follower.asks, 10))) {
    if (follower.timer !== undefined) this.clearTimer(follower.timer)
    const from = this.now()
    follower.timer = this.setTimer(() => {
      follower.timer = undefined
      // A new connection asks for everything itself.
      if (this.status.kind !== 'online') return
      // Still arriving, on a slow connection.
      if (follower.heardAt > from) return this.awaitAnswer(follower)
      follower.asks++
      this.note('ask-again')
      this.probe()
      if (this.connection.kind === 'online') this.ask(follower)
    }, wait)
  }

  private settle(follower: AnyFollower) {
    if (follower.timer !== undefined) this.clearTimer(follower.timer)
    follower.timer = undefined
    follower.asks = 0
  }

  /** The host dropped a stream because this device fell too far behind: asked for again once the rest has arrived. */
  private dropped(follower: AnyFollower) {
    this.note('dropped')
    follower.repairing = false
    if (!follower.view.stale) {
      follower.since = this.now()
      follower.view = { ...follower.view, stale: true }
      this.publish(follower)
    }
    this.awaitAnswer(follower, DRAIN_MS)
  }

  /** Ignore the rest of a broken replay until one authoritative snapshot. */
  private repair(follower: Follower<ConversationView>) {
    this.note('repair')
    follower.repairing = true
    if (!follower.view.stale) {
      follower.since = this.now()
      follower.view = { ...follower.view, stale: true }
      this.publish(follower)
    }
    this.ask(follower)
  }

  private lost(code?: number, reason?: string) {
    this.note(`lost-${code ?? 0}`)
    this.stopTimers()
    this.endRace()
    // One that answered but could not sign in goes after the others next time.
    const dropped = this.status.kind === 'online'
    if (!dropped) this.routeIndex++
    this.failPending('The connection to the computer was lost')
    this.markStale()
    if (code === 4001 || code === 4003) {
      this.closed = true
      this.finishRefresh?.()
      this.setStatus({ kind: 'unpaired', message: reason || 'This device is no longer paired. Pair it again.' })
      return
    }
    this.noteRefusal(code, reason)
    // A connection that held is replaced at once; one that keeps dropping waits longer each time.
    if (dropped && this.attempt <= 1) {
      this.setStatus({ kind: 'connecting', attempt: this.attempt })
      this.retryTimer = this.setTimer(() => this.open(), 50)
      return
    }
    this.scheduleRetry()
  }

  /** The hosted relay said why it refused: kept for the person while the other routes are tried. */
  private noteRefusal(code?: number, reason?: string) {
    const refusal = relayRefusal(code)
    if (refusal) this.relayProblem = { code: refusal, message: reason || 'The relay refused the connection' }
  }

  private reconnectNow() {
    if (this.closed) return
    this.note('reconnect')
    this.stopTimers()
    this.endRace()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; try { socket.close(4000, 'Probe failed') } catch { /* already gone */ } }
    this.failPending('The connection to the computer was lost')
    this.markStale()
    this.open()
  }

  private scheduleRetry() {
    if (this.closed) return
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
    for (const follower of this.followers()) {
      this.settle(follower)
      follower.repairing = false
      if (follower.view.stale && !('refused' in follower.view)) continue
      if (!follower.view.stale) follower.since = this.now()
      const { refused: _, ...view } = follower.view as ConversationView
      follower.view = { ...view, stale: true } as AnyFollower['view']
      this.publish(follower)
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
