import assert from 'node:assert/strict'
import test from 'node:test'
import { RemoteClient, catchingUp } from './remoteClient.ts'

const host = { key: 'desktop-key', id: 'pc' }
const stream = { kind: 'conversation', workspaceId: 'ws', conversationId: 'c' }
const snapshot = rev => ({ t: 'snapshot', stream, rev, state: { rev, summary: { id: 'c', workspaceId: 'ws' }, turns: [], attention: [] } })
const update = rev => ({ t: 'change', stream, rev, change: {
  rev, conversationId: 'c', at: rev, change: { kind: 'conversation.updated', patch: { title: String(rev) } },
} })

function fixture({ routes = ['ws://host'], ...options } = {}) {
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
  }, { host, routes, deviceId: 'phone' })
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
  assert.deepEqual(second.sent, [{ t: 'hello', v: second.sent[0].v, app: 'ambio-mobile', capabilities: ['pages'] }, { t: 'sub', stream, afterRev: 7 }])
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

const subs = socket => socket.sent.filter(frame => frame.t === 'sub' && frame.stream.kind === 'conversation')
const feedOf = (rev, status) => ({ t: 'snapshot', stream: { kind: 'feed' }, rev: 0, state: { conversations: [{ id: 'c', workspaceId: 'ws', rev, status }] } })
/** Follows the conversation from what the phone kept; returns its views. */
const follow = (client, cached = 7) => {
  const views = []
  client.followConversation('ws', 'c', view => views.push(view), snapshot(cached).state)
  return views
}

test('a conversation nobody answers for is asked for again, less and less often, without dropping a working connection', () => {
  const { client, sockets, first, tick, timers } = fixture()
  first.send = data => { const frame = JSON.parse(data); first.sent.push(frame); if (frame.t === 'ping') first.receive({ t: 'pong', at: frame.at }) }
  first.welcome()
  const views = follow(client)
  tick(3000)
  assert.equal(subs(first).length, 2)
  assert.equal(subs(first)[1].afterRev, 7, 'from its cursor')
  tick(120_000)
  assert.ok(subs(first).length <= 7, 'it backs off')
  assert.equal(sockets.length, 1)
  first.receive({ t: 'current', stream, rev: 7 })
  assert.equal(views.at(-1).stale, false)
  const asked = subs(first).length
  tick(120_000)
  assert.equal(subs(first).length, asked, 'answered: not asked again')
  client.close()
  assert.equal(timers.size, 0)
})

test('a slow answer that keeps arriving is waited for', () => {
  const { client, first, tick } = fixture()
  first.welcome()
  const views = follow(client)
  for (let rev = 8; rev < 20; rev++) { tick(1000); first.receive(update(rev)) }
  assert.equal(subs(first).length, 1)
  first.receive({ t: 'current', stream, rev: 19 })
  assert.equal(views.at(-1).state.rev, 19)
})

test('opening a conversation on a quiet connection that died finds out in seconds', () => {
  const { client, sockets, first, tick } = fixture()
  first.welcome()
  tick(5000)
  const views = follow(client)
  tick(3000)
  assert.equal(sockets.length, 2)
  sockets[1].welcome()
  sockets[1].receive(snapshot(9))
  assert.equal(views.at(-1).stale, false)
})

test('a stream the computer dropped for falling behind is taken up again', () => {
  const { client, first, tick } = fixture()
  client.followFeed(() => {})
  first.welcome()
  first.receive(feedOf(7, 'running'))
  const views = follow(client)
  first.receive({ t: 'current', stream, rev: 7 })
  first.receive({ t: 'reset', stream, reason: 'budget' })
  first.receive({ t: 'reset', stream: { kind: 'feed' }, reason: 'budget' })
  assert.equal(views.at(-1).stale, true)
  const before = first.sent.length
  tick(1000)
  assert.deepEqual(first.sent.slice(before).filter(frame => frame.t === 'sub').map(frame => frame.stream.kind).sort(), ['conversation', 'feed'])
  first.receive(update(8))
  first.receive({ t: 'current', stream, rev: 8 })
  assert.equal(views.at(-1).state.rev, 8)
  assert.equal(views.at(-1).stale, false)
})

test('a refused conversation says so and is not asked for again until the next connection', () => {
  const { client, sockets, first, tick } = fixture()
  first.welcome()
  const views = follow(client)
  first.receive({ t: 'error', stream, error: { code: 'not-found', message: 'No such conversation' } })
  assert.equal(views.at(-1).refused.code, 'not-found')
  assert.equal(catchingUp(views.at(-1)), false)
  tick(10_000)
  assert.equal(subs(first).length, 1)
  first.close(1006)
  assert.equal(views.at(-1).refused, undefined)
  tick(250)
  sockets[1].welcome()
  assert.equal(subs(sockets[1]).length, 1)
})

test('the list shows that a conversation is behind, what it is doing now, and that it must catch up', () => {
  const { client, first, tick } = fixture()
  client.followFeed(() => {})
  first.welcome()
  const views = follow(client)
  first.receive(feedOf(9, 'idle'))
  assert.equal(views.at(-1).listed.status, 'idle', 'before its own answer')
  first.receive({ t: 'current', stream, rev: 7 })
  assert.equal(catchingUp(views.at(-1)), true, 'an answer older than the list is not all of it')
  tick(3000)
  assert.equal(subs(first).length, 2)
  first.receive(update(8)); first.receive(update(9))
  assert.equal(views.at(-1).listed, undefined)
  assert.equal(catchingUp(views.at(-1)), false)
  // While it follows normally, a list change that comes with its own asks for nothing.
  const asked = first.sent.length
  first.receive(update(10))
  first.receive({ t: 'change', stream: { kind: 'feed' }, rev: 1, change: { kind: 'conversation', summary: { id: 'c', workspaceId: 'ws', rev: 10, status: 'running' } } })
  assert.equal(catchingUp(views.at(-1)), false)
  tick(3000)
  assert.equal(first.sent.length, asked)
})

test('a pong queued behind other frames does not cost a working connection', () => {
  const { client, sockets, first, tick } = fixture()
  first.welcome()
  client.probe()
  const { at } = first.sent.at(-1)
  for (let i = 0; i < 6; i++) { tick(1000); first.receive(feedOf(i, 'idle')) }
  first.receive({ t: 'pong', at })
  tick(10_000)
  assert.equal(sockets.length, 1)
  assert.equal(client.connection.kind, 'online')
})

test('a route that hangs holds nothing up; the last that answered goes first', () => {
  const { client, sockets, tick, timers } = fixture({ routes: ['ws://a', 'ws://b', 'ws://c'] })
  tick(2000)
  assert.deepEqual(sockets.map(socket => socket.route), ['ws://a', 'ws://b', 'ws://c'])
  sockets[1].welcome()
  assert.equal(client.connection.route, 'ws://b')
  assert.deepEqual(sockets.map(socket => socket.readyState), [3, 1, 3], 'the others stop')
  tick(20_000)
  assert.equal(sockets[1].readyState, 1, 'its trial is over')
  sockets[1].close(1006)
  tick(50)
  assert.equal(sockets[3].route, 'ws://b')
  // A route that fails at once hands over at once.
  sockets[3].close(1006)
  assert.equal(sockets[4].route, 'ws://c')
  sockets[4].welcome()
  assert.equal(client.connection.route, 'ws://c')
  client.close()
  assert.equal(timers.size, 0)
})

test('another network is checked at once, starting from the first route', () => {
  const { client, sockets, tick } = fixture({ routes: ['ws://a', 'ws://b'] })
  sockets[0].close(1006)
  sockets[1].welcome()
  client.networkChanged()
  tick(3000)
  assert.equal(sockets[2].route, 'ws://a')
  client.networkChanged()
  assert.equal(sockets[2].readyState, 3, 'a try on the old network is given up')
  assert.equal(sockets[3].route, 'ws://a')
})

test('a slow catch-up is reported once, counted from when the person came back', () => {
  const { client, first, sockets, tick } = fixture()
  first.welcome()
  const views = follow(client)
  first.receive({ t: 'current', stream, rev: 7 })
  first.close(1006)
  tick(50)
  tick(3_600_000 - 50)
  client.resumed()
  sockets.at(-1).welcome()
  tick(2000)
  tick(2000)
  sockets.at(-1).receive(snapshot(9))
  assert.equal(views.at(-1).stale, false)
  const reports = sockets.at(-1).sent.filter(frame => frame.op === 'connection.report')
  assert.equal(reports.length, 1)
  assert.equal(reports[0].args.waitedMs, 4000)
  assert.deepEqual(reports[0].args.trail.at(-1), [4000, 'current'])
  assert.ok(!JSON.stringify(reports[0].args).includes('ws'))
  client.close()
})

const turn = (id, text = id) => ({ id, at: 1, items: [{ id: `i-${id}`, kind: 'text', text }] })
const paged = (rev, ids, earlier, extra) => ({ ...snapshot(rev), ...extra, state: { ...snapshot(rev).state, turns: ids.map(id => turn(id)), ...(earlier ? { earlier } : {}) } })
const idsOf = view => view.state.turns.map(item => item.id)

test('older turns are read a page at a time, once however often they are asked for, and changes go on meanwhile', async () => {
  const { client, first } = fixture()
  first.welcome()
  let view
  client.followConversation('ws', 'c', next => { view = next })
  first.receive(paged(5, ['t4', 't5'], 3))
  const both = [client.loadEarlier('c'), client.loadEarlier('c')]
  const asked = first.sent.filter(frame => frame.op === 'conversation.earlier')
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0].args, { conversationId: 'c', before: 't4' })
  first.receive({ t: 'res', id: asked[0].id, ok: true, result: { rev: 5, turns: [turn('t2'), turn('t3')], earlier: 1 } })
  await Promise.all(both)
  assert.deepEqual(idsOf(view), ['t2', 't3', 't4', 't5'])
  assert.equal(view.state.earlier, 1)
  first.receive(update(6))
  assert.equal(view.state.rev, 6)
  assert.equal(view.state.earlier, 1)

  // To the start: page after page, and then there is nothing to ask for.
  const all = client.loadEarlier('c', state => !state.earlier)
  const last = first.sent.at(-1)
  assert.equal(last.args.before, 't2')
  first.receive({ t: 'res', id: last.id, ok: true, result: { rev: 6, turns: [turn('t1')], earlier: 0 } })
  await all
  assert.deepEqual(idsOf(view), ['t1', 't2', 't3', 't4', 't5'])
  assert.equal('earlier' in view.state, false)
  const count = first.sent.length
  await client.loadEarlier('c')
  assert.equal(first.sent.length, count)
})

test('a page read before a change that already arrived is read again', async () => {
  const { client, first } = fixture()
  first.welcome()
  let view
  client.followConversation('ws', 'c', next => { view = next })
  first.receive(paged(5, ['t2'], 1))
  const loading = client.loadEarlier('c')
  const ask = first.sent.at(-1)
  first.receive(update(6))
  first.receive({ t: 'res', id: ask.id, ok: true, result: { rev: 5, turns: [turn('t1', 'old')], earlier: 0 } })
  await new Promise(resolve => setImmediate(resolve))
  const again = first.sent.at(-1)
  assert.notEqual(again.id, ask.id)
  first.receive({ t: 'res', id: again.id, ok: true, result: { rev: 6, turns: [turn('t1', 'new')], earlier: 0 } })
  await loading
  assert.equal(view.state.turns[0].items[0].text, 'new')
})

test('after a long absence the turns already here are kept, except those that changed', () => {
  for (const [changed, ids, earlier] of [[['t4', 't5'], ['t1', 't2', 't3', 't4', 't5'], undefined], [['t2'], ['t3', 't4', 't5'], 2], [undefined, ['t4', 't5'], 3]]) {
    const { client, first } = fixture()
    first.welcome()
    let view
    client.followConversation('ws', 'c', next => { view = next }, paged(5, ['t1', 't2', 't3', 't4']).state)
    first.receive({ t: 'reset', stream, reason: 'cursor-expired' })
    first.receive(paged(9000, ['t4', 't5'], 3, changed && { changed }))
    assert.deepEqual(idsOf(view), ids)
    assert.equal(view.state.earlier, earlier)
    assert.equal(view.state.rev, 9000)
    assert.equal(view.stale, false)
  }
})

test('a step whose output was left out is filled in when it is opened', async () => {
  const { client, first } = fixture()
  first.welcome()
  let view
  client.followConversation('ws', 'c', next => { view = next })
  const cut = { id: 's1', kind: 'tool', text: 'Bash', tool: { name: 'Bash' }, cut: true }
  first.receive({ ...snapshot(3), state: { ...snapshot(3).state, turns: [{ id: 't1', at: 1, items: [cut] }] } })
  const loading = client.loadItem('c', 't1', 's1')
  first.receive({ t: 'res', id: first.sent.at(-1).id, ok: true, result: { id: 's1', kind: 'tool', text: 'Bash', tool: { name: 'Bash', output: 'done' } } })
  await loading
  assert.equal(view.state.turns[0].items[0].tool.output, 'done')
  assert.equal(view.state.turns[0].items[0].cut, undefined)
})

test('a frame too large for the phone refuses that conversation and keeps the connection', () => {
  const { client, first } = fixture()
  first.welcome()
  let feed, view
  client.followFeed(next => { feed = next })
  first.receive({ t: 'snapshot', stream: { kind: 'feed' }, rev: 0, state: { conversations: [{ id: 'c', workspaceId: 'ws' }] } })
  client.followConversation('ws', 'c', next => { view = next })
  first.ontoolarge()
  assert.equal(view.refused.code, 'unavailable')
  assert.equal(client.connection.kind, 'online')
  assert.equal(feed.stale, false)
})
