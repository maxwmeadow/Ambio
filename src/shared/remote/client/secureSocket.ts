/**
 * A WebSocket that runs a Noise handshake first and then seals every frame
 * (../secure.ts). The client runtime uses it like any socket: `onopen` fires
 * once the session is up, `send` and `onmessage` carry the protocol's own
 * frames in the clear on this side only.
 */
import type { KeyPair, NoiseCrypto, NoisePattern, NoiseTransport } from '../noise.ts'
import { NoiseError } from '../noise.ts'
import { Unsealer, fromBase64url, isSecureFrame, sealFrame, startHandshake, toBase64url, type SecureFrame } from '../secure.ts'
import { MAX_HOST_FRAME_BYTES } from '../protocol.ts'
import type { WebSocketLike } from './remoteClient.ts'

const OPEN = 1

export interface SecureSocketOptions {
  crypto: NoiseCrypto
  /** This device's static Noise key. */
  s: KeyPair
  pattern: NoisePattern
  /** The computer's static key: known before IK; checked after XXpsk3 when given. */
  remoteKey?: Uint8Array
  psk?: Uint8Array
  /** XXpsk3: which pairing code (secure.ts pairingTag). */
  tag?: string
}

export class SecureSocket implements WebSocketLike {
  onopen: ((event: unknown) => void) | null = null
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onactivity: (() => void) | null = null
  ontoolarge: (() => void) | null = null
  private readonly inner: WebSocketLike
  private readonly options: SecureSocketOptions
  private transport: NoiseTransport | undefined
  private unsealer: Unsealer | undefined
  private handshake: ReturnType<typeof startHandshake>['handshake'] | undefined

  constructor(inner: WebSocketLike, options: SecureSocketOptions) {
    this.inner = inner
    this.options = options
    inner.onopen = () => this.begin()
    inner.onclose = event => this.onclose?.(event)
    inner.onerror = event => this.onerror?.(event)
    inner.onmessage = event => this.receive(event.data)
  }

  /** Open only once the session is up. */
  get readyState() { return this.transport ? this.inner.readyState : this.inner.readyState === OPEN ? 0 : this.inner.readyState }

  /** The computer's static key, as the handshake proved it. */
  get remoteStatic(): Uint8Array | undefined { return this.transport?.remoteStatic }

  send(data: string) {
    if (!this.transport) throw new Error('The secure session is not open yet')
    for (const frame of sealFrame(this.transport, data)) this.inner.send(frame)
  }

  close(code?: number, reason?: string) { this.inner.close(code, reason) }

  private begin() {
    try {
      const { handshake, first } = startHandshake(this.options.crypto, { pattern: this.options.pattern, s: this.options.s, ...(this.options.remoteKey && this.options.pattern === 'IK' ? { rs: this.options.remoteKey } : {}), ...(this.options.psk ? { psk: this.options.psk } : {}), ...(this.options.tag ? { tag: this.options.tag } : {}) })
      this.handshake = handshake
      this.inner.send(first)
    } catch {
      this.fail('Could not start a secure session')
    }
  }

  private receive(data: unknown) {
    let frame: SecureFrame | { t: string; error?: { message?: string } }
    try { frame = JSON.parse(typeof data === 'string' ? data : String(data)) } catch { return this.fail('The computer sent something unreadable') }
    if (!frame || typeof frame !== 'object') return this.fail('The computer sent something unreadable')
    // A computer refusing before the session is up says why in the clear.
    if (!this.transport && frame.t === 'error') return this.onmessage?.({ data })
    if (!isSecureFrame(frame)) return this.fail('The computer did not answer securely')
    try {
      if (frame.t === 'noise') return this.advance(frame)
      if (!this.unsealer) return this.fail('The computer sent a sealed frame too early')
      const text = this.unsealer.open(frame)
      if (text !== undefined) this.onmessage?.({ data: text })
      else this.onactivity?.()
    } catch (error) {
      this.fail(error instanceof NoiseError ? 'The secure session broke' : 'The computer sent something unreadable')
    }
  }

  private advance(frame: Extract<SecureFrame, { t: 'noise' }>) {
    const handshake = this.handshake
    if (!handshake || handshake.done) return this.fail('Unexpected handshake message')
    handshake.readMessage(fromBase64url(frame.m))
    if (!handshake.done) this.inner.send(JSON.stringify({ t: 'noise', m: toBase64url(handshake.writeMessage()) } satisfies SecureFrame))
    if (!handshake.done) return
    const transport = handshake.transport()
    const expected = this.options.remoteKey
    if (expected && !sameBytes(expected, transport.remoteStatic)) return this.fail('This is not the computer this device paired with')
    this.transport = transport
    this.unsealer = new Unsealer(transport, MAX_HOST_FRAME_BYTES, () => this.ontoolarge?.())
    this.handshake = undefined
    this.onopen?.({})
  }

  /**
   * Before the session is up, whoever answered may not be the paired computer
   * (4003: pair again). After it, the computer proved itself, so a broken
   * session is only a lost connection, and is made again.
   */
  private fail(reason: string) {
    const code = this.transport ? 4000 : 4003
    const onclose = this.onclose
    this.onclose = null
    try { this.inner.close(code, reason) } catch { /* closed */ }
    onclose?.({ code, reason })
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}
