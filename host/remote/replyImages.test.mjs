import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { DEFAULT_GRANTS } from '../policy/authorization.ts'
import { AuditLog } from './audit.ts'
import { RemoteCommands } from './commands.ts'
import { generatedImageMarkdown } from '../../src/shared/agentMessageFormat.ts'
import { REPLY_IMAGE_CHUNK_BYTES, REPLY_IMAGE_MAX_BYTES, ReplyImageCache, replyImagePaths } from '../../src/shared/remote/replyImages.ts'

const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-images-')); dirs.push(dir); return dir }

const phone = { kind: 'device', deviceId: 'dev1', name: 'Phone' }
// A PNG's signature, then bytes enough to need several chunks.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(REPLY_IMAGE_CHUNK_BYTES * 2 + 1000, 7)])
const write = (file, bytes = PNG) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file }
const dataUrl = (bytes = PNG) => `data:image/png;base64,${bytes.toString('base64')}`

/** A host with projects ws1 (granted) and ws2 (not), and a turn in each that ended with `reply`. */
function setup(t, { reply, rootPath, earlierRoot, workspaceId = 'ws1' }) {
  const base = tempDir()
  const projects = { ws1: path.join(base, 'project'), ws2: path.join(base, 'other') }
  const codexImages = path.join(base, '.codex', 'generated_images')
  const store = new HostStore(':memory:')
  t.after(() => store.close())
  const service = new ConversationService(store)
  const remote = new RemoteCommands(service, new AuditLog(tempDir()), principal => (principal.kind === 'device' ? { ...DEFAULT_GRANTS, projects: ['ws1'] } : undefined), {
    projectRoot: id => projects[id], codexImages,
  })
  const conversationId = 'c1'
  const turn = (turnId, text, root) => {
    service.report({
      kind: 'engine.observed', conversationId, workspaceId, turnId, at: Date.now(), by: { kind: 'desktop' }, client: 'codex',
      request: { text: 'Show me', plan: false }, effective: 'edits', running: false, ...(root ? { rootPath: root } : {}),
    })
    service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: text })
  }
  if (earlierRoot) turn('t0', 'Started in a worktree.', earlierRoot(base))
  turn('t1', typeof reply === 'function' ? reply({ base, projects, codexImages }) : reply, rootPath === undefined ? projects[workspaceId] : rootPath(base))
  const requests = []
  // The phone's side: every chunk goes through the host's own command.
  const read = async request => {
    requests.push(request)
    const result = await remote.run(phone, `r${requests.length}`, 'image.read', request)
    if (result.ok) return result.result
    throw Object.assign(new Error(result.error.message), { code: result.error.code })
  }
  return { base, projects, codexImages, remote, conversationId, cache: new ReplyImageCache(read), requests }
}

const request = (src, turnId = 't1') => ({ conversationId: 'c1', turnId, src })

test('a project-relative image in a reply comes to the phone in chunks, and once', async t => {
  const host = setup(t, { reply: 'Here is the chart.\n\n![chart](docs/chart.png)' })
  const file = write(path.join(host.projects.ws1, 'docs', 'chart.png'))
  const key = path.join(host.projects.ws1, 'docs', 'chart.png').replace(/\\/g, '/')
  const loaded = await host.cache.load(key, request('docs/chart.png'))
  assert.deepEqual(loaded, { state: 'ready', uri: dataUrl(fs.readFileSync(file)), name: 'chart.png' })
  assert.equal(host.requests.length, 3)
  // Shown again (another reply, or after scrolling): kept by path, not asked again.
  assert.equal((await host.cache.load(key, request('docs/chart.png'))).state, 'ready')
  assert.equal(host.cache.peek(key)?.state, 'ready')
  assert.equal(host.requests.length, 3)
})

test('an absolute path to a worktree the conversation worked in is shown', async t => {
  const host = setup(t, {
    earlierRoot: base => path.join(base, 'worktree'),
    // Written as the computer writes paths: a drive path with backslashes on Windows.
    reply: ({ base }) => `The screenshot:\n\n![screen](${path.join(base, 'worktree', 'shots', 'screen.png')})`,
  })
  const file = write(path.join(host.base, 'worktree', 'shots', 'screen.png'), PNG.subarray(0, 100))
  const loaded = await host.cache.load(file.replace(/\\/g, '/'), request(file))
  assert.equal(loaded.state, 'ready')
  assert.equal(loaded.uri, dataUrl(PNG.subarray(0, 100)))
})

test("an image Codex generated is shown from Codex's own folder", async t => {
  const host = setup(t, { reply: ({ codexImages }) => `Here is the tree.\n\n${generatedImageMarkdown([{ path: path.join(codexImages, 'tree one.png'), caption: 'A green tree' }])}` })
  const file = write(path.join(host.codexImages, 'tree one.png'), PNG.subarray(0, 64))
  const src = file.replace(/\\/g, '/')
  const loaded = await host.cache.load(src, request(src))
  assert.equal(loaded.state, 'ready')
  assert.equal(loaded.name, 'tree one.png')
})

test('a missing image says it is not on this computer, and is not asked for again', async t => {
  const host = setup(t, { reply: '![chart](docs/gone.png)' })
  const key = `${host.projects.ws1.replace(/\\/g, '/')}/docs/gone.png`
  assert.deepEqual(await host.cache.load(key, request('docs/gone.png')), { state: 'missing', name: 'gone.png', message: 'gone.png is not on this computer.' })
  await host.cache.load(key, request('docs/gone.png'))
  assert.equal(host.requests.length, 1)
})

test('an image outside the project is refused even when a reply names it', async t => {
  const host = setup(t, { reply: ({ base }) => `![secret](${path.join(base, 'elsewhere', 'secret.png')})` })
  const file = write(path.join(host.base, 'elsewhere', 'secret.png'))
  const result = await host.remote.run(phone, 'r1', 'image.read', { ...request(file), index: 0 })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'forbidden')
  assert.match(result.error.message, /outside this project/)
  // Climbing out of the project is outside too.
  const climbing = setup(t, { reply: '![up](../elsewhere/secret.png)' })
  write(path.join(climbing.base, 'elsewhere', 'secret.png'))
  assert.equal((await climbing.remote.run(phone, 'r2', 'image.read', { ...request('../elsewhere/secret.png'), index: 0 })).error.code, 'forbidden')
})

test('an image no reply in the turn names is refused', async t => {
  const host = setup(t, { reply: 'No pictures here.' })
  write(path.join(host.projects.ws1, 'docs', 'chart.png'))
  const result = await host.remote.run(phone, 'r1', 'image.read', { ...request('docs/chart.png'), index: 0 })
  assert.equal(result.error.code, 'forbidden')
  assert.match(result.error.message, /No reply/)
})

test('a file that is not an image is refused, videos too: they play only on the computer', async t => {
  const host = setup(t, { reply: '![notes](docs/notes.txt) and [keys](.env) and ![demo](docs/demo.mp4)' })
  write(path.join(host.projects.ws1, 'docs', 'notes.txt'), Buffer.from('private'))
  write(path.join(host.projects.ws1, 'docs', 'demo.mp4'), Buffer.from('video'))
  for (const src of ['docs/notes.txt', '.env', 'javascript:alert(1)', 'docs/demo.mp4']) {
    const result = await host.remote.run(phone, 'r1', 'image.read', { ...request(src), index: 0 })
    assert.equal(result.error.code, 'invalid', src)
  }
})

test('an image larger than uploads may be is refused', async t => {
  const host = setup(t, { reply: '![huge](docs/huge.png)' })
  const file = path.join(host.projects.ws1, 'docs', 'huge.png')
  write(file, Buffer.alloc(1))
  fs.truncateSync(file, REPLY_IMAGE_MAX_BYTES + 1)
  const result = await host.remote.run(phone, 'r1', 'image.read', { ...request('docs/huge.png'), index: 0 })
  assert.equal(result.error.code, 'invalid')
  assert.match(result.error.message, /huge\.png is 20\.0 MB; images can be up to 20\.0 MB/)
  const failed = await host.cache.load(file.replace(/\\/g, '/'), request('docs/huge.png'))
  assert.equal(failed.state, 'failed')
  // Not kept: asked again next time.
  assert.equal(host.cache.peek(file.replace(/\\/g, '/')), undefined)
})

test('a conversation in a project the device may not use is refused', async t => {
  const host = setup(t, { workspaceId: 'ws2', reply: '![chart](docs/chart.png)' })
  write(path.join(host.projects.ws2, 'docs', 'chart.png'))
  const result = await host.remote.run(phone, 'r1', 'image.read', { ...request('docs/chart.png'), index: 0 })
  assert.equal(result.error.code, 'forbidden')
  // A chunk past the end, or of a turn that is not there, is refused too.
  const granted = setup(t, { reply: '![chart](docs/chart.png)' })
  write(path.join(granted.projects.ws1, 'docs', 'chart.png'), PNG.subarray(0, 10))
  assert.equal((await granted.remote.run(phone, 'r2', 'image.read', { ...request('docs/chart.png'), index: 1 })).error.code, 'invalid')
  assert.equal((await granted.remote.run(phone, 'r3', 'image.read', { ...request('docs/chart.png', 'nope'), index: 0 })).error.code, 'not-found')
})

test('the images a reply shows are read the way messageImageSource reads them', () => {
  assert.deepEqual(replyImagePaths('![a](docs/a.png) ![b](<C:/Users/me/.codex/generated_images/b one.png>) ![c](C:\\Users\\me\\proj\\c.jpg "title") ![d](https://x.test/d.png) ![e](notes.txt)', 'C:/Users/me/proj'), [
    'C:/Users/me/proj/docs/a.png', 'C:/Users/me/.codex/generated_images/b one.png', 'C:/Users/me/proj/c.jpg',
  ])
  assert.deepEqual(replyImagePaths('![a](C:\\Users\\me\\proj\\.shots\\a.png)', 'C:/Users/me/proj'), ['C:/Users/me/proj/.shots/a.png'])
  assert.deepEqual(replyImagePaths('![a](my shots/a b.png)', 'C:/Users/me/proj'), ['C:/Users/me/proj/my shots/a b.png'])
})
