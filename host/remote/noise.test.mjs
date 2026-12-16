import assert from 'node:assert/strict'
import test from 'node:test'
import { Handshake, NoiseError, openMessage, sealMessage } from '../../src/shared/remote/noise.ts'
import { nodeNoiseCrypto as crypto, x25519PublicKey } from './noiseCrypto.ts'

const text = value => new TextEncoder().encode(value)
const read = value => new TextDecoder().decode(value)

function run(initiator, responder, payloads = []) {
  let from = initiator
  let to = responder
  let i = 0
  while (!initiator.done || !responder.done) {
    const sent = payloads[i] ?? new Uint8Array(0)
    assert.deepEqual(to.readMessage(from.writeMessage(sent)), sent)
    ;[from, to] = [to, from]
    i++
  }
  return [initiator.transport(), responder.transport()]
}

test('XXpsk3 pairs: each side learns the other’s key, and they talk both ways', () => {
  const device = crypto.generateKeyPair()
  const host = crypto.generateKeyPair()
  const psk = crypto.sha256(text('one-time secret'))
  const prologue = text('ambio-remote/1')
  const [phone, computer] = run(
    new Handshake(crypto, { pattern: 'XXpsk3', initiator: true, s: device, psk, prologue }),
    new Handshake(crypto, { pattern: 'XXpsk3', initiator: false, s: host, psk, prologue }),
    [text(''), text('host hello'), text('device hello')],
  )
  assert.deepEqual(phone.remoteStatic, host.publicKey)
  assert.deepEqual(computer.remoteStatic, device.publicKey)
  assert.deepEqual(phone.handshakeHash, computer.handshakeHash)
  for (let i = 0; i < 3; i++) assert.equal(read(openMessage(computer, sealMessage(phone, text(`frame ${i}`)))), `frame ${i}`)
  assert.equal(read(openMessage(phone, sealMessage(computer, text('back')))), 'back')
})

test('XXpsk3 refuses a device that did not scan the code', () => {
  const initiator = new Handshake(crypto, { pattern: 'XXpsk3', initiator: true, s: crypto.generateKeyPair(), psk: crypto.sha256(text('wrong')) })
  const responder = new Handshake(crypto, { pattern: 'XXpsk3', initiator: false, s: crypto.generateKeyPair(), psk: crypto.sha256(text('right')) })
  // The PSK is mixed in after the first message: the first two messages pass, the last fails.
  responder.readMessage(initiator.writeMessage())
  initiator.readMessage(responder.writeMessage())
  assert.throws(() => responder.readMessage(initiator.writeMessage()), NoiseError)
})

test('IK reconnects to a known computer and refuses an impostor', () => {
  const device = crypto.generateKeyPair()
  const host = crypto.generateKeyPair()
  const [phone, computer] = run(
    new Handshake(crypto, { pattern: 'IK', initiator: true, s: device, rs: host.publicKey }),
    new Handshake(crypto, { pattern: 'IK', initiator: false, s: host }),
  )
  assert.deepEqual(computer.remoteStatic, device.publicKey)
  assert.equal(read(openMessage(computer, sealMessage(phone, text('hi')))), 'hi')

  const impostor = new Handshake(crypto, { pattern: 'IK', initiator: false, s: crypto.generateKeyPair() })
  assert.throws(() => impostor.readMessage(new Handshake(crypto, { pattern: 'IK', initiator: true, s: device, rs: host.publicKey }).writeMessage()), NoiseError)
})

test('a tampered, replayed or reordered transport message is refused', () => {
  const host = crypto.generateKeyPair()
  const [phone, computer] = run(
    new Handshake(crypto, { pattern: 'IK', initiator: true, s: crypto.generateKeyPair(), rs: host.publicKey }),
    new Handshake(crypto, { pattern: 'IK', initiator: false, s: host }),
  )
  const first = sealMessage(phone, text('one'))
  const second = sealMessage(phone, text('two'))
  const tampered = Uint8Array.from(first)
  tampered[0] ^= 1
  assert.throws(() => openMessage(computer, tampered), NoiseError)
  assert.throws(() => openMessage(computer, second), NoiseError)
  assert.equal(read(openMessage(computer, first)), 'one')
  assert.throws(() => openMessage(computer, first), NoiseError)
  assert.equal(read(openMessage(computer, second)), 'two')
})

test('the X25519 public key comes from its secret', () => {
  const pair = crypto.generateKeyPair()
  assert.deepEqual(x25519PublicKey(pair.secretKey), pair.publicKey)
  assert.throws(() => crypto.dh(pair.secretKey, new Uint8Array(32)))
})

test('the handshakes and transport match the published cacophony vectors', async () => {
  const { readFile } = await import('node:fs/promises')
  const { vectors } = JSON.parse(await readFile(new URL('./testdata/noise-vectors.json', import.meta.url), 'utf8'))
  const hex = value => Uint8Array.from(Buffer.from(value, 'hex'))
  const pair = secret => ({ secretKey: hex(secret), publicKey: x25519PublicKey(hex(secret)) })
  assert.deepEqual(vectors.map(vector => vector.protocol_name).sort(), ['Noise_IK_25519_ChaChaPoly_SHA256', 'Noise_XXpsk3_25519_ChaChaPoly_SHA256'])
  for (const vector of vectors) {
    const pattern = vector.protocol_name.split('_')[1]
    const initiator = new Handshake(crypto, {
      pattern, initiator: true, prologue: hex(vector.init_prologue), s: pair(vector.init_static), e: pair(vector.init_ephemeral),
      ...(vector.init_remote_static ? { rs: hex(vector.init_remote_static) } : {}), ...(vector.init_psks ? { psk: hex(vector.init_psks[0]) } : {}),
    })
    const responder = new Handshake(crypto, {
      pattern, initiator: false, prologue: hex(vector.resp_prologue), s: pair(vector.resp_static), e: pair(vector.resp_ephemeral),
      ...(vector.resp_psks ? { psk: hex(vector.resp_psks[0]) } : {}),
    })
    vector.messages.forEach((message, index) => {
      const fromInitiator = index % 2 === 0
      const [sender, receiver] = fromInitiator ? [initiator, responder] : [responder, initiator]
      const payload = hex(message.payload)
      const sent = sender.done ? sealMessage(sender.transport(), payload) : sender.writeMessage(payload)
      assert.equal(Buffer.from(sent).toString('hex'), message.ciphertext, `${vector.protocol_name} message ${index}`)
      const got = receiver.done ? openMessage(receiver.transport(), sent) : receiver.readMessage(sent)
      assert.deepEqual(got, payload)
    })
    assert.equal(Buffer.from(initiator.transport().handshakeHash).toString('hex'), vector.handshake_hash)
  }
})
