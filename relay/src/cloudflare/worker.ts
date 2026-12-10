/**
 * The relay on Cloudflare Workers (docs/REMOTE_AND_MOBILE_PLAN.md §7.12,
 * §6.3): one Durable Object per computer, named by its host id, holding the
 * computer's link and its phones' sessions. It uses WebSocket Hibernation,
 * so an idle computer costs no duration: the object sleeps between frames,
 * WebSocket pings are answered without waking it, and what it must remember
 * about each socket lives in the socket's attachment, not in memory.
 *
 * It follows the same protocol and rules as the portable core
 * (../relay.ts): the computer signs the challenge with its identity key,
 * phones may send only Noise and sealed frames, and nothing is stored
 * except, per computer, today's frame and byte counts for metering.
 */
import { CLOSE, DEFAULT_LIMITS, RELAY_VERSION, hostAuthTranscript, sealedOnly, validCode, type HostToRelay, type RelayToHost } from '../relay.ts'
import { webRelayCrypto } from '../webcrypto.ts'

/** The Workers types this file needs, declared here so the repository's own type check does not need @cloudflare/workers-types. */
interface DurableObjectState {
  acceptWebSocket(socket: WebSocket, tags?: string[]): void
  getWebSockets(tag?: string): WebSocket[]
  storage: {
    get<T>(key: string): Promise<T | undefined>
    put(key: string, value: unknown): Promise<void>
    setAlarm(at: number): Promise<void>
    getAlarm(): Promise<number | null>
  }
}
interface DurableObjectNamespace { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } }
interface CloudflareSocket extends WebSocket {
  accept(): void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }

export interface Env {
  HOSTS: DurableObjectNamespace
  /** Phone sessions one computer may have at once; default 16. */
  MAX_CHANNELS?: string
}

const ID = /^[A-Za-z0-9_-]{16,64}$/
const AUTH_MS = DEFAULT_LIMITS.authSeconds * 1000

type HostAttachment = { role: 'host'; hostId: string; nonce: string; since: number; authed: boolean }
type DeviceAttachment = { role: 'device'; c: number; a: string }
type Attachment = HostAttachment | DeviceAttachment

interface DayUsage { day: string; sessions: number; framesIn: number; framesOut: number; bytesIn: number; bytesOut: number }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/health') return new Response('ok')
    const match = /^\/v1\/(host|connect)\/([^/]+)$/.exec(url.pathname)
    if (!match || !ID.test(match[2]!)) return new Response('Not found', { status: 404 })
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
    // Every connection for a computer reaches that computer's object.
    return env.HOSTS.get(env.HOSTS.idFromName(match[2]!)).fetch(request)
  },
}

export class HostRelay {
  private readonly ctx: DurableObjectState
  private readonly env: Env
  /** Counts in memory between flushes; lost frames of metering on eviction are acceptable for a pilot. */
  private pending: Omit<DayUsage, 'day'> = { sessions: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 }

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx
    this.env = env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const [, role, hostId] = /^\/v1\/(host|connect)\/([^/]+)$/.exec(url.pathname) ?? []
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1] as CloudflareSocket
    if (role === 'host') {
      const nonce = webRelayCrypto.nonce()
      this.ctx.acceptWebSocket(server, ['host'])
      server.serializeAttachment({ role: 'host', hostId: hostId!, nonce, since: Date.now(), authed: false } satisfies HostAttachment)
      server.send(JSON.stringify({ t: 'challenge', v: RELAY_VERSION, nonce } satisfies RelayToHost))
      // Closes it if it has not signed in by then.
      if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + AUTH_MS + 500)
      return new Response(null, { status: 101, webSocket: client } as ResponseInit)
    }
    const host = this.host()
    if (!host) return this.refuse(server, client, CLOSE.hostOffline, 'The computer is not connected to the relay')
    const max = Number(this.env.MAX_CHANNELS) || DEFAULT_LIMITS.maxChannelsPerHost
    if (this.ctx.getWebSockets('device').length >= max) return this.refuse(server, client, CLOSE.busy, 'Too many connections to this computer')
    const c = this.freeChannel()
    const a = await addressTag(request, hostId!)
    this.ctx.acceptWebSocket(server, ['device', `c:${c}`])
    server.serializeAttachment({ role: 'device', c, a } satisfies DeviceAttachment)
    this.pending.sessions++
    host.send(JSON.stringify({ t: 'open', c, a } satisfies RelayToHost))
    return new Response(null, { status: 101, webSocket: client } as ResponseInit)
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    const ws = socket as CloudflareSocket
    const attachment = ws.deserializeAttachment() as Attachment
    if (typeof message !== 'string') return ws.close(CLOSE.notSealed, 'Frames are text')
    if (message.length > DEFAULT_LIMITS.maxFrame) return ws.close(CLOSE.tooLarge, 'Frame too large')
    if (attachment.role === 'device') {
      const host = this.host()
      if (!host) return ws.close(CLOSE.hostOffline, 'The computer disconnected from the relay')
      if (!sealedOnly(message)) {
        ws.close(CLOSE.notSealed, 'The relay carries only end-to-end encrypted sessions')
        return host.send(JSON.stringify({ t: 'close', c: attachment.c } satisfies RelayToHost))
      }
      this.pending.framesIn++
      this.pending.bytesIn += message.length
      return host.send(JSON.stringify({ t: 'data', c: attachment.c, d: message } satisfies RelayToHost))
    }
    let frame: HostToRelay
    try { frame = JSON.parse(message) } catch { return ws.close(CLOSE.notSealed, 'Unreadable frame') }
    if (!attachment.authed) {
      if (frame.t !== 'auth') return ws.close(CLOSE.unauthenticated, 'Sign in first')
      const ok = typeof frame.key === 'string' && typeof frame.signature === 'string' && await verifyHost(attachment.hostId, attachment.nonce, frame.key, frame.signature)
      if (!ok) return ws.close(CLOSE.unauthenticated, 'This computer could not prove its key')
      // A computer that reconnects replaces its old link and the phones on it.
      const old = this.host(socket)
      old?.close(CLOSE.replaced, 'The computer connected again')
      for (const device of this.ctx.getWebSockets('device')) device.close(CLOSE.hostOffline, 'The computer disconnected from the relay')
      ws.serializeAttachment({ ...attachment, authed: true } satisfies HostAttachment)
      return ws.send(JSON.stringify({ t: 'ready' } satisfies RelayToHost))
    }
    switch (frame.t) {
      case 'data': {
        if (typeof frame.d !== 'string') return
        const device = this.device(frame.c)
        if (!device) return
        this.pending.framesOut++
        this.pending.bytesOut += frame.d.length
        return device.send(frame.d)
      }
      case 'close': return this.device(frame.c)?.close(validCode(frame.code), typeof frame.reason === 'string' ? frame.reason.slice(0, 120) : '')
      case 'ping': return
      default: return ws.close(CLOSE.notSealed, 'Unexpected frame')
    }
  }

  async webSocketClose(socket: WebSocket) {
    const attachment = (socket as CloudflareSocket).deserializeAttachment() as Attachment
    if (attachment.role === 'device') {
      this.host()?.send(JSON.stringify({ t: 'close', c: attachment.c } satisfies RelayToHost))
    } else if (attachment.authed && !this.host(socket)) {
      for (const device of this.ctx.getWebSockets('device')) device.close(CLOSE.hostOffline, 'The computer disconnected from the relay')
    }
    await this.flush()
  }

  async webSocketError(socket: WebSocket) { await this.webSocketClose(socket) }

  /** Signs out computers that never signed in, and writes the day's counts. */
  async alarm() {
    const now = Date.now()
    let waiting = false
    for (const socket of this.ctx.getWebSockets('host')) {
      const attachment = (socket as CloudflareSocket).deserializeAttachment() as HostAttachment
      if (attachment.authed) continue
      if (now - attachment.since >= AUTH_MS) socket.close(CLOSE.unauthenticated, 'Sign in first')
      else waiting = true
    }
    await this.flush()
    if (waiting) await this.ctx.storage.setAlarm(now + AUTH_MS)
  }

  /** Today's counts for this computer, for the metered pilot. */
  private async flush() {
    const counts = this.pending
    if (!counts.sessions && !counts.framesIn && !counts.framesOut) return
    this.pending = { sessions: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 }
    const day = new Date().toISOString().slice(0, 10)
    const stored = await this.ctx.storage.get<DayUsage>('usage')
    const base = stored?.day === day ? stored : { day, sessions: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 }
    await this.ctx.storage.put('usage', {
      day, sessions: base.sessions + counts.sessions, framesIn: base.framesIn + counts.framesIn, framesOut: base.framesOut + counts.framesOut,
      bytesIn: base.bytesIn + counts.bytesIn, bytesOut: base.bytesOut + counts.bytesOut,
    } satisfies DayUsage)
  }

  /** The signed-in computer's link, other than `except`. */
  private host(except?: WebSocket): WebSocket | undefined {
    return this.ctx.getWebSockets('host').find(socket => socket !== except && ((socket as CloudflareSocket).deserializeAttachment() as HostAttachment).authed)
  }

  private device(c: unknown): WebSocket | undefined {
    return typeof c === 'number' ? this.ctx.getWebSockets(`c:${c}`)[0] : undefined
  }

  private freeChannel(): number {
    for (;;) {
      const c = 1 + Math.floor(Math.random() * 0x7fffffff)
      if (!this.ctx.getWebSockets(`c:${c}`).length) return c
    }
  }

  private refuse(server: CloudflareSocket, client: WebSocket, code: number, reason: string): Response {
    // Accepted only to say why: a refused upgrade gives the phone no reason.
    server.accept()
    server.close(code, reason)
    return new Response(null, { status: 101, webSocket: client } as ResponseInit)
  }
}

async function verifyHost(hostId: string, nonce: string, key: string, signature: string): Promise<boolean> {
  try {
    return (await webRelayCrypto.hostId(key)) === hostId && (await webRelayCrypto.verify(key, hostAuthTranscript(hostId, nonce), signature))
  } catch {
    return false
  }
}

/** An opaque tag of the phone's address for the computer's rate limits: salted by the host id, never the address. */
async function addressTag(request: Request, hostId: string): Promise<string> {
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${hostId}:${address}`)))
  return btoa(String.fromCharCode(...digest.subarray(0, 12))).replace(/\+/g, '-').replace(/\//g, '_')
}
