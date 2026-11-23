import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { EditorFiles } from './editorFiles.ts'

test('project text files save with their disk hash and keep their UTF-8 BOM and line endings', async t => {
  const fixture = await fs.mkdtemp(join(tmpdir(), 'ambio-editor-files-'))
  t.after(() => fs.rm(fixture, { force: true, recursive: true }))
  const root = join(fixture, 'project')
  await fs.mkdir(root)
  const file = { kind: 'project', path: join(root, 'config.json'), relPath: 'config.json' }
  const bytes = '\ufeff{ "port": 8240 }\r\n'
  await fs.writeFile(file.path, bytes)
  const editor = new EditorFiles()
  const [entry] = await editor.list(root, root)
  assert.equal(entry.file.relPath, 'config.json')
  const opened = await editor.read(file, root)
  assert.equal(opened.content, bytes)
  const changes = [bytes.replace('8240', '8241'), bytes.replace('8240', '8242')]
  const saved = await Promise.all(changes.map(text => editor.save(file, root, text, opened.hash)))
  assert.deepEqual(saved.map(result => result.status).sort(), ['conflict', 'saved'])
  const winner = saved.find(result => result.status === 'saved')
  assert.ok(winner)
  assert.equal(await fs.readFile(file.path, 'utf8'), winner.source.content)
  assert.ok(changes.includes(winner.source.content))
})

test('out-of-project reads require explicit selection and reject binary files and escaping links', async t => {
  const fixture = await fs.mkdtemp(join(tmpdir(), 'ambio-editor-access-'))
  t.after(() => fs.rm(fixture, { force: true, recursive: true }))
  const root = join(fixture, 'project')
  const outside = join(fixture, 'outside.txt')
  await fs.mkdir(root)
  await fs.writeFile(outside, 'hello')
  const editor = new EditorFiles()
  await assert.rejects(editor.read({ kind: 'project', path: outside, relPath: '' }, root), /folder that contains it/)
  await assert.rejects(editor.read({ kind: 'standalone', path: outside, relPath: '' }, null), /file picker/)
  const selected = editor.select(await fs.realpath(outside))
  const loaded = await editor.read(selected, null)
  assert.equal(loaded.content, 'hello')
  await fs.writeFile(outside, Buffer.from([0, 1, 2]))
  await assert.rejects(editor.read(selected, null), /binary file/)

  // A junction can be made without Windows developer mode or elevation.
  const link = join(root, 'link')
  await fs.symlink(fixture, link, 'junction')
  await assert.rejects(editor.list(root, link), /folder that contains it/)
})
