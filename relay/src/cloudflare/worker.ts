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
 *
 * On the hosted relay (ENTITLEMENT_PUBLIC_KEY set) the computer and the phone
 * each present an entitlement token from the Ambio accounts service
 * (accounts/): both must be signed in to the same account, and its plan must
 * allow the relay. The relay checks the token's signature alone, and reports
 * each account's bytes to the accounts service in batches; an account that
 * runs out loses its sessions then. Self-hosted relays need none of this.
 */
import { CLOSE, DEFAULT_LIMITS, RELAY_VERSION, hostAuthTranscript, sealedOnly, validCode, type HostToRelay, type RelayToHost } from '../relay.ts'
import { webRelayCrypto } from '../webcrypto.ts'
import { verifyEntitlement } from '../../../accounts/src/entitlement.ts'
import { ledgerStub, type DurableObjectNamespace, type LedgerEnv } from './ledger.ts'
import { deliverActivity } from './activity.ts'
import { deliverAlert } from './alert.ts'
import { pushBundle, type PushEnv } from './apns.ts'

export { Ledger } from './ledger.ts'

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
interface CloudflareSocket extends WebSocket {
  accept(): void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }

export interface Env extends LedgerEnv, PushEnv {
  HOSTS: DurableObjectNamespace
  /** The accounts service's public key for entitlement tokens (its /v1/entitlements/key); set on the hosted relay. */
  ENTITLEMENT_PUBLIC_KEY?: string
  /** Where usage is reported: a service binding to the accounts Worker, or its URL. */
  ACCOUNTS?: { fetch(request: Request | string, init?: RequestInit): Promise<Response> }
  ACCOUNTS_URL?: string
  /** Shared with the accounts service: `wrangler secret put USAGE_SECRET`. */
  USAGE_SECRET?: string
  /** Workers rate limiting, per address. */
  CONNECTS?: { limit(options: { key: string }): Promise<{ success: boolean }> }
  /** '1' on the hosted relay: computers and phones need an Ambio account. */
  REQUIRE_ACCOUNT?: string
  /** Phone sessions one computer may have at once; default 16. */
  MAX_CHANNELS?: string
  /** Tests only: how often usage is written while phones are connected. */
  FLUSH_SECONDS?: string
}

/** Usage is reported to the accounts service and the ledger at least this often while phones are connected. */
const FLUSH_MS = 5 * 60_000
/** Notifications and Live Activity updates one computer may send. */
const PUSHES_PER_MINUTE = 30
/** How long a host object trusts the ledger's answer about the daily limit. */
const LEDGER_CACHE_MS = 60_000

const ID = /^[A-Za-z0-9_-]{16,64}$/
const AUTH_MS = DEFAULT_LIMITS.authSeconds * 1000

/** Usage not yet written. Kept on the sockets: an object's memory is lost when it hibernates, their attachments are not. */
interface Unflushed { framesIn: number; framesOut: number; bytesIn: number; bytesOut: number }
type HostAttachment = { role: 'host'; hostId: string; nonce: string; since: number; authed: boolean; sessions?: number; account?: string; pushMinute?: number; pushes?: number }
type DeviceAttachment = { role: 'device'; c: number; a: string; account?: string; usage?: Unflushed; limited?: boolean }
type Attachment = HostAttachment | DeviceAttachment

interface DayUsage { day: string; sessions: number; framesIn: number; framesOut: number; bytesIn: number; bytesOut: number }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/health') return new Response('ok')
    const match = /^\/v1\/(host|connect)\/([^/]+)$/.exec(url.pathname)
    if (!match || !ID.test(match[2]!)) return new Response('Not found', { status: 404 })
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
    const address = request.headers.get('CF-Connecting-IP') ?? 'unknown'
    if (env.CONNECTS && !(await env.CONNECTS.limit({ key: address })).success) return refusal(CLOSE.rateLimited, 'Too many connections. Try again shortly.')
    const headers = new Headers(request.headers)
    headers.delete('X-Ambio-Account')
    headers.delete('X-Ambio-Relay')
    headers.delete('X-Ambio-Issued')
    const entitlement = env.ENTITLEMENT_PUBLIC_KEY ? await verifyEntitlement(env.ENTITLEMENT_PUBLIC_KEY, url.searchParams.get('token')) : undefined
    if (env.REQUIRE_ACCOUNT === '1' && !entitlement) {
      return refusal(CLOSE.accountRequired, match[1] === 'host' ? 'Sign in to Ambio on this computer to use the relay.' : 'Sign in to Ambio on this phone to use the relay.')
    }
    if (entitlement) {
      headers.set('X-Ambio-Account', entitlement.org)
      headers.set('X-Ambio-Relay', entitlement.relay ? 'allowed' : entitlement.reason ?? 'allowance')
      headers.set('X-Ambio-Issued', String(entitlement.iat))
    }
    // Every connection for a computer reaches that computer's object; the token stays here.
    return env.HOSTS.get(env.HOSTS.idFromName(match[2]!)).fetch(new Request(`${url.origin}${url.pathname}`, { headers }))
  },
}

export class HostRelay {
  private readonly ctx: DurableObjectState
  private readonly env: Env
  private ledgerOpen: { at: number; open: boolean } | undefined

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
      const account = request.headers.get('X-Ambio-Account') ?? undefined
      this.ctx.acceptWebSocket(server, ['host'])
      server.serializeAttachment({ role: 'host', hostId: hostId!, nonce, since: Date.now(), authed: false, ...(account ? { account } : {}) } satisfies HostAttachment)
      server.send(JSON.stringify({ t: 'challenge', v: RELAY_VERSION, nonce } satisfies RelayToHost))
      // Closes it if it has not signed in by then.
      if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + AUTH_MS + 500)
      return new Response(null, { status: 101, webSocket: client } as ResponseInit)
    }
    const host = this.host()
    if (!host) return this.refuse(server, client, CLOSE.hostOffline, 'The computer is not connected to the relay')
    const max = Number(this.env.MAX_CHANNELS) || DEFAULT_LIMITS.maxChannelsPerHost
    if (this.ctx.getWebSockets('device').length >= max) return this.refuse(server, client, CLOSE.busy, 'Too many connections to this computer')
    const account = request.headers.get('X-Ambio-Account') ?? undefined
    let limited = false
    const hostAccount = ((host as CloudflareSocket).deserializeAttachment() as HostAttachment).account
    if (account || hostAccount || this.env.REQUIRE_ACCOUNT === '1') {
      if (!account) return this.refuse(server, client, CLOSE.accountRequired, 'Sign in to Ambio on this phone to use the relay.')
      if (account !== hostAccount) return this.refuse(server, client, CLOSE.accountMismatch, 'This phone and the computer are signed in to different Ambio accounts.')
      const relay = request.headers.get('X-Ambio-Relay')
      const issued = Number(request.headers.get('X-Ambio-Issued'))
      // An account this relay stopped or limited stays so until a token newer than that says otherwise (Pro, or next month).
      const stoppedAt = await this.ctx.storage.get<number>(`stopped:${account}`)
      if (stoppedAt && issued <= stoppedAt) return this.refuse(server, client, CLOSE.allowanceUsed, RELAY_STOPPED)
      if (relay === 'blocked') return this.refuse(server, client, CLOSE.allowanceUsed, 'This account cannot use the relay.')
      if (relay !== 'allowed' && relay !== 'allowance') return this.refuse(server, client, CLOSE.allowanceUsed, RELAY_STOPPED)
      const limitedAt = await this.ctx.storage.get<number>(`limited:${account}`)
      // Past the allowance the phone still reads: the computer refuses its new messages.
      limited = relay === 'allowance' || (!!limitedAt && issued <= limitedAt)
    }
    // The relay's own daily spending limit, with or without accounts.
    if (!await this.relayOpen()) return this.refuse(server, client, CLOSE.capacity, 'The relay is at capacity today. Try again tomorrow, or use Tailscale.')
    const c = this.freeChannel()
    const a = await addressTag(request, hostId!)
    this.ctx.acceptWebSocket(server, ['device', `c:${c}`, ...(account ? [`a:${account}`] : [])])
    server.serializeAttachment({ role: 'device', c, a, ...(account ? { account } : {}), ...(limited ? { limited } : {}) } satisfies DeviceAttachment)
    const alarm = await this.ctx.storage.getAlarm()
    if (!alarm || alarm > Date.now() + this.flushMs) await this.ctx.storage.setAlarm(Date.now() + this.flushMs)
    const hostAttachment = (host as CloudflareSocket).deserializeAttachment() as HostAttachment
    ;(host as CloudflareSocket).serializeAttachment({ ...hostAttachment, sessions: (hostAttachment.sessions ?? 0) + 1 } satisfies HostAttachment)
    host.send(JSON.stringify({ t: 'open', c, a, ...(limited ? { limited } : {}) } satisfies RelayToHost))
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
      count(ws, attachment, 'in', message.length)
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
      const bundle = attachment.account ? pushBundle(this.env) : undefined
      return ws.send(JSON.stringify({ t: 'ready', ...(bundle ? { activityBundle: bundle, alerts: true } : {}) } satisfies RelayToHost))
    }
    switch (frame.t) {
      case 'activity':
      case 'alert': {
        if (!attachment.account || !pushBundle(this.env)) return
        const minute = Math.floor(Date.now() / 60_000)
        const pushes = attachment.pushMinute === minute ? (attachment.pushes ?? 0) + 1 : 1
        if (pushes > PUSHES_PER_MINUTE) return
        ws.serializeAttachment({ ...attachment, pushMinute: minute, pushes })
        try {
          if (frame.t === 'activity') await deliverActivity(this.env, frame)
          else if ((await deliverAlert(this.env, frame)).gone) ws.send(JSON.stringify({ t: 'gone', token: frame.token } satisfies RelayToHost))
        } catch { console.warn('Push delivery unavailable') }
        return
      }
      case 'data': {
        if (typeof frame.d !== 'string') return
        const device = this.device(frame.c)
        if (!device) return
        count(device as CloudflareSocket, (device as CloudflareSocket).deserializeAttachment() as DeviceAttachment, 'out', frame.d.length)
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
    await this.flush(socket as CloudflareSocket)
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
    else if (this.ctx.getWebSockets('device').length) await this.ctx.storage.setAlarm(now + this.flushMs)
  }

  private get flushMs() { return Number(this.env.FLUSH_SECONDS) * 1000 || FLUSH_MS }

  /** Whether the relay is under today's spending limit, asked of the ledger at most once a minute. */
  private async relayOpen(): Promise<boolean> {
    const now = Date.now()
    if (this.ledgerOpen && now - this.ledgerOpen.at < LEDGER_CACHE_MS) return this.ledgerOpen.open
    try {
      const today = await (await ledgerStub(this.env).fetch('https://ledger/today')).json() as { open: boolean }
      this.ledgerOpen = { at: now, open: today.open }
    } catch {
      // The ledger unreachable: keep the last answer, or stay open.
      this.ledgerOpen = { at: now, open: this.ledgerOpen?.open ?? true }
    }
    return this.ledgerOpen.open
  }

  /** Sends a batch of bytes per account to the accounts service; returns the accounts that may no longer use the relay. */
  private async reportUsage(usage: Record<string, number>): Promise<{ stopped: string[]; limited: string[] }> {
    const init = { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.env.USAGE_SECRET ?? ''}` }, body: JSON.stringify({ usage }) }
    const response = this.env.ACCOUNTS
      ? await this.env.ACCOUNTS.fetch('https://accounts/v1/usage', init)
      : this.env.ACCOUNTS_URL ? await fetch(`${this.env.ACCOUNTS_URL}/v1/usage`, init) : undefined
    if (!response) return { stopped: [], limited: [] }
    if (!response.ok) throw new Error(`Usage report refused: ${response.status}`)
    const result = (await response.json()) as { stopped?: string[]; limited?: string[] }
    return { stopped: result.stopped ?? [], limited: result.limited ?? [] }
  }

  /**
   * Writes usage: today's counts for this computer (the metered pilot), the
   * relay's total (the spending limit) and each account's bytes (to the
   * accounts service, for its allowance). An account past its allowance
   * loses its sessions here. Bytes the accounts service did not take are
   * kept and sent at the next flush.
   */
  private async flush(closing?: CloudflareSocket) {
    const counts = { sessions: 0, framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 }
    const charges = new Map<string, number>()
    const devices = this.ctx.getWebSockets('device') as CloudflareSocket[]
    if (closing && !devices.includes(closing)) devices.push(closing)
    for (const device of devices) {
      const attachment = device.deserializeAttachment() as Attachment
      if (attachment.role !== 'device' || !attachment.usage) continue
      const usage = attachment.usage
      counts.framesIn += usage.framesIn
      counts.framesOut += usage.framesOut
      counts.bytesIn += usage.bytesIn
      counts.bytesOut += usage.bytesOut
      if (attachment.account) charges.set(attachment.account, (charges.get(attachment.account) ?? 0) + usage.bytesIn + usage.bytesOut)
      if (device !== closing) device.serializeAttachment({ ...attachment, usage: undefined })
    }
    for (const host of this.ctx.getWebSockets('host') as CloudflareSocket[]) {
      const attachment = host.deserializeAttachment() as HostAttachment
      if (!attachment.sessions) continue
      counts.sessions += attachment.sessions
      host.serializeAttachment({ ...attachment, sessions: 0 })
    }
    if (!counts.sessions && !counts.framesIn && !counts.framesOut) return
    await Promise.all([
      ledgerStub(this.env).fetch('https://ledger/charge', { method: 'POST', body: JSON.stringify({ frames: counts.framesIn, bytes: counts.bytesIn + counts.bytesOut, sessions: counts.sessions }) })
        .then(response => response.json() as Promise<{ open: boolean }>).then(today => { this.ledgerOpen = { at: Date.now(), open: today.open } }).catch(() => {}),
      (async () => {
        if (!charges.size) return
        const pending = await this.ctx.storage.get<Record<string, number>>('unreported') ?? {}
        for (const [account, bytes] of charges) pending[account] = (pending[account] ?? 0) + bytes
        try {
          const { stopped, limited } = await this.reportUsage(pending)
          await this.ctx.storage.put('unreported', {})
          for (const account of stopped) {
            await this.ctx.storage.put(`stopped:${account}`, Date.now())
            for (const device of this.ctx.getWebSockets(`a:${account}`)) device.close(CLOSE.allowanceUsed, RELAY_STOPPED)
          }
          // Over the allowance: the phones stay, and the computer is told to refuse their new messages.
          const host = this.host()
          for (const account of limited) {
            await this.ctx.storage.put(`limited:${account}`, Date.now())
            for (const device of this.ctx.getWebSockets(`a:${account}`)) {
              const attachment = (device as CloudflareSocket).deserializeAttachment() as DeviceAttachment
              if (attachment.limited) continue
              ;(device as CloudflareSocket).serializeAttachment({ ...attachment, limited: true } satisfies DeviceAttachment)
              host?.send(JSON.stringify({ t: 'limit', c: attachment.c } satisfies RelayToHost))
            }
          }
        } catch {
          await this.ctx.storage.put('unreported', pending)
        }
      })(),
    ])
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

const RELAY_STOPPED = 'This account used far more relay than its plan this month, so the relay is stopped until next month. Home Wi-Fi and Tailscale still work.'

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

/** An upgrade accepted only to say why it is refused: a refused upgrade gives the phone no reason. */
function refusal(code: number, reason: string): Response {
  const pair = new WebSocketPair()
  const server = pair[1] as CloudflareSocket
  server.accept()
  server.close(code, reason)
  return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
}

/** Adds a frame to a phone session's unflushed usage. */
function count(socket: CloudflareSocket, attachment: DeviceAttachment, direction: 'in' | 'out', bytes: number) {
  const usage = attachment.usage ?? { framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 }
  socket.serializeAttachment({
    ...attachment,
    usage: direction === 'in'
      ? { ...usage, framesIn: usage.framesIn + 1, bytesIn: usage.bytesIn + bytes }
      : { ...usage, framesOut: usage.framesOut + 1, bytesOut: usage.bytesOut + bytes },
  } satisfies DeviceAttachment)
}
