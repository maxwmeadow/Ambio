/**
 * The remote protocol shared by the host, the desktop renderer and the phone
 * (docs/REMOTE_AND_MOBILE_PLAN.md §14.1). Code under src/shared/remote runs in
 * Node, Electron and React Native alike, so it imports nothing from Node, the
 * DOM or Electron; portable.test.mjs enforces that.
 *
 * A connection starts with `hello`. The host answers with a `challenge`
 * signed by its identity key, which the device checks against the key it
 * pinned at pairing. The device then either pairs (`pair`, proving it holds
 * the one-time secret from the QR code) or authenticates (`auth`, a
 * signature with its own pairing key). Only then are `req` and `sub` frames
 * accepted (plan §7.8, §8.2).
 */
import type { CommittedChange, ConversationSummary, EffectiveCapability } from './changes.ts'
import type { ConversationState } from './projection.ts'

export const PROTOCOL_VERSION = 1

/**
 * A client's `hello` capability: it takes a conversation's latest turns first
 * and asks for older ones (`conversation.earlier`) as they are wanted.
 */
export const PAGES = 'pages'

/** The largest frame a client accepts from a host. A host never sends a larger one. */
export const MAX_HOST_FRAME_BYTES = 8 * 1024 * 1024

/** What a client follows: the attention feed or one conversation. */
export type StreamRef =
  | { kind: 'feed' }
  | { kind: 'conversation'; workspaceId: string; conversationId: string }

/** A Secure Enclave signature over the canonical request, for consequential commands. */
export interface PresenceProof {
  keyId: string
  signedAt: number
  signature: string
}

export type ErrorCode =
  | 'forbidden'
  | 'ceiling'
  | 'not-found'
  | 'conflict'
  | 'unavailable'
  | 'invalid'
  | 'version'
  | 'rate-limited'
  | 'presence-required'
  | 'unauthenticated'
  /** The hosted relay: sign in to Ambio on the phone (or the computer) first. */
  | 'account-required'
  /** The hosted relay: the account's relay allowance for the month is used. */
  | 'allowance-used'
  /** The hosted relay: the phone and the computer are signed in to different Ambio accounts. */
  | 'account-mismatch'
  /** The hosted relay is at its daily limit, or this address connected too often. */
  | 'relay-busy'
  /** The relay allowance is used and the running turns have finished: the computer is online, but nothing crosses the relay until the reset (4416). */
  | 'relay-paused'

export interface HostInfo {
  /** The host's id: a hash of its identity key. */
  id: string
  name: string
  /** The host's Ed25519 identity key, base64url. */
  key: string
  /** The host's static Noise key (X25519), base64url, for end-to-end sessions (secure.ts). */
  noise?: string
}

export interface DeviceGrantsView {
  projects: { id: string; name: string }[]
  converse: boolean
  approve: boolean
  git: boolean
  ceiling: EffectiveCapability
}

export type ClientFrame =
  | { t: 'hello'; v: number; app: string; capabilities: string[] }
  /** Pairing: `proof` is HMAC-SHA256(secret, pairingTranscript(...)) and `signature` the device key's signature over the same transcript, both base64url. */
  | { t: 'pair'; deviceKey: string; name: string; proof: string; signature: string }
  /** A paired device: `signature` is its pairing key's Ed25519 signature over authTranscript(...), base64url. */
  | { t: 'auth'; deviceId: string; signature: string }
  /** id is the idempotency key. */
  | { t: 'req'; id: string; op: string; args: unknown; presence?: PresenceProof }
  | { t: 'sub'; stream: StreamRef; afterRev?: number }
  | { t: 'unsub'; stream: StreamRef }
  | { t: 'ping'; at: number }

export type HostFrame =
  /** `signature`: the host key's signature over challengeTranscript(nonce, host.id, v). */
  | { t: 'challenge'; v: number; host: HostInfo; nonce: string; signature: string }
  | { t: 'paired'; deviceId: string; grants: DeviceGrantsView }
  /** `routes`: how to reach the host now, so a device keeps up as routes change (a relay set, a new address). */
  | { t: 'welcome'; v: number; host: HostInfo; deviceId: string; grants: DeviceGrantsView; capabilities: string[]; routes?: string[] }
  /** What this device may use changed while it is connected, such as a project added. Older clients ignore it. */
  | { t: 'grants'; grants: DeviceGrantsView }
  | { t: 'res'; id: string; ok: true; result: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: ErrorCode; message: string } }
  /** `changed`: the turns that changed since the reader's `afterRev`, so it can keep the older ones it holds (projection.ts continueFrom). */
  | { t: 'snapshot'; stream: StreamRef; rev: number; state: ConversationState | FeedState; changed?: string[] }
  | { t: 'change'; stream: StreamRef; rev: number; change: CommittedChange | FeedChange }
  /** Ephemeral live text, never committed (plan §7.4). */
  | { t: 'append'; stream: StreamRef; itemId: string; text: string }
  | { t: 'reset'; stream: StreamRef; reason: 'cursor-expired' | 'gap' | 'budget' }
  /** After the changes a `sub` with `afterRev` asked for (none, when nothing changed): the reader is now at `rev`. Hosts with the 'resume' capability send it. */
  | { t: 'current'; stream: StreamRef; rev: number }
  /** `stream`: the subscription it refuses. */
  | { t: 'error'; error: { code: ErrorCode; message: string }; stream?: StreamRef }
  | { t: 'pong'; at: number }
  /**
   * What this connection may do. `paused`: the Ambio account's relay allowance
   * is used until `until`. `finishing`: the turns running when it ran out still
   * stream here until they end (then the computer closes the relay link with
   * 4416); nothing new starts. Sent after welcome when paused, and when it changes.
   */
  | { t: 'limits'; paused?: { reason: 'allowance-used'; until: number; finishing?: boolean } }

/** The attention feed: summaries of the conversations a device may see. It may be partial (plan §7.4). */
export interface FeedState {
  conversations: ConversationSummary[]
}
export type FeedChange = { kind: 'conversation'; summary: ConversationSummary }

/** What the host signs in its challenge. */
export const challengeTranscript = (nonce: string, hostId: string, version: number) => `ambio-remote-challenge:${version}:${hostId}:${nonce}`
/** What a paired device signs to authenticate. Binds the host, the nonce and the device. */
export const authTranscript = (nonce: string, hostId: string, deviceId: string, version: number) => `ambio-remote-auth:${version}:${hostId}:${deviceId}:${nonce}`
/** What the pairing proof covers: both keys, the nonce and the version (plan §8.2). */
export const pairingTranscript = (nonce: string, hostKey: string, deviceKey: string, version: number) => `ambio-remote-pair:${version}:${hostKey}:${deviceKey}:${nonce}`

/** A route through a relay (relay/src/relay.ts relayRoute): usable only end to end. */
export const isRelayRoute = (route: string) => /^wss?:\/\/[^?#]+\/v1\/connect\/[A-Za-z0-9_-]+$/.test(route)

/** The QR code's link. The secret rides in the fragment, so it never reaches a server if opened on the web. */
export interface PairingLink {
  version: number
  hostId: string
  hostKey: string
  hostName: string
  /** Routes to try, in order: `ws://<tailscale address>:<port>`, then the relay's `wss://…/v1/connect/<hostId>`. */
  routes: string[]
  expiresAt: number
  secret: string
  /** The host's static Noise key: when present, pairing runs end to end (secure.ts). */
  noiseKey?: string
}

// Hand-rolled query handling: React Native's URLSearchParams has been incomplete.
const pairs = (entries: [string, string][]) => entries.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')

export function pairingUrl(link: PairingLink): string {
  const entries: [string, string][] = [['v', String(link.version)], ['h', link.hostId], ['ik', link.hostKey], ['n', link.hostName], ['e', String(link.expiresAt)]]
  if (link.noiseKey) entries.push(['nk', link.noiseKey])
  for (const route of link.routes) entries.push(['r', route])
  return `ambio://pair?${pairs(entries)}#s=${link.secret}`
}

export function parsePairingUrl(url: string): PairingLink | undefined {
  const match = /^ambio(?:-[a-z]+)?:\/\/pair\?([^#]*)#s=([A-Za-z0-9_-]+)$/.exec(url.trim())
  if (!match) return undefined
  const values = new Map<string, string[]>()
  for (const part of match[1].split('&')) {
    const at = part.indexOf('=')
    if (at < 1) continue
    let value: string
    try { value = decodeURIComponent(part.slice(at + 1).replace(/\+/g, ' ')) } catch { return undefined }
    const key = part.slice(0, at)
    values.set(key, [...(values.get(key) ?? []), value])
  }
  const one = (key: string) => values.get(key)?.[0]
  const version = Number(one('v'))
  const expiresAt = Number(one('e'))
  const hostId = one('h')
  const hostKey = one('ik')
  const hostName = one('n')
  const routes = (values.get('r') ?? []).filter(route => /^wss?:\/\//.test(route))
  if (!Number.isFinite(version) || !Number.isFinite(expiresAt) || !hostId || !hostKey || !hostName || !routes.length) return undefined
  const noiseKey = one('nk')
  return { version, hostId, hostKey, hostName, routes, expiresAt, secret: match[2], ...(noiseKey && /^[A-Za-z0-9_-]{43}$/.test(noiseKey) ? { noiseKey } : {}) }
}
