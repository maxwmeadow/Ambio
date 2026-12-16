import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { byteRange, mediaResponse } from './mediaProtocol.ts'
import { localMediaUrl } from '../src/shared/agentMessageFormat.ts'

test('a Range header names the bytes a player is seeking to', () => {
  assert.equal(byteRange(null, 100), undefined)
  assert.deepEqual(byteRange('bytes=0-', 100), { start: 0, end: 99 })
  assert.deepEqual(byteRange('bytes=10-19', 100), { start: 10, end: 19 })
  assert.deepEqual(byteRange('bytes=90-500', 100), { start: 90, end: 99 })
  assert.deepEqual(byteRange('bytes=-10', 100), { start: 90, end: 99 })
  for (const header of ['bytes=100-', 'bytes=20-10', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6']) assert.equal(byteRange(header, 100), null, header)
})

test('a local video is served whole or in the part asked for; nothing else is served', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-media-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const video = path.join(dir, 'repro run.mp4')
  fs.writeFileSync(video, Buffer.from('0123456789'))
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret')

  const whole = mediaResponse(localMediaUrl(video), null)
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'video/mp4')
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal(await whole.text(), '0123456789')

  const part = mediaResponse(localMediaUrl(video), 'bytes=2-5')
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 2-5/10')
  assert.equal(await part.text(), '2345')

  assert.equal(mediaResponse(localMediaUrl(video), 'bytes=50-').status, 416)
  assert.equal(mediaResponse(localMediaUrl(path.join(dir, 'gone.mp4')), null).status, 404)
  assert.equal(mediaResponse(localMediaUrl(path.join(dir, 'secret.txt')), null).status, 403)
  assert.equal(mediaResponse('ambio-media://file/', null).status, 403)
})
