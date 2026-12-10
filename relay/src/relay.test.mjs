// The relay end to end: a computer linked out to it, a phone that reaches the
// computer only through it, and what the relay can see.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { WebSocket } from 'ws'
import { startNodeRelay } from './node.ts'
import { CLOSE, hostAuthTranscript } from './relay.ts'

const open = url => new Promise((resolve, reject) => {
  const socket = new WebSocket(url)
  const frames = []
  socket.frames = frames
  socket.on('message', data => frames.push(String(data)))
  socket.once('open', () => resolve(socket))
  socket.once('error', reject)
})
const closed = socket => new Promise(resolve => socket.once('close', (code, reason) => resolve({ code, reason: String(reason) })))
async function next(socket, ms = 2000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (socket.frames.length) return JSON.parse(socket.frames.shift())
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('No frame')
}

function hostKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'jwk' }).x
  return { key, sign: message => sign(null, Buffer.from(message), privateKey).toString('base64url') }
}

async function signedInHost(relay, identity, id) {
  const socket = await open(`${relay.url}/v1/host/${id}`)
  const challenge = await next(socket)
  assert.equal(challenge.t, 'challenge')
  socket.send(JSON.stringify({ t: 'auth', key: identity.key, signature: identity.sign(hostAuthTranscript(id, challenge.nonce)) }))
  assert.deepEqual(await next(socket), { t: 'ready' })
  return socket
}

const hostIdOf = async key => (await import('./webcrypto.ts')).webRelayCrypto.hostId(key)

test('a computer signs in with its key; another key cannot take its id', async t => {
  const relay = await startNodeRelay({ port: 0, host: '127.0.0.1' })
  t.after(() => relay.close())
  const identity = hostKey()
  const id = await hostIdOf(identity.key)
  const impostor = await open(`${relay.url}/v1/host/${id}`)
  const challenge = await next(impostor)
  const other = hostKey()
  const gone = closed(impostor)
  impostor.send(JSON.stringify({ t: 'auth', key: other.key, signature: other.sign(hostAuthTranscript(id, challenge.nonce)) }))
  assert.equal((await gone).code, CLOSE.unauthenticated)
  await signedInHost(relay, identity, id)
  assert.deepEqual(relay.relay.online, [id])
})

test('the relay forwards only sealed frames, counts them, and tells a phone when the computer is away', async t => {
  const relay = await startNodeRelay({ port: 0, host: '127.0.0.1' })
  t.after(() => relay.close())
  const identity = hostKey()
  const id = await hostIdOf(identity.key)

  const early = await open(`${relay.url}/v1/connect/${id}`)
  assert.equal((await closed(early)).code, CLOSE.hostOffline)

  const host = await signedInHost(relay, identity, id)
  const phone = await open(`${relay.url}/v1/connect/${id}`)
  const opened = await next(host)
  assert.equal(opened.t, 'open')
  assert.match(opened.a, /^[\w-]{16}$/)
  phone.send('{"t":"noise","p":"IK","m":"abc"}')
  assert.deepEqual(await next(host), { t: 'data', c: opened.c, d: '{"t":"noise","p":"IK","m":"abc"}' })
  host.send(JSON.stringify({ t: 'data', c: opened.c, d: '{"t":"noise","m":"xyz"}' }))
  assert.deepEqual(await next(phone), { t: 'noise', m: 'xyz' })
  assert.deepEqual(relay.relay.usage()[id], { sessions: 1, framesIn: 1, framesOut: 1, bytesIn: 32, bytesOut: 23 })

  // Anything readable from a phone ends its session.
  const refused = closed(phone)
  phone.send('{"t":"hello","v":1}')
  assert.equal((await refused).code, CLOSE.notSealed)
  assert.deepEqual(await next(host), { t: 'close', c: opened.c })

  // The computer leaving ends its phones' sessions.
  const phone2 = await open(`${relay.url}/v1/connect/${id}`)
  await next(host)
  const ended = closed(phone2)
  host.close()
  assert.equal((await ended).code, CLOSE.hostOffline)
})
