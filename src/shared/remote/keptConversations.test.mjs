import assert from 'node:assert/strict'
import test from 'node:test'
import { KeptConversations, beyondLimits } from './keptConversations.ts'
import { applyChange } from './projection.ts'

function memoryDisk() {
  const files = new Map(), writes = []
  return {
    files, writes,
    read: async path => files.get(path),
    write: async (path, text) => { writes.push(path); files.set(path, text); return true },
    remove: path => { for (const key of [...files.keys()]) if (key === path || key.startsWith(path + '/')) files.delete(key) },
  }
}
const turn = (id, text = id) => ({ id, at: 1, items: [{ id: `i-${id}`, kind: 'text', text }] })
const state = (id, ids, extra) => ({ summary: { id, workspaceId: 'ws' }, rev: 7, turns: ids.map(item => turn(item)), attention: [], ...extra })

test('a kept conversation comes back as it was, and only a turn that changed is written again', async () => {
  const disk = memoryDisk()
  const first = state('chat:a/1', ['t1', 't2', 't3'], { earlier: 4 })
  await new KeptConversations(disk).write('chat:a/1', first)
  // The next start of the app.
  const kept = new KeptConversations(disk)
  const back = await kept.read('ws', 'chat:a/1')
  assert.deepEqual(back, first)
  assert.equal(await kept.read('other', 'chat:a/1'), undefined)
  const next = applyChange(back, { rev: 8, conversationId: 'chat:a/1', at: 2, change: { kind: 'item.settled', turnId: 't3', item: { id: 'new', kind: 'text', text: 'more' } } })
  disk.writes.length = 0
  await kept.write('chat:a/1', next)
  assert.deepEqual(disk.writes.filter(path => path.includes('/t-')).length, 1)
  assert.deepEqual(await new KeptConversations(disk).read('ws', 'chat:a/1'), next)
})

test('turns no longer held are removed; a damaged one costs only what is before it, and the newest is never missing', async () => {
  const disk = memoryDisk()
  const kept = new KeptConversations(disk)
  await kept.write('c', state('c', ['t1', 't2', 't3', 't4']))
  await kept.write('c', state('c', ['t2', 't3', 't4'], { earlier: 1 }))
  assert.equal(disk.files.has('c-c/t-t1.json'), false)
  disk.files.set('c-c/t-t2.json', '{"id":"t2","it')
  const back = await new KeptConversations(disk).read('ws', 'c')
  assert.deepEqual(back.turns.map(item => item.id), ['t3', 't4'])
  assert.equal(back.earlier, 2)
  disk.files.delete('c-c/t-t4.json')
  assert.equal(await new KeptConversations(disk).read('ws', 'c'), undefined)
})

test('a failed write leaves the last good copy', async () => {
  const disk = memoryDisk()
  const kept = new KeptConversations(disk)
  const good = state('c', ['t1'])
  await kept.write('c', good)
  const write = disk.write
  disk.write = async path => path.includes('t-t2') ? false : write(path)
  await kept.write('c', { ...good, rev: 9, turns: [...good.turns, turn('t2')] })
  assert.deepEqual(await new KeptConversations(disk).read('ws', 'c'), good)
})

test('conversations kept by an older app still open, and move to the new form', async () => {
  const disk = memoryDisk()
  const old = state('c', ['t1'])
  disk.files.set('kept.json', '["c"]')
  disk.files.set('c-c.json', JSON.stringify(old))
  const kept = new KeptConversations(disk)
  assert.deepEqual(await kept.read('ws', 'c'), old)
  await kept.write('c', old)
  assert.equal(disk.files.has('c-c.json'), false)
  assert.deepEqual(await new KeptConversations(disk).read('ws', 'c'), old)
})

test('room is bounded: by age, by number and by size, with images, never the one just opened', async () => {
  const limits = { conversations: 3, bytes: 100, ageMs: 1000 }
  const entry = (id, at, bytes, media = 0) => ({ id, at, bytes, media })
  const gone = entries => beyondLimits(entries, 5000, limits).map(item => item.id)
  assert.deepEqual(gone([entry('a', 5000, 500)]), [])
  assert.deepEqual(gone([entry('a', 5000, 40), entry('b', 4900, 10, 60), entry('c', 4800, 40), entry('d', 3000, 1)]), ['b', 'd'])
  assert.deepEqual(gone(['a', 'b', 'c', 'd'].map(id => entry(id, 5000, 1))), ['d'])

  const disk = memoryDisk()
  let now = 0
  const kept = new KeptConversations(disk, () => now, { conversations: 2, bytes: 1e6, ageMs: 1000 })
  const a = state('a', ['t1'])
  await kept.write('a', a)
  disk.files.set(kept.mediaPath('a', 'photo.png'), 'x')
  await kept.addMedia('a', 1)
  for (const id of ['b', 'c']) { now++; await kept.write(id, state(id, ['t1'])) }
  assert.equal([...disk.files.keys()].some(path => path.startsWith('c-a')), false)
  // Opened again, it is written whole although its turns are the same objects.
  await kept.write('a', a)
  assert.deepEqual(await new KeptConversations(disk).read('ws', 'a'), a)
  now += 2000
  await kept.sweep()
  assert.deepEqual(JSON.parse(disk.files.get('kept.json')).map(item => item.id), ['a'])
})
