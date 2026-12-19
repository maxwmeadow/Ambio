import test from 'node:test'
import assert from 'node:assert/strict'
import { ReplyFiles } from './replyFiles.ts'

const advance = async (t, ms) => {
  t.mock.timers.tick(ms)
  await Promise.resolve()
  await Promise.resolve()
}

test('a 240-answer chat sends only five requests for its 120 possible file mentions, newest first', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const found = []
  const files = new ReplyFiles(async (text, more) => {
    calls.push([text, ...more])
    return { paths: [text], more: more.map(id => [id + '.ts']) }
  })
  files.setOnline(true)
  for (let i = 0; i < 240; i++) {
    files.watch(String(i), i % 2 ? i + '.ts' : 'All done.', paths => found.push(paths[0]))
  }
  for (let i = 0; i < 5; i++) await advance(t, 400)
  assert.equal(calls.length, 5)
  assert.equal(calls[0][0], '239.ts')
  assert.equal(found.length, 120)
  assert.equal(new Set(found).size, 120)
  files.setOnline(false)
  files.setOnline(true)
  await advance(t, 1000)
  assert.equal(calls.length, 5)
})

test('a previous desktop answers only the first text, then receives individual lookups', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const files = new ReplyFiles(async (text, more) => { calls.push([text, ...more]); return { paths: [] } })
  files.watch('a', '[Readme](README)', assert.fail)
  files.watch('b', 'b.ts', assert.fail)
  files.watch('c', 'c.ts', assert.fail)
  files.setOnline(true)
  await advance(t, 0)
  await advance(t, 400)
  await advance(t, 400)
  assert.deepEqual(calls, [['c.ts', 'b', 'a'], ['b.ts'], ['[Readme](README)']])
})

test('link work pauses offline, resumes after interruption and drops unmounted turns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const found = []
  const files = new ReplyFiles(async text => {
    calls.push(text)
    if (calls.length === 1) throw { code: 'unavailable' }
    return { paths: [text] }
  })
  const off = files.watch('a', 'a.ts', assert.fail)
  files.watch('b', 'b.ts', paths => found.push(paths))
  await advance(t, 1000)
  assert.deepEqual(calls, [])
  files.setOnline(true)
  await advance(t, 0)
  files.setOnline(false)
  off()
  await advance(t, 5000)
  assert.deepEqual(calls, ['b.ts'])
  files.setOnline(true)
  await advance(t, 0)
  assert.deepEqual(found, [['b.ts']])
})
