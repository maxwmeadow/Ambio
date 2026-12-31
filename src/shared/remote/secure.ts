/**
 * The end-to-end layer under the remote protocol (docs/REMOTE_AND_MOBILE_PLAN.md
 * §8.2): a Noise handshake, then every protocol frame sealed. Over Tailscale
 * it is optional; over the relay it is the only way in, so the relay forwards
 * bytes it cannot read.
 *
 * On the wire, still JSON text:
 * - `{t:'noise', p, o?, m}`: the device's handshake message, naming the
 *   pattern (`XXpsk3` to pair, `IK` to reconnect) and, when pairing, a tag
 *   that tells the computer which pairing code it is (not the secret);
 * - `{t:'noise', m}`: the computer's handshake message;
 * - `{t:'sealed', m, more?}`: a sealed part of a protocol frame. A frame
 *   larger than one Noise message is split into parts; `more` marks every
 *   part but the last.
 *
 * Inside the session the protocol runs as before (hello, challenge, pair or
 * auth), so device keys and grants are checked the same way on every route.
 */
import { Handshake, NOISE_MAX_MESSAGE, openMessage, sealMessage, type NoiseCrypto, type NoisePattern, type NoiseTransport } from './noise.ts'
import { PROTOCOL_VERSION } from './protocol.ts'

export type SecureFrame =
  | { t: 'noise'; p?: NoisePattern; o?: string; m: string }
  | { t: 'sealed'; m: string; more?: true }

export const isSecureFrame = (frame: { t?: unknown }): frame is SecureFrame => frame.t === 'noise' || frame.t === 'sealed'

/** Both sides bind the handshake to the protocol version. */
export const noisePrologue = () => utf8Encode(`ambio-remote/${PROTOCOL_VERSION}`)

/** The pairing code's secret as Noise's 32-byte PSK. */
export function pairingPsk(secret: string): Uint8Array {
  const psk = fromBase64url(secret)
  if (psk.length !== 32) throw new Error('This pairing code is malformed')
  return psk
}

/** Names a pairing code without revealing its secret. */
export const pairingTag = (crypto: NoiseCrypto, secret: string) => toBase64url(crypto.sha256(utf8Encode(`ambio-pair-offer:${secret}`))).slice(0, 22)

/** A Noise message carries at most this much of a frame (its limit, less the tag). */
const PART_BYTES = NOISE_MAX_MESSAGE - 16

/** A protocol frame's text, sealed into one or more wire frames. */
export function sealFrame(transport: NoiseTransport, text: string): string[] {
  const bytes = utf8Encode(text)
  const out: string[] = []
  for (let at = 0; at < bytes.length || at === 0; at += PART_BYTES) {
    const last = at + PART_BYTES >= bytes.length
    out.push(JSON.stringify({ t: 'sealed', m: toBase64url(sealMessage(transport, bytes.subarray(at, at + PART_BYTES))), ...(last ? {} : { more: true }) } satisfies SecureFrame))
    if (last) break
  }
  return out
}

/** Opens sealed parts in order; returns a frame's text once its last part arrives. */
export class Unsealer {
  private readonly transport: NoiseTransport
  private readonly maxBytes: number
  private readonly onTooLarge?: () => void
  private parts: Uint8Array[] = []
  private size = 0
  /** `onTooLarge`: skip a frame that is too large and say so, instead of throwing. */
  constructor(transport: NoiseTransport, maxBytes: number, onTooLarge?: () => void) {
    this.transport = transport
    this.maxBytes = maxBytes
    this.onTooLarge = onTooLarge
  }
  /** Throws on a part that fails to open, and on a frame that is too large unless those are skipped. */
  open(frame: Extract<SecureFrame, { t: 'sealed' }>): string | undefined {
    if (typeof frame.m !== 'string') throw new Error('A sealed frame is malformed')
    const part = openMessage(this.transport, fromBase64url(frame.m))
    this.size += part.length
    if (this.size > this.maxBytes) {
      if (!this.onTooLarge) throw new Error('A frame is too large')
      // Every part is still opened, which keeps the session in step for the frames after it.
      this.parts = []
      if (frame.more) return undefined
      this.size = 0
      this.onTooLarge()
      return undefined
    }
    this.parts.push(part)
    if (frame.more) return undefined
    const whole = new Uint8Array(this.size)
    let at = 0
    for (const piece of this.parts) { whole.set(piece, at); at += piece.length }
    this.parts = []
    this.size = 0
    return utf8Decode(whole)
  }
}

/** The device's side of a handshake, as wire frames. */
export function startHandshake(crypto: NoiseCrypto, options: { pattern: NoisePattern; s: { publicKey: Uint8Array; secretKey: Uint8Array }; rs?: Uint8Array; psk?: Uint8Array; tag?: string }): { handshake: Handshake; first: string } {
  const handshake = new Handshake(crypto, { pattern: options.pattern, initiator: true, prologue: noisePrologue(), s: options.s, ...(options.rs ? { rs: options.rs } : {}), ...(options.psk ? { psk: options.psk } : {}) })
  const first: SecureFrame = { t: 'noise', p: options.pattern, ...(options.tag ? { o: options.tag } : {}), m: toBase64url(handshake.writeMessage()) }
  return { handshake, first: JSON.stringify(first) }
}

// Base64url and UTF-8 by hand: React Native has no Buffer, and this code
// must not depend on which text globals its JavaScript engine has.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const LOOKUP: Record<string, number> = Object.fromEntries([...ALPHABET].map((char, index) => [char, index]))

export function toBase64url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63]!
    if (i + 2 < bytes.length) out += ALPHABET[n & 63]!
  }
  return out
}

export function fromBase64url(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '')
  if (clean.length % 4 === 1) throw new Error('Not base64url')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let buffer = 0, bits = 0, at = 0
  for (let i = 0; i < clean.length; i++) {
    const value = LOOKUP[clean[i]!]
    if (value === undefined) throw new Error('Not base64url')
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) { bits -= 8; out[at++] = (buffer >> bits) & 255 }
  }
  return out
}

export function utf8Encode(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low < 0xe000) { code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00); i++ }
    }
    if (code >= 0xd800 && code < 0xe000) code = 0xfffd
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
  }
  return Uint8Array.from(out)
}

export function utf8Decode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]!
    const need = b < 0x80 ? 0 : b >= 0xf0 && b < 0xf8 ? 3 : b >= 0xe0 ? 2 : b >= 0xc0 ? 1 : -1
    let code = need === 0 ? b : need === 1 ? b & 31 : need === 2 ? b & 15 : b & 7
    let ok = need >= 0
    for (let k = 1; ok && k <= need; k++) {
      const next = bytes[i + k]
      if (next === undefined || (next & 0xc0) !== 0x80) ok = false
      else code = (code << 6) | (next & 63)
    }
    if (!ok) { out += '�'; i++; continue }
    i += need + 1
    if (code >= 0x10000) { code -= 0x10000; out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 1023)) }
    else out += String.fromCharCode(code)
  }
  return out
}
