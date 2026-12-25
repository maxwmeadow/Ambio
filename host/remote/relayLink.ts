/**
 * The computer's connection out to a relay (relay/src/relay.ts): it signs in
 * with the host's identity key and turns each phone the relay pairs with it
 * into a socket the gateway accepts like any other, except that it must run
 * end to end. It reconnects with backoff while remote access is on.
 */
import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import { hostAuthTranscript, type HostToRelay, type RelayToHost } from '../../relay/src/relay.ts'
import type { HostIdentity } from './identity.ts'

const BACKOFF_MIN_MS = 1_000
const BACKOFF_MAX_MS = 60_000
const PING_MS = 25_000

/** The part of a `ws` socket the gateway uses. */
export interface GatewaySocket {
  readonly readyState: number
  readonly OPEN: number
  readonly bufferedAmount: number
  send(text: string): void
  close(code?: number, reason?: string): void
  terminate(): void
  ping(): void
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown
  on(event: 'close' | 'pong' | 'error', listener: () => void): unknown
  /** Through the hosted relay, when the account's allowance is used: the phone reads, but sends nothing new. */
  readonly limited?: boolean
  on(event: 'limited', listener: () => void): unknown
}

/** One phone's session through the relay, as a socket. */
class RelayedSocket extends EventEmitter implements GatewaySocket {
  readonly OPEN = 1
  readyState = 1
  private readonly link: RelayLink
  readonly c: number
  limited: boolean
  constructor(link: RelayLink, c: number, limited = false) {
    super()
    this.link = link
    this.c = c
    this.limited = limited
  }
  limit() {
    if (this.limited) return
    this.limited = true
    this.emit('limited')
  }
  get bufferedAmount() { return this.link.bufferedAmount }
  send(text: string) { if (this.readyState === this.OPEN) this.link.send({ t: 'data', c: this.c, d: text }) }
  close(code = 1000, reason = '') {
    if (this.readyState !== this.OPEN) return
    this.link.send({ t: 'close', c: this.c, code, reason: reason.slice(0, 120) })
    this.ended()
  }
  terminate() { this.close(1001, '') }
  // The relay link has its own heartbeat; a relayed session is alive while it is.
  ping() { queueMicrotask(() => this.emit('pong')) }
  receive(text: string) { if (this.readyState === this.OPEN) this.emit('message', text, false) }
  ended() {
    if (this.readyState !== this.OPEN) return
    this.readyState = 3
    this.emit('close')
  }
}

/** `code` is the relay's close code when it refused the link (relay.ts CLOSE), e.g. 4410 when the computer must sign in. */
export type RelayState = { kind: 'off' } | { kind: 'connecting' } | { kind: 'online' } | { kind: 'offline'; error?: string; code?: number }

export interface RelayLinkOptions {
  /** The relay's base URL, `wss://…`. */
  url: string
  identity: HostIdentity
  /**
   * The Ambio account's entitlement token, fetched before each connection:
   * the hosted relay needs the computer signed in. Self-hosted relays need
   * none; undefined sends none.
   */
  token?: () => Promise<string | undefined>
  /** A phone's session arrived; `address` is the relay's opaque tag for where it came from. */
  accept(socket: GatewaySocket, address: string): void
  onState?(state: RelayState): void
  /** A push token nothing receives any more. */
  onGone?(token: string): void
  /** How often the link is checked. */
  pingMs?: number
}

export class RelayLink {
  private readonly options: RelayLinkOptions
  private socket: WebSocket | undefined
  private readonly channels = new Map<number, RelayedSocket>()
  private attempt = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private pinger: ReturnType<typeof setInterval> | undefined
  private stopped = true
  state: RelayState = { kind: 'off' }
  /** The app the relay may push to, and whether it carries notifications too. */
  activityBundle?: string
  alerts = false

  constructor(options: RelayLinkOptions) { this.options = options }

  get url() { return `${this.options.url.replace(/\/+$/, '')}/v1/host/${this.options.identity.id}` }
  get bufferedAmount() { return this.socket?.bufferedAmount ?? 0 }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.open()
  }

  stop() {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    this.drop()
    this.socket?.close(1000, 'Remote access was turned off')
    this.socket = undefined
    this.setState({ kind: 'off' })
  }

  send(frame: HostToRelay) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame))
  }

  private open() {
    if (this.stopped) return
    this.setState({ kind: 'connecting' })
    const tokenFor = this.options.token
    if (!tokenFor) return this.connect(undefined)
    tokenFor().then(token => this.connect(token), () => this.connect(undefined))
  }

  private connect(token: string | undefined) {
    if (this.stopped) return
    const socket = new WebSocket(token ? `${this.url}?token=${encodeURIComponent(token)}` : this.url, { perMessageDeflate: false, handshakeTimeout: 15_000 })
    this.socket = socket
    let ready = false
    let answered = true
    socket.on('pong', () => { answered = true })
    socket.on('message', (data, isBinary) => {
      if (isBinary || this.socket !== socket) return
      let frame: RelayToHost
      try { frame = JSON.parse(String(data)) } catch { return }
      switch (frame.t) {
        case 'challenge': {
          const { identity } = this.options
          return this.send({ t: 'auth', key: identity.publicKey, signature: identity.sign(hostAuthTranscript(identity.id, frame.nonce)) })
        }
        case 'ready':
          this.activityBundle = frame.activityBundle
          this.alerts = frame.alerts === true
          ready = true
          this.attempt = 0
          this.setState({ kind: 'online' })
          return
        case 'gone': return this.options.onGone?.(frame.token)
        case 'open': {
          if (!ready || this.channels.has(frame.c)) return
          const channel = new RelayedSocket(this, frame.c, frame.limited === true)
          this.channels.set(frame.c, channel)
          channel.on('close', () => this.channels.delete(frame.c))
          return this.options.accept(channel, `relay:${typeof frame.a === 'string' ? frame.a : 'unknown'}`)
        }
        case 'limit': return this.channels.get(frame.c)?.limit()
        case 'data': return this.channels.get(frame.c)?.receive(frame.d)
        case 'close': return this.channels.get(frame.c)?.ended()
      }
    })
    socket.on('error', () => { /* the close event follows */ })
    socket.on('close', (code, reason) => {
      if (this.socket !== socket) return
      this.socket = undefined
      if (this.pinger) clearInterval(this.pinger)
      this.drop()
      if (this.stopped) return
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(this.attempt++, 6)) * (0.5 + Math.random() / 2)
      this.setState({ kind: 'offline', ...(reason.length ? { error: String(reason) } : {}), ...(code >= 4000 ? { code } : {}) })
      this.retry = setTimeout(() => this.open(), delay)
      this.retry.unref?.()
    })
    socket.on('open', () => {
      // Keeps proxies and the relay from dropping an idle link, and finds one
      // that died without a close: after sleep or a network change the relay
      // would go on sending phones to a computer that hears nothing.
      this.pinger = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        if (!answered) return socket.terminate()
        answered = false
        socket.ping()
      }, this.options.pingMs ?? PING_MS)
      this.pinger.unref?.()
    })
  }

  private drop() {
    for (const channel of this.channels.values()) channel.ended()
    this.channels.clear()
  }

  private setState(state: RelayState) {
    this.state = state
    this.options.onState?.(state)
  }
}
