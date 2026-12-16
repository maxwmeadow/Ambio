import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { DEFAULT_GRANTS } from '../policy/authorization.ts'
import { attachmentOf } from '../../src/shared/attachments.ts'
import { base64Bytes, base64Chunks, UPLOAD_CHUNK_BYTES } from '../../src/shared/remote/attachments.ts'
import { AuditLog } from './audit.ts'
import { RemoteCommands } from './commands.ts'
import { AttachmentUploads } from './uploads.ts'

const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-uploads-')); dirs.push(dir); return dir }

const phone = { kind: 'device', deviceId: 'dev1', name: 'Phone' }
const otherPhone = { kind: 'device', deviceId: 'dev2', name: 'Other' }

function setup(t, { grants = { ...DEFAULT_GRANTS, projects: ['ws1', 'ws2'] }, now } = {}) {
  const store = new HostStore(':memory:')
  t.after(() => store.close())
  let n = 0
  const service = new ConversationService(store, { newId: prefix => `${prefix}${++n}` })
  const root = tempDir()
  const clock = { at: 1_000_000 }
  const uploads = new AttachmentUploads(workspaceId => path.join(root, workspaceId), now ?? (() => clock.at))
  const remote = new RemoteCommands(service, new AuditLog(tempDir()), principal => (principal.kind === 'device' ? grants : undefined), { uploads })
  return { store, service, remote, root, clock }
}

/** Uploads bytes the way the phone does, one chunk per request. */
function upload(remote, principal, uploadId, bytes, { workspaceId = 'ws1', name = 'photo.jpg' } = {}) {
  const chunks = base64Chunks(Buffer.from(bytes).toString('base64'))
  let last
  chunks.forEach((data, index) => {
    last = remote.run(principal, `${uploadId}-${index}`, 'attachment.put', { workspaceId, uploadId, name, type: 'image/jpeg', size: bytes.length, index, count: chunks.length, data })
  })
  return last
}

test('chunks split on whole base64 and add back up to the file', () => {
  const bytes = Buffer.alloc(UPLOAD_CHUNK_BYTES * 2 + 5, 7)
  const chunks = base64Chunks(bytes.toString('base64'))
  assert.equal(chunks.length, 3)
  assert.equal(Buffer.concat(chunks.map(chunk => Buffer.from(chunk, 'base64'))).equals(bytes), true)
  assert.equal(chunks.reduce((sum, chunk) => sum + base64Bytes(chunk), 0), bytes.length)
  assert.deepEqual(base64Chunks(''), [''])
})

test('a photo uploaded in chunks is kept under its own name and goes with the message to the agent', t => {
  const { remote, store } = setup(t)
  const bytes = Buffer.alloc(UPLOAD_CHUNK_BYTES + 100, 3)
  const done = upload(remote, phone, 'upload-0001', bytes)
  assert.deepEqual(done, { ok: true, result: { uploadId: 'upload-0001', received: 2, done: true } })

  const sent = remote.run(phone, 'send1', 'send', { workspaceId: 'ws1', text: 'What is wrong here?', client: 'claude-code', access: 'edits', attachments: ['upload-0001'] })
  assert.equal(sent.ok, true)
  const [turn] = store.snapshot(sent.result.conversationId).turns
  // The turn says what was attached, never where the computer keeps it.
  assert.deepEqual(turn.request.attachments, [{ kind: 'image', label: 'photo.jpg' }])
  const [effect] = store.effects().filter(item => item.kind === 'save-work-order')
  const [attachment] = effect.input.attachments
  assert.equal(path.basename(attachment.path), 'photo.jpg')
  assert.equal(fs.readFileSync(attachment.path).equals(bytes), true)
  assert.equal(attachment.kind, 'image')
})

test('an authorized phone can reopen exactly the sent photo and file after uploads expire', t => {
  const grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }
  const { remote, store, service, root } = setup(t, { grants })
  const bytes = Buffer.alloc(UPLOAD_CHUNK_BYTES + 8, 42)
  upload(remote, phone, 'photo-001', bytes)
  upload(remote, phone, 'notes-001', Buffer.from('hello'), { name: 'notes.txt' })
  const { conversationId, turnId } = remote.run(phone, 'send', 'send', {
    workspaceId: 'ws1', text: 'Read both', client: 'claude-code', access: 'edits', attachments: ['photo-001', 'notes-001'],
  }).result
  // No in-memory upload handles and no permission to send.
  grants.converse = false
  const reopened = new RemoteCommands(service, new AuditLog(tempDir()), () => grants, {
    uploads: new AttachmentUploads(id => path.join(root, id)),
  })
  const read = patch => reopened.run(otherPhone, 'read', 'attachment.read', { conversationId, turnId, position: 0, index: 0, ...patch })
  assert.deepEqual([read({}).result, read({ index: 1 }).result], base64Chunks(bytes.toString('base64')).map((data, index) => ({ data, size: bytes.length, index })))
  assert.equal(Buffer.from(read({ position: 1 }).result.data, 'base64').toString(), 'hello')
  assert.equal(read({ position: -1 }).error.code, 'invalid')
  assert.equal(read({ index: 0.5 }).error.code, 'invalid')
  assert.equal(read({ position: 2 }).error.code, 'not-found')
  assert.equal(read({ turnId: 'other' }).error.code, 'not-found')
  assert.equal(read({ index: 2 }).error.code, 'not-found')
  grants.read = false
  assert.equal(read({}).error.code, 'forbidden')
  grants.read = true
  grants.projects = ['elsewhere']
  assert.equal(read({}).error.code, 'forbidden')
  grants.projects = ['ws1']
  const [photo, notes] = store.savedRequest(conversationId, turnId).attachments
  fs.unlinkSync(photo.path)
  assert.equal(read({ path: notes.path }).error.code, 'not-found')
  const folder = path.dirname(photo.path)
  fs.rmdirSync(folder)
  const elsewhere = tempDir()
  fs.writeFileSync(path.join(elsewhere, path.basename(photo.path)), 'outside')
  fs.symlinkSync(elsewhere, folder, 'junction')
  assert.equal(read({}).error.code, 'not-found')
})

test('a chunk sent again is kept once, and parts out of order are refused', t => {
  const { remote } = setup(t)
  const data = Buffer.alloc(10, 1).toString('base64')
  const chunk = { workspaceId: 'ws1', uploadId: 'upload-0002', name: 'notes.txt', size: 20, count: 2, data }
  assert.equal(remote.run(phone, 'a', 'attachment.put', { ...chunk, index: 0 }).result.received, 1)
  assert.equal(remote.run(phone, 'b', 'attachment.put', { ...chunk, index: 0 }).result.received, 1)
  assert.equal(remote.run(phone, 'c', 'attachment.put', { ...chunk, uploadId: 'upload-0003', index: 1 }).error.code, 'invalid')
  const done = remote.run(phone, 'd', 'attachment.put', { ...chunk, index: 1 })
  assert.equal(done.result.done, true)
})

test('a message names only its own device’s finished uploads in the same project', t => {
  const { remote } = setup(t)
  upload(remote, phone, 'upload-0004', Buffer.from('hello'), { name: 'a.txt' })
  const args = { workspaceId: 'ws1', text: 'Read this', client: 'claude-code', access: 'edits' }
  assert.equal(remote.run(otherPhone, 's1', 'send', { ...args, attachments: ['upload-0004'] }).error.code, 'invalid')
  assert.equal(remote.run(phone, 's2', 'send', { ...args, workspaceId: 'ws2', attachments: ['upload-0004'] }).error.code, 'invalid')
  assert.equal(remote.run(phone, 's3', 'send', { ...args, attachments: ['missing-01'] }).error.code, 'invalid')
  assert.equal(remote.run(phone, 's4', 'send', { ...args, attachments: '/etc/passwd' }).error.code, 'invalid')
  // Half an upload cannot be sent.
  remote.run(phone, 'p', 'attachment.put', { workspaceId: 'ws1', uploadId: 'upload-0005', name: 'b.txt', size: 10, index: 0, count: 2, data: Buffer.alloc(5).toString('base64') })
  assert.match(remote.run(phone, 's5', 'send', { ...args, attachments: ['upload-0005'] }).error.message, /still uploading/)
  assert.equal(remote.run(phone, 's6', 'send', { ...args, attachments: ['upload-0004'] }).ok, true)
})

test('uploads are refused outside the project allowlist, without converse, and past the size limit', t => {
  const { remote } = setup(t, { grants: { ...DEFAULT_GRANTS, projects: ['ws1'] } })
  const chunk = { workspaceId: 'ws1', uploadId: 'upload-0006', name: 'a.png', size: 3, index: 0, count: 1, data: Buffer.from('abc').toString('base64') }
  assert.equal(remote.run(phone, 'a', 'attachment.put', { ...chunk, workspaceId: 'ws9' }).error.code, 'forbidden')
  assert.equal(remote.run(phone, 'b', 'attachment.put', { ...chunk, size: 21 * 1024 * 1024, count: 600 }).error.code, 'invalid')
  assert.equal(remote.run(phone, 'c', 'attachment.put', { ...chunk, size: 2 }).error.code, 'invalid')
  const muted = setup(t, { grants: { ...DEFAULT_GRANTS, converse: false, projects: ['ws1'] } })
  assert.equal(muted.remote.run(phone, 'd', 'attachment.put', chunk).error.code, 'forbidden')
})

test('names that are not safe as a file are made safe, and an unfinished upload expires', t => {
  const { remote, store, clock } = setup(t)
  upload(remote, phone, 'upload-0007', Buffer.from('x'), { name: '../../secret:name?.txt' })
  const sent = remote.run(phone, 's1', 'send', { workspaceId: 'ws1', text: 'Look', client: 'claude-code', access: 'edits', attachments: ['upload-0007'] })
  const [effect] = store.effects().filter(item => item.kind === 'save-work-order' && item.input.conversationId === sent.result.conversationId)
  const kept = effect.input.attachments[0].path
  assert.equal(path.basename(kept), '-..-secret-name-.txt')
  assert.equal(attachmentOf(`ambio://path/${encodeURIComponent(kept)}`)?.path, kept)

  remote.run(phone, 'p', 'attachment.put', { workspaceId: 'ws1', uploadId: 'upload-0008', name: 'b.txt', size: 10, index: 0, count: 2, data: Buffer.alloc(5).toString('base64') })
  clock.at += 16 * 60_000
  const late = remote.run(phone, 'q', 'attachment.put', { workspaceId: 'ws1', uploadId: 'upload-0008', name: 'b.txt', size: 10, index: 1, count: 2, data: Buffer.alloc(5).toString('base64') })
  assert.match(late.error.message, /expired/)
})
