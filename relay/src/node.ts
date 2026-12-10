/**
 * The relay on Node (`ws`), for self-hosting and Docker, and for tests:
 * `PORT=8787 node relay/src/node.ts`. Put it behind TLS (a reverse proxy)
 * so phones reach it as `wss://`.
 *
 * Paths: `/v1/host/<hostId>` for a computer, `/v1/connect/<hostId>` for a
 * phone, `/health` for a load balancer. It logs nothing about sessions.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { pathToFileURL } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import { DEFAULT_LIMITS, Relay, type RelayEndpoint, type RelayLimits } from './relay.ts'
import { webRelayCrypto } from './webcrypto.ts'

const HEARTBEAT_MS = 30_000
/** New connections allowed per address each minute. */
const CONNECTS_PER_MINUTE = 60
const ID = /^[A-Za-z0-9_-]{16,64}$/

export interface NodeRelayOptions {
  port?: number
  host?: string
  limits?: Partial<RelayLimits>
  /** Behind a proxy: trust its X-Forwarded-For for per-address limits. */
  trustProxy?: boolean
}

export interface RunningRelay {
  relay: Relay
  server: Server
  port: number
  url: string
  close(): Promise<void>
}

export async function startNodeRelay(options: NodeRelayOptions = {}): Promise<RunningRelay> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const relay = new Relay(webRelayCrypto, limits)
  // The address tag the computer sees: a salted hash, new each start, never the address itself.
  const salt = randomBytes(16)
  const tag = (address: string) => createHash('sha256').update(salt).update(address).digest('base64url').slice(0, 16)
  const connects = new Map<string, number[]>()
  const server = createServer((request, response) => {
    if (request.url === '/health') { response.writeHead(200, { 'content-type': 'text/plain' }); response.end('ok'); return }
    response.writeHead(404); response.end()
  })
  const sockets = new WebSocketServer({ server, maxPayload: limits.maxFrame + 1024, perMessageDeflate: false })
  const alive = new WeakMap<WebSocket, boolean>()

  const addressOf = (request: IncomingMessage) => {
    const forwarded = options.trustProxy ? String(request.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() : ''
    return forwarded || request.socket.remoteAddress || 'unknown'
  }
  const allowed = (address: string) => {
    const now = Date.now()
    const recent = (connects.get(address) ?? []).filter(at => now - at < 60_000)
    recent.push(now)
    connects.set(address, recent)
    return recent.length <= CONNECTS_PER_MINUTE
  }

  sockets.on('connection', (socket, request) => {
    const address = addressOf(request)
    const match = /^\/v1\/(host|connect)\/([^/?#]+)$/.exec(request.url ?? '')
    if (!match || !ID.test(match[2]!)) return socket.close(4400, 'Unknown path')
    if (!allowed(address)) return socket.close(4429, 'Too many connections. Try again shortly.')
    alive.set(socket, true)
    const peer = {
      send: (text: string) => { if (socket.readyState === socket.OPEN) socket.send(text) },
      close: (code: number, reason: string) => socket.close(code, reason),
    }
    const endpoint: RelayEndpoint = match[1] === 'host' ? relay.connectHost(match[2]!, peer) : relay.connectDevice(match[2]!, peer, tag(address))
    socket.on('message', (data, isBinary) => { if (isBinary) socket.close(4400, 'Frames are text'); else endpoint.message(String(data)) })
    socket.on('close', () => endpoint.closed())
    socket.on('error', () => socket.close())
    socket.on('pong', () => alive.set(socket, true))
  })

  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.get(socket)) { socket.terminate(); continue }
      alive.set(socket, false)
      socket.ping()
    }
    const now = Date.now()
    for (const [address, times] of connects) if (times.every(at => now - at >= 60_000)) connects.delete(address)
  }, HEARTBEAT_MS)
  heartbeat.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 8787, options.host ?? '0.0.0.0', () => resolve())
  })
  const port = (server.address() as { port: number }).port
  return {
    relay, server, port,
    url: `ws://${options.host && options.host !== '0.0.0.0' ? options.host : '127.0.0.1'}:${port}`,
    close: async () => {
      clearInterval(heartbeat)
      for (const socket of sockets.clients) socket.terminate()
      await new Promise<void>(resolve => sockets.close(() => resolve()))
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const running = await startNodeRelay({ port: Number(process.env.PORT) || 8787, host: process.env.HOST, trustProxy: process.env.TRUST_PROXY === '1' })
  console.log(`Ambio relay listening on port ${running.port}`)
}
