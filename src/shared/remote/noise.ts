/**
 * The Noise Protocol Framework (revision 34), for end-to-end sessions between
 * a device and its computer over the relay (docs/REMOTE_AND_MOBILE_PLAN.md
 * §8.2, WORK.md `remote-noise`). Two patterns, both with Curve25519,
 * ChaCha20-Poly1305 and SHA-256:
 *
 * - `XXpsk3` pairs: each side learns the other's static key, and the one-time
 *   secret from the QR code (the PSK) proves the device scanned it.
 * - `IK` reconnects: the device already knows the computer's static key.
 *
 * Portable (no Node or browser globals): the primitives come in through
 * `NoiseCrypto`, from node:crypto on the computer and @noble on the phone.
 * Plaintext stays below the 65,535-byte Noise message limit; nothing is
 * compressed.
 */

export interface KeyPair { publicKey: Uint8Array; secretKey: Uint8Array }

export interface NoiseCrypto {
  generateKeyPair(): KeyPair
  /** X25519: 32 bytes. Throws on a low-order public key. */
  dh(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array
  /** ChaCha20-Poly1305 with a 12-byte nonce: the ciphertext with its 16-byte tag. */
  encrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, plaintext: Uint8Array): Uint8Array
  /** Throws when the tag does not verify. */
  decrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, ciphertext: Uint8Array): Uint8Array
  sha256(data: Uint8Array): Uint8Array
  hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array
}

export const NOISE_MAX_MESSAGE = 65535
const DHLEN = 32
const HASHLEN = 32
const TAGLEN = 16
const EMPTY = new Uint8Array(0)

export type NoisePattern = 'XXpsk3' | 'IK'
type Token = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk'

const PATTERNS: Record<NoisePattern, { initiatorKnowsResponder: boolean; messages: Token[][] }> = {
  XXpsk3: { initiatorKnowsResponder: false, messages: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se', 'psk']] },
  IK: { initiatorKnowsResponder: true, messages: [['e', 'es', 's', 'ss'], ['e', 'ee', 'se']] },
}

export class NoiseError extends Error {}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}
const ascii = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0))

/** One direction's key and counter (Noise §5.1). */
export class CipherState {
  private key: Uint8Array | undefined
  private n = 0
  private readonly crypto: NoiseCrypto
  constructor(crypto: NoiseCrypto, key?: Uint8Array) { this.crypto = crypto; this.key = key }
  hasKey() { return !!this.key }
  initializeKey(key: Uint8Array) { this.key = key; this.n = 0 }
  private nonce(): Uint8Array {
    // 32 bits of zeros, then the counter as a 64-bit little-endian number.
    if (this.n >= Number.MAX_SAFE_INTEGER) throw new NoiseError('This session has sent all it may; reconnect')
    const nonce = new Uint8Array(12)
    let n = this.n
    for (let i = 4; i < 12; i++) { nonce[i] = n % 256; n = Math.floor(n / 256) }
    return nonce
  }
  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (!this.key) return plaintext
    const out = this.crypto.encrypt(this.key, this.nonce(), ad, plaintext)
    this.n++
    return out
  }
  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (!this.key) return ciphertext
    let out: Uint8Array
    try { out = this.crypto.decrypt(this.key, this.nonce(), ad, ciphertext) } catch { throw new NoiseError('A message failed to decrypt') }
    // The counter moves only on success, as the spec requires.
    this.n++
    return out
  }
}

/** The running hash and chaining key (Noise §5.2). */
class SymmetricState {
  readonly cipher: CipherState
  private ck: Uint8Array
  h: Uint8Array
  private readonly crypto: NoiseCrypto
  constructor(crypto: NoiseCrypto, protocolName: string) {
    this.crypto = crypto
    const name = ascii(protocolName)
    this.h = name.length <= HASHLEN ? concat(name, new Uint8Array(HASHLEN - name.length)) : crypto.sha256(name)
    this.ck = this.h
    this.cipher = new CipherState(crypto)
  }
  private hkdf(ikm: Uint8Array, outputs: 2 | 3): Uint8Array[] {
    const temp = this.crypto.hmacSha256(this.ck, ikm)
    const o1 = this.crypto.hmacSha256(temp, Uint8Array.of(1))
    const o2 = this.crypto.hmacSha256(temp, concat(o1, Uint8Array.of(2)))
    if (outputs === 2) return [o1, o2]
    return [o1, o2, this.crypto.hmacSha256(temp, concat(o2, Uint8Array.of(3)))]
  }
  mixKey(ikm: Uint8Array) {
    const [ck, key] = this.hkdf(ikm, 2) as [Uint8Array, Uint8Array]
    this.ck = ck
    this.cipher.initializeKey(key)
  }
  mixHash(data: Uint8Array) { this.h = this.crypto.sha256(concat(this.h, data)) }
  mixKeyAndHash(ikm: Uint8Array) {
    const [ck, hash, key] = this.hkdf(ikm, 3) as [Uint8Array, Uint8Array, Uint8Array]
    this.ck = ck
    this.mixHash(hash)
    this.cipher.initializeKey(key)
  }
  encryptAndHash(plaintext: Uint8Array) {
    const out = this.cipher.encryptWithAd(this.h, plaintext)
    this.mixHash(out)
    return out
  }
  decryptAndHash(ciphertext: Uint8Array) {
    const out = this.cipher.decryptWithAd(this.h, ciphertext)
    this.mixHash(ciphertext)
    return out
  }
  split(): [CipherState, CipherState] {
    const [k1, k2] = this.hkdf(EMPTY, 2) as [Uint8Array, Uint8Array]
    return [new CipherState(this.crypto, k1), new CipherState(this.crypto, k2)]
  }
}

export interface HandshakeOptions {
  pattern: NoisePattern
  initiator: boolean
  /** Bound into the handshake: both sides must give the same bytes. */
  prologue?: Uint8Array
  /** This side's static key pair. */
  s: KeyPair
  /** The other side's static key, known before the handshake (IK's initiator). */
  rs?: Uint8Array
  /** XXpsk3's pre-shared key: 32 bytes. */
  psk?: Uint8Array
  /** Tests only: the ephemeral key to use, for the published vectors. */
  e?: KeyPair
}

/** The transport once the handshake is done: one cipher each way, and the handshake hash for channel binding. */
export interface NoiseTransport {
  send: CipherState
  receive: CipherState
  handshakeHash: Uint8Array
  /** The other side's static key, as the handshake proved it. */
  remoteStatic: Uint8Array
}

/** A handshake in progress (Noise §5.3). Write and read messages in turn until `done`. */
export class Handshake {
  private readonly symmetric: SymmetricState
  private readonly crypto: NoiseCrypto
  private readonly options: HandshakeOptions
  private readonly messages: Token[][]
  private readonly usesPsk: boolean
  private e: KeyPair | undefined
  private re: Uint8Array | undefined
  private rs: Uint8Array | undefined
  private index = 0
  private result: NoiseTransport | undefined

  constructor(crypto: NoiseCrypto, options: HandshakeOptions) {
    this.crypto = crypto
    this.options = options
    const pattern = PATTERNS[options.pattern]
    this.messages = pattern.messages
    this.usesPsk = options.pattern.includes('psk')
    if (this.usesPsk && options.psk?.length !== 32) throw new NoiseError('The pairing secret must be 32 bytes')
    if (options.initiator && pattern.initiatorKnowsResponder && options.rs?.length !== DHLEN) throw new NoiseError("The computer's key is needed to reconnect")
    this.symmetric = new SymmetricState(crypto, `Noise_${options.pattern}_25519_ChaChaPoly_SHA256`)
    this.symmetric.mixHash(options.prologue ?? EMPTY)
    this.rs = options.rs
    this.e = options.e
    // IK's pre-message: the responder's static key, known to both.
    if (pattern.initiatorKnowsResponder) this.symmetric.mixHash(options.initiator ? options.rs! : options.s.publicKey)
  }

  get done() { return !!this.result }
  /** Whose turn: true when this side writes the next message. */
  get writing() { return (this.index % 2 === 0) === this.options.initiator }

  writeMessage(payload: Uint8Array = EMPTY): Uint8Array {
    if (this.done || !this.writing) throw new NoiseError('Not this side’s turn in the handshake')
    const parts: Uint8Array[] = []
    for (const token of this.messages[this.index]!) {
      switch (token) {
        case 'e':
          this.e ??= this.crypto.generateKeyPair()
          parts.push(this.e.publicKey)
          this.symmetric.mixHash(this.e.publicKey)
          if (this.usesPsk) this.symmetric.mixKey(this.e.publicKey)
          break
        case 's': parts.push(this.symmetric.encryptAndHash(this.options.s.publicKey)); break
        case 'psk': this.symmetric.mixKeyAndHash(this.options.psk!); break
        default: this.symmetric.mixKey(this.dh(token))
      }
    }
    parts.push(this.symmetric.encryptAndHash(payload))
    const message = concat(...parts)
    if (message.length > NOISE_MAX_MESSAGE) throw new NoiseError('A handshake message is too large')
    this.advance()
    return message
  }

  readMessage(message: Uint8Array): Uint8Array {
    if (this.done || this.writing) throw new NoiseError('Not the other side’s turn in the handshake')
    if (message.length > NOISE_MAX_MESSAGE) throw new NoiseError('A handshake message is too large')
    let at = 0
    const take = (length: number) => {
      if (at + length > message.length) throw new NoiseError('A handshake message is too short')
      const part = message.subarray(at, at + length)
      at += length
      return part
    }
    for (const token of this.messages[this.index]!) {
      switch (token) {
        case 'e':
          this.re = Uint8Array.from(take(DHLEN))
          this.symmetric.mixHash(this.re)
          if (this.usesPsk) this.symmetric.mixKey(this.re)
          break
        case 's': this.rs = this.symmetric.decryptAndHash(take(this.symmetric.cipher.hasKey() ? DHLEN + TAGLEN : DHLEN)); break
        case 'psk': this.symmetric.mixKeyAndHash(this.options.psk!); break
        default: this.symmetric.mixKey(this.dh(token))
      }
    }
    const payload = this.symmetric.decryptAndHash(message.subarray(at))
    this.advance()
    return payload
  }

  /** The transport, once the handshake is done. */
  transport(): NoiseTransport {
    if (!this.result) throw new NoiseError('The handshake is not done')
    return this.result
  }

  private dh(token: Exclude<Token, 'e' | 's' | 'psk'>): Uint8Array {
    const initiator = this.options.initiator
    // The first letter is the initiator's key, the second the responder's.
    const [mine, theirs] = token === 'ee' ? ['e', 'e']
      : token === 'ss' ? ['s', 's']
      : token === 'es' ? (initiator ? ['e', 's'] : ['s', 'e'])
      : (initiator ? ['s', 'e'] : ['e', 's'])
    const secret = mine === 'e' ? this.e?.secretKey : this.options.s.secretKey
    const remote = theirs === 'e' ? this.re : this.rs
    if (!secret || !remote) throw new NoiseError('A key the handshake needs is missing')
    try { return this.crypto.dh(secret, remote) } catch { throw new NoiseError('The other side sent an invalid key') }
  }

  private advance() {
    this.index++
    if (this.index < this.messages.length) return
    const [first, second] = this.symmetric.split()
    this.result = {
      send: this.options.initiator ? first : second,
      receive: this.options.initiator ? second : first,
      handshakeHash: this.symmetric.h,
      remoteStatic: this.rs!,
    }
  }
}

/** A transport message: encrypted with no associated data, below the Noise limit. */
export function sealMessage(transport: NoiseTransport, plaintext: Uint8Array): Uint8Array {
  if (plaintext.length + TAGLEN > NOISE_MAX_MESSAGE) throw new NoiseError('A message is too large; send it in parts')
  return transport.send.encryptWithAd(EMPTY, plaintext)
}

export function openMessage(transport: NoiseTransport, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.length > NOISE_MAX_MESSAGE || ciphertext.length < TAGLEN) throw new NoiseError('A message has an invalid size')
  return transport.receive.decryptWithAd(EMPTY, ciphertext)
}
