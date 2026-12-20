import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const script = fileURLToPath(new URL('./portable-map.mjs', import.meta.url))

test('portable map command keeps the checkout and credential outside the file and applies only on request', async t => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'ambio-map-')))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const active = join(folder, 'active_project.json')
  await writeFile(active, JSON.stringify({ workspaceId: 'local-project' }))
  const token = 'local-daemon-test-token'.repeat(2)
  const doc = { version: 1, systems: [{ id: 'shop', name: 'Shop', files: ['api.go'] }] }
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push({ url: req.url, auth: req.headers.authorization, body })
    const blocked = body.map?.systems[0].name === 'Conflict'
    res.writeHead(blocked && body.op === 'import' ? 409 : 200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body.op === 'export' ? doc : {
      create: ['Shop'], assign: 1, conflicts: blocked ? ['Local changes'] : [], missing: [],
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const run = (...args) => promisify(execFile)(process.execPath, [script, ...args], {
    cwd: folder,
    env: {
      ...process.env, AMBIO_ACTIVE_PROJECT: active, AMBIO_API_TOKEN: token, AMBIO_MAPPING_ATTEMPT: '',
      AMBIO_API_URL: `http://127.0.0.1:${server.address().port}`,
    },
  })
  await run('export', 'map.json')
  const file = join(folder, 'map.json')
  const exported = await readFile(file, 'utf8')
  assert.equal(exported, JSON.stringify(doc, null, 2) + '\n')
  const preview = await run('preview', 'map.json')
  assert.match(preview.stdout, /Preview only/)
  await run('import', 'map.json', '--agent', 'test-agent')
  assert.deepEqual(requests.map(r => r.body.op), ['export', 'preview', 'import'])
  for (const { url, auth, body } of requests) {
    assert.equal(url, '/api/architecture/map')
    assert.equal(auth, 'Bearer ' + token)
    assert.equal(body.workspaceId, 'local-project')
    assert.equal(body.rootPath, folder)
  }
  assert.deepEqual(requests[1].body.actor, { kind: 'human' })
  assert.deepEqual(requests[2].body.actor, { kind: 'agent', agent: 'test-agent' })
  assert.deepEqual(requests[2].body.map, doc)
  doc.systems[0].name = 'Conflict'
  await writeFile(file, JSON.stringify(doc))
  await assert.rejects(run('import', 'map.json'), /No changes made/)
  await writeFile(file, 'keep me')
  await assert.rejects(run('export', 'map.json'), /EEXIST/)
  assert.equal(await readFile(file, 'utf8'), 'keep me')
})
