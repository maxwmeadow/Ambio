import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { browserCall, browserCaller } from './browserTool.ts'

test('each agent is told apart by its Ambio thread, else its server process', () => {
  assert.equal(browserCaller({ AMBIO_THREAD_ID: 't1' }, 5, 'claude'), 'thread:t1')
  assert.equal(browserCaller({}, 5, 'cursor'), 'cursor:5')
})

test('browser calls reach the app with its token and come back as text and a picture', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ambio-browser-tool-'))
  const seen = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    seen.push({ auth: request.headers.authorization, path: request.url, body: JSON.parse(raw) })
    const body = JSON.parse(raw)
    response.writeHead(body.op === 'click' ? 400 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body.op === 'screenshot' ? { text: 'Saved shot.png', image: 'iVBOR' } : body.op === 'click' ? { error: 'Nothing has ref 9 now.' } : { text: 'Page: Home' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const file = join(folder, 'browser-endpoint.json')
  try {
    assert.deepEqual(await browserCall({ op: 'read' }, 'me', file), { content: [{ type: 'text', text: 'Ambio is not open. The browser tool needs the Ambio app running.' }], isError: true })
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token: 'secret' }))
    assert.deepEqual(await browserCall({ op: 'read', from: 6000 }, 'me', file), { content: [{ type: 'text', text: 'Page: Home' }] })
    assert.deepEqual(seen[0], { auth: 'Bearer secret', path: '/browser', body: { op: 'read', args: { from: 6000 }, caller: 'me' } })
    assert.deepEqual(await browserCall({ op: 'screenshot' }, 'me', file), { content: [{ type: 'text', text: 'Saved shot.png' }, { type: 'image', data: 'iVBOR', mimeType: 'image/png' }] })
    assert.deepEqual(await browserCall({ op: 'click', ref: 9 }, 'me', file), { content: [{ type: 'text', text: 'Nothing has ref 9 now.' }], isError: true })
  } finally {
    server.close(); rmSync(folder, { recursive: true, force: true })
  }
})
