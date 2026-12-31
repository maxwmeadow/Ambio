/**
 * The remote gateway (docs/REMOTE_AND_MOBILE_PLAN.md §7.8): a WebSocket
 * listener on the Tailscale interface only, and a link out to a relay when
 * one is set (relayLink.ts), while remote access is on. Tailscale encrypts
 * and authenticates the machines; through the relay every session must be
 * end to end (secure.ts). Either way the gateway
 * authenticates the device by a signature with the key it registered at
 * pairing and binds the connection to it. Every request then goes through
 * RemoteCommands, which authorizes, runs and audits it.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import type { CommittedChange, ConversationSummary, Principal } from '../../src/shared/remote/changes.ts'
import {
  MAX_HOST_FRAME_BYTES, PAGES,
  PROTOCOL_VERSION, authTranscript, challengeTranscript, pairingTranscript, pairingUrl,
  type ClientFrame, type DeviceGrantsView, type ErrorCode, type HostFrame, type HostInfo, type PairingLink, type StreamRef,
} from '../../src/shared/remote/protocol.ts'
import { DEFAULT_GRANTS, type DeviceGrants } from '../policy/authorization.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import type { OpenResult } from '../store/hostStore.ts'
import { PHONE_PAGE, type RemoteCommands, type RemoteResult } from './commands.ts'
import type { DeviceRecord, DeviceRegistry } from './devices.ts'
import { base64url, ed25519PublicKey, keyId, verifyEd25519, type HostIdentity } from './identity.ts'
import { wsRoute } from './tailscale.ts'
import { Handshake, type NoiseTransport } from '../../src/shared/remote/noise.ts'
import { Unsealer, fromBase64url as fromB64, isSecureFrame, noisePrologue, pairingPsk, pairingTag, sealFrame, toBase64url, type SecureFrame } from '../../src/shared/remote/secure.ts'
import { nodeNoiseCrypto } from './noiseCrypto.ts'
import { RelayLink, type GatewaySocket, type RelayState } from './relayLink.ts'
import { relayRoute } from '../../relay/src/relay.ts'
import { LookoutSubscriptions } from './lookout.ts'
import { PhoneAlerts } from './alerts.ts'

export const GATEWAY_PORT = 7750
const PAIRING_TTL_MS = 5 * 60 * 1000
const MAX_FRAME_BYTES = 1024 * 1024
/** A subscriber this far behind is reset instead of buffered without bound (plan §7.4). */
const SUBSCRIBER_BUDGET_BYTES = 8 * 1024 * 1024
const HELLO_TIMEOUT_MS = 10_000
const HEARTBEAT_MS = 30_000
/** A sleeping phone has a short grace period to acknowledge a close. */
const CLOSE_TIMEOUT_MS = 1_000
/** Failed pairing or sign-in attempts allowed per address in ten minutes. */
const FAILURE_LIMIT = 5
/** Attachment chunks per second (about 2 MB/s of 36 KiB chunks), and the burst allowed. */
const UPLOAD_PER_SECOND = 60
const UPLOAD_BURST = 60
const FAILURE_WINDOW_MS = 10 * 60 * 1000

export interface GatewayOptions {
  service: ConversationService
  commands: RemoteCommands
  devices: DeviceRegistry
  identity: HostIdentity
  hostName: string
  /** The project names a device's grants show it. */
  projectName: (workspaceId: string) => string | undefined
  /** Where to listen: Tailscale's addresses (tailscale.ts); tests pass loopback. May be empty when a relay is set. */
  addresses: string[]
  /** A relay's base URL (`wss://…`): phones reach this computer through it as well. */
  relay?: string
  /** The Ambio account's entitlement token for the hosted relay (relayLink.ts). */
  relayToken?: () => Promise<string | undefined>
  onRelayState?: (state: RelayState) => void
  /** The port to try first; another is chosen when it is taken. */
  port?: number
  onPaired?: (device: DeviceRecord) => void
  now?: () => number
}

interface PairingOffer { secret: string; grants: DeviceGrants; expiresAt: number }

interface Subscription { stream: StreamRef; feedRev: number }

/**
 * What a phone may still do through the hosted relay once the account's
 * allowance is used, while the turns running then finish: follow them, stop
 * them and answer their requests. Nothing new starts, and nothing else is read.
 */
const FINISHING_OPS = new Set(['stop', 'decide', 'answer', 'conversation.read'])
/** Reads and uploads in many parts: attachments, images and a long conversation's older turns. */
const BULK_OPS = new Set(['attachment.put', 'attachment.read', 'image.read', 'conversation.earlier'])
/** The relay link closed after the last running turn ended: nothing more crosses the relay until the reset. The computer is still online. */
const RELAY_PAUSED = { code: 4416, reason: 'The relay is paused until next month. Home Wi-Fi and Tailscale still work.' }

interface Connection {
  socket: GatewaySocket
  address: string
  /** Through the relay: only end-to-end sessions are accepted. */
  relayed: boolean
  nonce?: string
  deviceId?: string
  principal?: Principal
  /** What it was last told it may do, as JSON; unset until it is welcomed. */
  grants?: string
  subscriptions: Map<string, Subscription>
  /** Token bucket for requests. */
  tokens: number
  /** What comes in many parts draws on its own budget (BULK_OPS): a photo is dozens of them. */
  uploadTokens: number
  uploadRefilledAt: number
  refilledAt: number
  alive: boolean
  /** It takes a conversation's latest turns first and asks for older ones. */
  pages?: boolean
  /** An end-to-end session (secure.ts): its handshake while it runs, then its transport. */
  handshake?: Handshake
  secure?: { transport: NoiseTransport; unsealer: Unsealer; remoteStatic: string }
  /** The pairing code an XXpsk3 handshake proved. */
  offerSecret?: string
}

const streamKey = (stream: StreamRef) => (stream.kind === 'feed' ? 'feed' : `conversation:${stream.conversationId}`)

export class RemoteGateway {
  /** Past the relay allowance: the conversations whose turns were running then, still streaming until they end. */
  private finishing: Set<string> | undefined
  /** Past the relay allowance with no turn left running: limited relay links are closed until the reset. */
  private relayPaused = false
  readonly options: GatewayOptions
  private readonly servers: WebSocketServer[] = []
  private readonly connections = new Set<Connection>()
  private readonly offers = new Map<string, PairingOffer>()
  private readonly failures = new Map<string, number[]>()
  private unsubscribe?: () => void
  private heartbeat?: ReturnType<typeof setInterval>
  private boundPort = 0
  private started = false
  private relayLink: RelayLink | undefined
  private readonly lookout: LookoutSubscriptions
  private readonly alerts: PhoneAlerts
  private readonly now: () => number

  constructor(options: GatewayOptions) {
    this.options = options
    this.lookout = new LookoutSubscriptions(() => this.relayLink, options.service.store, id => options.devices.active(id)?.grants, id => this.alerts.tellsOfWaiting(id))
    this.alerts = new PhoneAlerts({
      link: () => this.relayLink, store: options.service.store, devices: options.devices, host: options.identity.id, projectName: options.projectName,
      delegated: (workspaceId, conversationId) => options.commands.delegated(workspaceId, conversationId), ...(options.now ? { now: options.now } : {}),
    })
    this.now = options.now ?? Date.now
  }

  get host(): HostInfo {
    return { id: this.options.identity.id, name: this.options.hostName, key: this.options.identity.publicKey, noise: this.options.identity.noiseKey }
  }

  /** The routes a device can reach this host on, in order: direct ones first, then the relay. */
  get routes(): string[] {
    const direct = this.boundPort ? this.options.addresses.map(address => wsRoute(address, this.boundPort)) : []
    return this.started && this.options.relay ? [...direct, relayRoute(this.options.relay, this.host.id)] : direct
  }

  /** Whether remote access is running: listening, or linked to a relay. */
  get running() { return this.started }

  get relayState(): RelayState { return this.relayLink?.state ?? { kind: 'off' } }

  get port() { return this.boundPort }

  async start(): Promise<string[]> {
    if (this.started) return this.routes
    if (!this.options.addresses.length && !this.options.relay) throw new Error('Tailscale is not running on this computer. Start Tailscale, or set a relay, then turn remote access on.')
    if (this.options.addresses.length) {
      let port = this.options.port ?? GATEWAY_PORT
      try {
        await this.listenAll(port)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
        port = 0
        await this.listenAll(port)
      }
    }
    if (this.options.relay) {
      this.relayLink = new RelayLink({ url: this.options.relay, identity: this.options.identity, ...(this.options.relayToken ? { token: this.options.relayToken } : {}), accept: (socket, address) => this.accept(socket, address, true), onState: state => {
        this.options.onRelayState?.(state)
        // What happened while the relay was away goes out now.
        if (state.kind === 'online') this.alerts.flush()
      }, onGone: token => this.alerts.gone(token) })
      this.relayLink.start()
    }
    this.started = true
    this.unsubscribe = this.options.service.subscribe(changes => this.forward(changes))
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS)
    this.heartbeat.unref?.()
    return this.routes
  }

  async stop() {
    this.lookout.clear()
    this.alerts.clear()
    this.unsubscribe?.()
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.relayLink?.stop()
    this.relayLink = undefined
    this.started = false
    for (const connection of this.connections) connection.socket.close(1001, 'Remote access was turned off')
    await Promise.all(this.servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))))
    this.servers.length = 0
    this.connections.clear()
    this.offers.clear()
    this.boundPort = 0
  }

  /** A one-time pairing link for the QR code. The projects and limit are chosen on the desktop. */
  createPairing(projects: string[], grants: Partial<Omit<DeviceGrants, 'projects'>> = {}): { link: PairingLink; url: string } {
    if (!this.started) throw new Error('Turn remote access on before pairing a device.')
    if (!projects.length) throw new Error('Choose at least one project the device may use.')
    const secret = base64url(randomBytes(32))
    const expiresAt = this.now() + PAIRING_TTL_MS
    this.offers.set(secret, { secret, expiresAt, grants: { ...DEFAULT_GRANTS, ...grants, read: true, projects: [...new Set(projects)] } })
    const link: PairingLink = { version: PROTOCOL_VERSION, hostId: this.host.id, hostKey: this.host.key, hostName: this.host.name, routes: this.routes, expiresAt, secret, noiseKey: this.options.identity.noiseKey }
    return { link, url: pairingUrl(link) }
  }

  /** Ends a device's access now: its connections close and it must pair again. */
  revoke(deviceId: string): boolean {
    const revoked = this.options.devices.revoke(deviceId)
    this.disconnect(deviceId, 'This device was removed on the computer')
    return revoked
  }

  /** Closes a device's connections, for example after its grants change. */
  disconnect(deviceId: string, reason: string) {
    this.lookout.remove(deviceId)
    for (const connection of this.connections) if (connection.deviceId === deviceId) connection.socket.close(4001, reason)
  }

  /** The computer's projects changed: connected devices hear which they may use now, when that differs from what they know. */
  projectsChanged() {
    for (const connection of this.connections) {
      const device = connection.deviceId && connection.grants ? this.options.devices.active(connection.deviceId) : undefined
      if (!device) continue
      const grants = this.grantsView(device.grants)
      const known = JSON.stringify(grants)
      if (known === connection.grants) continue
      connection.grants = known
      this.send(connection, { t: 'grants', grants })
    }
  }

  connected(): string[] {
    return [...new Set([...this.connections].map(connection => connection.deviceId).filter((id): id is string => !!id))]
  }

  private async listenAll(port: number) {
    const opened: WebSocketServer[] = []
    try {
      for (const address of this.options.addresses) {
        // Every address shares one port, so a device's routes differ only by address.
        const server = await listen(address, port || this.boundPort)
        if (!this.boundPort) this.boundPort = (server.address() as { port: number }).port
        port = this.boundPort
        opened.push(server)
      }
    } catch (error) {
      await Promise.all(opened.map(server => new Promise<void>(resolve => server.close(() => resolve()))))
      this.boundPort = 0
      throw error
    }
    for (const server of opened) {
      server.on('connection', (socket, request) => this.accept(socket as WebSocket & GatewaySocket, request.socket.remoteAddress ?? 'unknown', false))
      this.servers.push(server)
    }
  }

  private accept(socket: GatewaySocket, address: string, relayed: boolean) {
    if (this.blocked(address)) {
      socket.close(4029, 'Too many failed attempts. Try again later.')
      return
    }
    if (relayed && socket.limited && this.relayPaused) {
      socket.close(RELAY_PAUSED.code, RELAY_PAUSED.reason)
      return
    }
    // A relayed phone the allowance does not limit (Ambio Pro, a new month): the pause is over.
    if (relayed && !socket.limited) { this.relayPaused = false; this.finishing = undefined }
    const connection: Connection = { socket, address, relayed, subscriptions: new Map(), tokens: 20, refilledAt: this.now(), uploadTokens: UPLOAD_BURST, uploadRefilledAt: this.now(), alive: true }
    this.connections.add(connection)
    const helloTimer = setTimeout(() => { if (!connection.nonce) socket.close(4000, 'No hello') }, HELLO_TIMEOUT_MS)
    socket.on('pong', () => { connection.alive = true })
    socket.on('limited', () => { if (connection.principal) this.limit(connection) })
    const since = this.now()
    socket.on('close', () => {
      clearTimeout(helloTimer)
      this.connections.delete(connection)
      if (connection.deviceId) console.info(`[remote] a phone disconnected (${relayed ? 'relay' : 'direct'}) after ${Math.round((this.now() - since) / 1000)} s`)
    })
    socket.on('error', () => socket.close())
    socket.on('message', (data, isBinary) => {
      if (isBinary) return this.fail(connection, 'invalid', 'Frames are JSON text')
      let frame: ClientFrame | SecureFrame
      try { frame = JSON.parse(String(data)) } catch { return this.fail(connection, 'invalid', 'Frames are JSON text') }
      if (frame && typeof frame === 'object' && isSecureFrame(frame)) return this.secureFrame(connection, frame)
      // Once a session is end to end, everything must be sealed; through the relay, from the start.
      if (connection.relayed) return this.fail(connection, 'unauthenticated', 'The relay carries only end-to-end sessions. Update Ambio on this device.', true)
      if (connection.secure || connection.handshake) return this.fail(connection, 'invalid', 'Frames must be sealed', true)
      this.handle(connection, frame as ClientFrame)
    })
  }

  /** A Noise handshake message, or a sealed protocol frame (secure.ts). */
  private secureFrame(connection: Connection, frame: SecureFrame) {
    if (frame.t === 'sealed') {
      if (!connection.secure) return this.fail(connection, 'invalid', 'Start a secure session first', true)
      let text: string | undefined
      try { text = connection.secure.unsealer.open(frame) } catch { return connection.socket.close(4003, 'The secure session broke') }
      if (text === undefined) return
      let inner: ClientFrame
      try { inner = JSON.parse(text) } catch { return this.fail(connection, 'invalid', 'Frames are JSON text') }
      return this.handle(connection, inner)
    }
    if (connection.secure || connection.nonce) return this.fail(connection, 'invalid', 'The session has already started', true)
    try {
      if (!connection.handshake) {
        const options = { initiator: false, prologue: noisePrologue(), s: this.options.identity.noise }
        if (frame.p === 'IK') connection.handshake = new Handshake(nodeNoiseCrypto, { ...options, pattern: 'IK' })
        else if (frame.p === 'XXpsk3') {
          const now = this.now()
          const offer = [...this.offers.values()].find(candidate => candidate.expiresAt >= now && typeof frame.o === 'string' && pairingTag(nodeNoiseCrypto, candidate.secret) === frame.o)
          if (!offer) {
            this.failed(connection.address, 'no current pairing code matches the secure session')
            return this.fail(connection, 'unauthenticated', 'This pairing code is wrong or has expired. Show a new one on the computer.', true)
          }
          connection.offerSecret = offer.secret
          connection.handshake = new Handshake(nodeNoiseCrypto, { ...options, pattern: 'XXpsk3', psk: pairingPsk(offer.secret) })
        } else return this.fail(connection, 'invalid', 'Unknown secure session pattern', true)
      }
      const handshake = connection.handshake
      if (typeof frame.m !== 'string') throw new Error('malformed')
      handshake.readMessage(fromB64(frame.m))
      if (!handshake.done) this.sendRaw(connection, { t: 'noise', m: toBase64url(handshake.writeMessage()) })
      if (!handshake.done) return
      const transport = handshake.transport()
      connection.secure = { transport, unsealer: new Unsealer(transport, MAX_FRAME_BYTES), remoteStatic: toBase64url(transport.remoteStatic) }
      connection.handshake = undefined
    } catch (error) {
      this.failed(connection.address, `secure session (${frame.p ?? 'continued'}) did not start: ${error instanceof Error ? error.message : String(error)}`)
      connection.socket.close(4003, 'The secure session could not start')
    }
  }

  private sendRaw(connection: Connection, frame: SecureFrame) {
    if (connection.socket.readyState === connection.socket.OPEN) connection.socket.send(JSON.stringify(frame))
  }

  private handle(connection: Connection, frame: ClientFrame) {
    if (!frame || typeof frame !== 'object' || typeof frame.t !== 'string') return this.fail(connection, 'invalid', 'Malformed frame')
    if (frame.t === 'ping') return this.send(connection, { t: 'pong', at: frame.at })
    if (!connection.nonce) {
      if (frame.t !== 'hello') return this.fail(connection, 'unauthenticated', 'Say hello first')
      if (frame.v !== PROTOCOL_VERSION) return this.fail(connection, 'version', `This computer speaks protocol ${PROTOCOL_VERSION}. Update Ambio on the older side.`)
      connection.pages = Array.isArray(frame.capabilities) && frame.capabilities.includes(PAGES)
      connection.nonce = base64url(randomBytes(32))
      return this.send(connection, { t: 'challenge', v: PROTOCOL_VERSION, host: this.host, nonce: connection.nonce, signature: this.options.identity.sign(challengeTranscript(connection.nonce, this.host.id, PROTOCOL_VERSION)) })
    }
    if (!connection.principal) {
      if (frame.t === 'pair') return this.pair(connection, frame)
      if (frame.t === 'auth') return this.authenticate(connection, frame)
      return this.fail(connection, 'unauthenticated', 'Pair or sign in first')
    }
    const device = this.options.devices.active(connection.deviceId!)
    if (!device) return connection.socket.close(4001, 'This device is no longer paired')
    switch (frame.t) {
      case 'req': return this.request(connection, frame)
      case 'sub': return this.subscribe(connection, device, frame.stream, frame.afterRev)
      case 'unsub':
        connection.subscriptions.delete(streamKey(frame.stream))
        return
      default:
        return this.fail(connection, 'invalid', `Unexpected ${frame.t}`)
    }
  }

  private pair(connection: Connection, frame: Extract<ClientFrame, { t: 'pair' }>) {
    const now = this.now()
    for (const [secret, offer] of this.offers) if (offer.expiresAt < now) this.offers.delete(secret)
    const ok = typeof frame.deviceKey === 'string' && typeof frame.proof === 'string' && typeof frame.signature === 'string'
    let key: string | undefined
    try { if (ok) { ed25519PublicKey(frame.deviceKey); key = frame.deviceKey } } catch { /* not a key */ }
    const transcript = key ? pairingTranscript(connection.nonce!, this.host.key, key, PROTOCOL_VERSION) : ''
    const offer = key ? [...this.offers.values()].find(candidate => equal(hmac(candidate.secret, transcript), frame.proof)) : undefined
    if (!key || !offer || !verifyEd25519(key, transcript, frame.signature)) {
      this.failed(connection.address, 'pairing proof or signature did not match a current code')
      return this.fail(connection, 'unauthenticated', 'This pairing code is wrong or has expired. Show a new one on the computer.', true)
    }
    if (connection.offerSecret && connection.offerSecret !== offer.secret) {
      this.failed(connection.address, 'pairing used a different code than its secure session')
      return this.fail(connection, 'unauthenticated', 'This pairing code is wrong or has expired. Show a new one on the computer.', true)
    }
    // The secret is consumed: the code works once.
    this.offers.delete(offer.secret)
    const existing = this.options.devices.active(keyId(key))
    const device = existing ?? this.options.devices.add(typeof frame.name === 'string' ? frame.name : 'Phone', key, offer.grants)
    if (existing) this.options.devices.setGrants(existing.id, offer.grants)
    if (connection.secure) this.options.devices.setNoiseKey(device.id, connection.secure.remoteStatic)
    this.bind(connection, this.options.devices.active(device.id)!)
    this.send(connection, { t: 'paired', deviceId: device.id, grants: this.grantsView(offer.grants) })
    this.welcome(connection)
    this.options.onPaired?.(this.options.devices.active(device.id)!)
  }

  private authenticate(connection: Connection, frame: Extract<ClientFrame, { t: 'auth' }>) {
    const device = typeof frame.deviceId === 'string' ? this.options.devices.active(frame.deviceId) : undefined
    if (!device || typeof frame.signature !== 'string' || !verifyEd25519(device.keys.pairing, authTranscript(connection.nonce!, this.host.id, device.id, PROTOCOL_VERSION), frame.signature)) {
      this.failed(connection.address, 'unknown device or bad sign-in signature')
      return this.fail(connection, 'unauthenticated', 'This device is not paired with this computer. Pair it again.', true)
    }
    if (connection.secure) {
      // The session's key must be the one this device uses. A device paired
      // before end-to-end sessions records its key on its first one: its
      // signature above, inside a session only the real computer can answer,
      // proves the key is the device's.
      if (device.keys.noise && device.keys.noise !== connection.secure.remoteStatic) {
        this.failed(connection.address, 'device signed in with a different Noise key than it paired with')
        return this.fail(connection, 'unauthenticated', 'This device is not paired with this computer. Pair it again.', true)
      }
      this.options.devices.setNoiseKey(device.id, connection.secure.remoteStatic)
    }
    this.bind(connection, device)
    this.welcome(connection)
  }

  private bind(connection: Connection, device: DeviceRecord) {
    connection.deviceId = device.id
    connection.principal = { kind: 'device', deviceId: device.id, name: device.name }
    this.options.devices.seen(device.id)
  }

  private welcome(connection: Connection) {
    const device = this.options.devices.active(connection.deviceId!)!
    const grants = this.grantsView(device.grants)
    connection.grants = JSON.stringify(grants)
    this.send(connection, { t: 'welcome', v: PROTOCOL_VERSION, host: this.host, deviceId: device.id, grants, capabilities: ['conversations', 'decisions', 'resume'], routes: this.routes })
    console.info(`[remote] a phone connected (${connection.relayed ? 'relay' : 'direct'})`)
    if (connection.socket.limited) this.limit(connection)
  }

  /**
   * The account's relay allowance is used. The turns running at that moment
   * keep streaming to the phone until they end (FINISHING_OPS); then every
   * limited relay link closes, and nothing more crosses the relay until the
   * reset. Without a running turn that happens at once.
   */
  private limit(connection: Connection) {
    if (this.relayPaused) return connection.socket.close(RELAY_PAUSED.code, RELAY_PAUSED.reason)
    if (!this.finishing) {
      const device = this.options.devices.active(connection.deviceId!)
      const running = (device?.grants.projects ?? []).flatMap(workspaceId => this.options.service.store.listConversations(workspaceId)).filter(summary => summary.status !== 'idle')
      this.finishing = new Set(running.map(summary => summary.id))
    }
    if (!this.finishing.size) return this.pauseRelay()
    const now = new Date(this.now())
    this.send(connection, { t: 'limits', paused: { reason: 'allowance-used', until: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1), finishing: true } })
  }

  /** The last running turn has ended: limited relay links close until the reset. */
  private pauseRelay() {
    this.finishing = undefined
    this.relayPaused = true
    for (const connection of this.connections) if (connection.socket.limited) connection.socket.close(RELAY_PAUSED.code, RELAY_PAUSED.reason)
  }

  /** While limited, only the conversations finishing their turns cross the relay. */
  private carries(connection: Connection, conversationId: string) {
    return !connection.socket.limited || !!this.finishing?.has(conversationId)
  }

  private grantsView(grants: DeviceGrants): DeviceGrantsView {
    return {
      projects: grants.projects.map(id => ({ id, name: this.options.projectName(id) ?? 'Project' })),
      converse: grants.converse, approve: grants.approve, git: grants.git, ceiling: grants.ceiling,
    }
  }

  private request(connection: Connection, frame: Extract<ClientFrame, { t: 'req' }>) {
    if (typeof frame.id !== 'string' || !frame.id || frame.id.length > 128 || typeof frame.op !== 'string') return this.fail(connection, 'invalid', 'A request needs an id and an op')
    if (!(BULK_OPS.has(frame.op) ? this.takeUpload(connection) : this.take(connection))) return this.send(connection, { t: 'res', id: frame.id, ok: false, error: { code: 'rate-limited', message: 'Too many requests. Slow down.' } })
    if (connection.socket.limited && !FINISHING_OPS.has(frame.op)) {
      return this.send(connection, { t: 'res', id: frame.id, ok: false, error: { code: 'allowance-used', message: 'This month’s relay is used up, so this phone can only follow the turn under way. At home or over Tailscale, everything works.' } })
    }
    const answer = (result: RemoteResult) => this.send(connection, result.ok ? { t: 'res', id: frame.id, ok: true, result: result.result } : { t: 'res', id: frame.id, ok: false, error: result.error })
    if (frame.op === 'connection.report') return answer(logReport(frame.args))
    // Like a stream subscription, tied to this authenticated device. Never put
    // push tokens or per-activity keys into command receipts or audit logs.
    if (frame.op === 'activity.watch') {
      if (!connection.secure) return answer({ ok: false, error: { code: 'forbidden', message: 'Use an encrypted connection.' } })
      return answer(this.lookout.register(connection.deviceId!, frame.args))
    }
    if (frame.op === 'alerts.register') {
      if (!connection.secure) return answer({ ok: false, error: { code: 'forbidden', message: 'Use an encrypted connection.' } })
      return answer(this.alerts.register(connection.deviceId!, frame.args))
    }
    // Reads that ask the computer answer later; a closed connection just drops the answer.
    // Seen on one connection is seen on every connection of the device: their lists update.
    const seen = (result: RemoteResult) => {
      const conversationId = (frame.args as { conversationId?: unknown } | undefined)?.conversationId
      if (frame.op === 'conversation.read' && result.ok && typeof conversationId === 'string') this.resendSummary(connection.deviceId, conversationId)
      return result
    }
    void Promise.resolve(this.options.commands.run(connection.principal!, frame.id, frame.op, frame.args)).then(seen).then(answer, error => {
      console.error('[host] a remote request failed', error)
      answer({ ok: false, error: { code: 'unavailable', message: 'The computer could not answer that. Try again.' } })
    })
  }

  private subscribe(connection: Connection, device: DeviceRecord, stream: StreamRef, afterRev?: number) {
    if (!stream || (stream.kind !== 'feed' && stream.kind !== 'conversation')) return this.fail(connection, 'invalid', 'Unknown stream')
    if (stream.kind === 'feed') {
      const conversations = this.options.commands.withUnread(connection.principal!, device.grants.projects.flatMap(workspaceId => this.options.service.store.listConversations(workspaceId)))
        .filter(summary => this.carries(connection, summary.id))
      connection.subscriptions.set('feed', { stream, feedRev: 0 })
      return this.send(connection, { t: 'snapshot', stream, rev: 0, state: { conversations } })
    }
    if (!this.carries(connection, String(stream.conversationId))) return this.send(connection, { t: 'error', stream, error: { code: 'allowance-used', message: 'This month’s relay is used up.' } })
    // An old conversation is read back first, then opened like any other.
    const recall = this.options.commands.recall(connection.principal!, String(stream.conversationId))
    if (recall) {
      void recall.catch(error => console.error('[host] could not read back a conversation', error)).then(() => this.openStream(connection, stream, afterRev))
      return
    }
    this.openStream(connection, stream, afterRev)
  }

  private openStream(connection: Connection, stream: Extract<StreamRef, { kind: 'conversation' }>, afterRev?: number) {
    const opened = this.options.commands.open(connection.principal!, String(stream.conversationId), afterRev, connection.pages ? PHONE_PAGE : undefined)
    if (!opened.ok) return this.send(connection, { t: 'error', stream, error: opened.error })
    const result = opened.result as OpenResult
    connection.subscriptions.set(streamKey(stream), { stream, feedRev: 0 })
    if (result.kind === 'snapshot') {
      if (afterRev !== undefined) this.send(connection, { t: 'reset', stream, reason: 'cursor-expired' })
      return this.send(connection, { t: 'snapshot', stream, rev: result.rev, state: result.state, ...(result.changed ? { changed: result.changed } : {}) })
    }
    for (const change of result.changes) this.send(connection, { t: 'change', stream, rev: change.rev, change })
    this.send(connection, { t: 'current', stream, rev: result.rev })
  }

  /** Sends committed changes to the connections following them. */
  private forward(changes: CommittedChange[]) {
    const byConversation = new Map<string, CommittedChange[]>()
    for (const change of changes) byConversation.set(change.conversationId, [...(byConversation.get(change.conversationId) ?? []), change])
    for (const [conversationId, list] of byConversation) {
      this.lookout.changed(conversationId, list)
      this.alerts.changed(conversationId, list)
      const summary = this.options.service.store.summary(conversationId)
      if (!summary) continue
      const touchesSummary = list.some(change => change.change.kind === 'conversation.created' || change.change.kind === 'conversation.updated')
      let lead: ConversationSummary | null | undefined
      const lead_ = (of: ConversationSummary) => {
        if (lead === undefined) {
          const id = this.options.commands.teamLeadOf(of.workspaceId, of.id)
          lead = (id && this.options.service.store.summary(id)) || null
        }
        return lead
      }
      for (const connection of this.connections) {
        if (!connection.deviceId) continue
        const device = this.options.devices.active(connection.deviceId)
        if (!device) { connection.socket.close(4001, 'This device is no longer paired'); continue }
        // Grants can change while connected: a project no longer allowed sends nothing more.
        if (!device.grants.projects.includes(summary.workspaceId)) {
          connection.subscriptions.delete(`conversation:${conversationId}`)
          continue
        }
        if (!this.carries(connection, conversationId)) continue
        const sub = connection.subscriptions.get(`conversation:${conversationId}`)
        if (sub) for (const change of list) this.send(connection, { t: 'change', stream: sub.stream, rev: change.rev, change })
        const feed = connection.subscriptions.get('feed')
        if (feed && touchesSummary) {
          this.sendFeed(connection, feed, summary)
          // A team task's requests show on its lead too.
          const lead = lead_(summary)
          if (lead) this.sendFeed(connection, feed, lead)
        }
      }
    }
    // A finishing turn that has ended is the last of it; when none is left, the relay pauses.
    if (this.finishing) {
      for (const id of [...this.finishing]) if ((this.options.service.store.summary(id)?.status ?? 'idle') === 'idle') this.finishing.delete(id)
      if (!this.finishing.size) this.pauseRelay()
    }
  }

  private sendFeed(connection: Connection, feed: Subscription, summary: ConversationSummary) {
    feed.feedRev++
    const [forReader] = this.options.commands.withUnread(connection.principal!, [summary])
    this.send(connection, { t: 'change', stream: feed.stream, rev: feed.feedRev, change: { kind: 'conversation', summary: forReader } })
  }

  /** A conversation's summary again, to a device's feeds, after what it has seen changed. */
  private resendSummary(deviceId: string | undefined, conversationId: string) {
    if (deviceId) this.relist(conversationId, deviceId)
  }

  /** A conversation's row again, to one device or to all, when what lists add to it changed and the conversation itself did not. */
  relist(conversationId: string, deviceId?: string) {
    const summary = this.options.service.store.summary(conversationId)
    if (!summary) return
    for (const connection of this.connections) {
      if (!connection.deviceId || deviceId && connection.deviceId !== deviceId) continue
      if (!this.options.devices.active(connection.deviceId)?.grants.projects.includes(summary.workspaceId) || !this.carries(connection, conversationId)) continue
      const feed = connection.subscriptions.get('feed')
      if (feed) this.sendFeed(connection, feed, summary)
    }
  }

  private send(connection: Connection, frame: HostFrame) {
    const { socket } = connection
    if (socket.readyState !== socket.OPEN) return
    if (socket.bufferedAmount > SUBSCRIBER_BUDGET_BYTES && (frame.t === 'change' || frame.t === 'snapshot' || frame.t === 'append')) {
      // Too far behind: drop the subscriptions and say so; the client reopens from its cursors.
      for (const sub of connection.subscriptions.values()) this.write(connection, JSON.stringify({ t: 'reset', stream: sub.stream, reason: 'budget' } satisfies HostFrame))
      connection.subscriptions.clear()
      return
    }
    const text = JSON.stringify(frame)
    // A device drops what is larger, so it hears why instead of waiting for it.
    if (text.length > MAX_HOST_FRAME_BYTES || text.length * 3 > MAX_HOST_FRAME_BYTES && Buffer.byteLength(text) > MAX_HOST_FRAME_BYTES) {
      console.error(`[remote] a ${frame.t} frame of ${Buffer.byteLength(text)} bytes is too large to send`)
      const error = { code: 'unavailable' as const, message: 'This is too large to show here. Open it on your computer.' }
      if (frame.t === 'res') return this.write(connection, JSON.stringify({ t: 'res', id: frame.id, ok: false, error } satisfies HostFrame))
      if ('stream' in frame && frame.stream) this.write(connection, JSON.stringify({ t: 'error', stream: frame.stream, error } satisfies HostFrame))
      return
    }
    this.write(connection, text)
  }

  /** Sends a frame's text, sealed when the session is end to end. */
  private write(connection: Connection, text: string) {
    if (connection.secure) for (const part of sealFrame(connection.secure.transport, text)) connection.socket.send(part)
    else connection.socket.send(text)
  }

  private fail(connection: Connection, code: ErrorCode, message: string, close = false) {
    this.send(connection, { t: 'error', error: { code, message } })
    if (close || code === 'version' || code === 'unauthenticated') connection.socket.close(4003, message.slice(0, 120))
  }

  private take(connection: Connection): boolean {
    const now = this.now()
    connection.tokens = Math.min(20, connection.tokens + ((now - connection.refilledAt) / 1000) * 5)
    connection.refilledAt = now
    if (connection.tokens < 1) return false
    connection.tokens--
    return true
  }

  private takeUpload(connection: Connection): boolean {
    const now = this.now()
    connection.uploadTokens = Math.min(UPLOAD_BURST, connection.uploadTokens + ((now - connection.uploadRefilledAt) / 1000) * UPLOAD_PER_SECOND)
    connection.uploadRefilledAt = now
    if (connection.uploadTokens < 1) return false
    connection.uploadTokens--
    return true
  }

  private failed(address: string, reason: string) {
    console.warn(`[remote] refused ${address}: ${reason}`)
    const now = this.now()
    this.failures.set(address, [...(this.failures.get(address) ?? []).filter(at => now - at < FAILURE_WINDOW_MS), now])
  }

  private blocked(address: string): boolean {
    const now = this.now()
    return (this.failures.get(address) ?? []).filter(at => now - at < FAILURE_WINDOW_MS).length >= FAILURE_LIMIT
  }

  private beat() {
    this.lookout.flush()
    this.alerts.flush()
    for (const connection of this.connections) {
      if (!connection.alive) { connection.socket.terminate(); continue }
      connection.alive = false
      connection.socket.ping()
    }
  }
}

/**
 * A phone that showed a conversation out of date for a while says what its
 * connection went through (RemoteClient.report). Only times and these words
 * reach the log.
 */
function logReport(args: unknown): RemoteResult {
  const { waitedMs, trail } = (args ?? {}) as { waitedMs?: unknown; trail?: unknown }
  const steps = Array.isArray(trail) ? trail.slice(0, 40) : []
  if (!Number.isFinite(waitedMs) || !steps.every(step => Array.isArray(step) && Number.isFinite(step[0]) && typeof step[1] === 'string' && /^[a-z0-9-]{1,24}$/.test(step[1]))) {
    return { ok: false, error: { code: 'invalid', message: 'Malformed report' } }
  }
  const seconds = (ms: number) => (ms / 1000).toFixed(1)
  console.info(`[remote] a phone showed an old conversation for ${seconds(waitedMs as number)} s: ${(steps as [number, string][]).map(([at, what]) => `${seconds(at)} ${what}`).join(', ')}`)
  return { ok: true, result: {} }
}

function listen(host: string, port: number): Promise<WebSocketServer> {
  return new Promise((resolve, reject) => {
    const options = { host, port, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false, closeTimeout: CLOSE_TIMEOUT_MS }
    const server = new WebSocketServer(options)
    server.once('listening', () => resolve(server))
    server.once('error', reject)
  })
}

const hmac = (secret: string, transcript: string) => createHmac('sha256', secret).update(transcript).digest('base64url')

function equal(a: string, b: unknown): boolean {
  if (typeof b !== 'string') return false
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
