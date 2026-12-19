import assert from 'node:assert/strict'
import test from 'node:test'
import { RemoteClient } from './remoteClient.ts'

const host = { key: 'desktop-key', id: 'pc' }
const stream = { kind: 'conversation', workspaceId: 'ws', conversationId: 'c' }
const snapshot = rev => ({ t: 'snapshot', stream, rev, state: { rev, summary: { id: 'c', workspaceId: 'ws' }, turns: [], attention: [] } })
const update = rev => ({ t: 'change', stream, rev, change: {
  rev, conversationId: 'c', at: rev, change: { kind: 'conversation.updated', patch: { title: String(rev) } },
} })

function fixture(options = {}) {
  const timers = new Map()
  let now = 0, id = 0
  const sockets = []
  class Socket {
    readyState = 1
    sent = []
    constructor(route) { this.route = route; sockets.push(this) }
    send(data) { this.sent.push(JSON.parse(data)) }
    close(code) { this.readyState = 3; this.onclose?.({ code }) }
    receive(frame) { this.onmessage?.({ data: JSON.stringify(frame) }) }
    welcome() { this.onopen(); this.receive({ t: 'welcome', host, grants: {}, capabilities: ['resume'] }) }
  }
  const client = new RemoteClient({
    WebSocket: Socket, now: () => now, newId: () => String(++id), random: () => 0,
    setTimeout(fn, delay) { const key = id++; timers.set(key, { at: now + delay, fn }); return key },
    clearTimeout(key) { timers.delete(key) },
    ...options,
  }, { host, routes: ['ws://host'], deviceId: 'phone' })
  const tick = ms => {
    const end = now + ms
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > end) break
      timers.delete(next[0])
      now = next[1].at
      next[1].fn()
    }
    now = end
  }
  client.connect()
  return { client, sockets, first: sockets[0], timers, tick }
}

test('quiet half-open connection recovers once, without retrying a pending send', async () => {
  const { client, sockets, first, tick, timers } = fixture()
  client.probe()
  assert.equal(sockets.length, 1, 'foreground does not restart a handshake')
  first.welcome()
  const views = []
  client.followConversation('ws', 'c', view => views.push(view))
  first.receive(snapshot(7))
  const send = client.request('send', {}, 'once')
  tick(14000)
  client.checkIdle()
  assert.equal(first.sent.at(-1).t, 'req')
  tick(1000)
  client.checkIdle()
  const ping = first.sent.at(-1)
  assert.equal(ping.t, 'ping')
  tick(2000)
  client.probe()
  first.receive({ t: 'pong', at: ping.at - 1 })
  tick(1000)
  assert.equal(sockets.length, 2)
  await assert.rejects(send, { code: 'unavailable', requestId: 'once' })
  assert.equal(views.at(-1).stale, true)
  const second = sockets[1]
  second.welcome()
  assert.deepEqual(second.sent, [{ t: 'hello', v: second.sent[0].v, app: 'ambio-mobile', capabilities: [] }, { t: 'sub', stream, afterRev: 7 }])
  second.receive({ t: 'current', stream, rev: 7 })
  assert.equal(views.at(-1).stale, false)
  client.probe()
  second.receive({ t: 'pong', at: second.sent.at(-1).at })
  tick(4000)
  assert.equal(sockets.length, 2)
  client.close()
  assert.equal(timers.size, 0)
})

test('a long replay publishes once, ignores repeated revisions and repairs a gap once', () => {
  const { client, first } = fixture()
  first.welcome()
  const views = []
  client.followConversation('ws', 'c', view => views.push(view), snapshot(2).state)
  for (let i = 3; i <= 502; i++) first.receive(update(i))
  assert.equal(views.length, 1)
  first.receive({ t: 'current', stream, rev: 502 })
  assert.equal(views.length, 2)
  assert.equal(views[1].state.summary.title, '502')
  assert.equal(views[1].stale, false)
  first.receive(update(502))
  assert.equal(views.length, 2)
  first.receive(update(504))
  first.receive(update(505))
  first.receive({ t: 'current', stream, rev: 505 })
  assert.equal(views.at(-1).stale, true)
  assert.deepEqual(first.sent.filter(frame => frame.t === 'sub'), [{ t: 'sub', stream, afterRev: 2 }, { t: 'sub', stream }])
  first.receive(snapshot(505))
  first.receive(update(506))
  assert.equal(views.at(-1).state.rev, 506)
  assert.equal(views.at(-1).stale, false)
})

test('interrupted replay continues from the last folded revision without briefly appearing current', () => {
  const { client, first, sockets, tick } = fixture()
  const fresh = []
  first.welcome()
  client.followConversation('ws', 'c', view => { if (!view.stale) fresh.push(view.state.rev) }, snapshot(2).state)
  for (let rev = 3; rev <= 252; rev++) first.receive(update(rev))
  first.close(1006)
  tick(250)
  sockets[1].welcome()
  assert.equal(sockets[1].sent.at(-1).afterRev, 252)
  for (let rev = 253; rev <= 502; rev++) sockets[1].receive(update(rev))
  sockets[1].receive({ t: 'current', stream, rev: 502 })
  assert.deepEqual(fresh, [502])
})

test('a send exception rejects immediately and late callbacks cannot disturb the replacement', async () => {
  const { client, first, sockets, tick } = fixture()
  first.welcome()
  first.send = () => { throw Error('connection closed') }
  await assert.rejects(client.request('send', {}, 'id'), { code: 'unavailable', requestId: 'id' })
  tick(250)
  sockets[1].welcome()
  first.onopen()
  first.receive({ t: 'error', error: { code: 'unauthenticated' } })
  assert.equal(client.connection.kind, 'online')
  assert.equal(sockets[1].sent.length, 1)
})

test('a pairing refusal cancels probes and pending commands even if the socket never closes itself', async () => {
  const { client, sockets, first, tick, timers } = fixture()
  first.welcome()
  const pending = client.request('send', {}, 'refused')
  client.probe()
  first.receive({ t: 'error', error: { code: 'unauthenticated', message: 'Device removed' } })
  await assert.rejects(pending, { requestId: 'refused' })
  tick(60000)
  assert.equal(client.connection.kind, 'unpaired')
  assert.equal(sockets.length, 1)
  assert.equal(timers.size, 0)
})

test('refreshing a silent feed recovers before the refresh timeout', async () => {
  const { client, first, sockets, tick } = fixture()
  client.followFeed(() => {})
  first.welcome()
  const refreshed = client.refreshFeed()
  tick(3000)
  sockets[1].welcome()
  sockets[1].receive({ t: 'snapshot', stream: { kind: 'feed' }, state: { conversations: [] } })
  await refreshed
  assert.equal(client.connection.kind, 'online')
})
