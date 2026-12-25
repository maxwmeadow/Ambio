import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { removeTree } from './removeTree.ts'

test('a folder holding read-only files, as a Git repository does, is deleted', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ambio-remove-tree-'))
  mkdirSync(join(folder, '.git', 'objects'), { recursive: true })
  const object = join(folder, '.git', 'objects', 'ab12')
  writeFileSync(object, 'object')
  chmodSync(object, 0o444)
  await removeTree(folder)
  assert.equal(existsSync(folder), false)
  await removeTree(folder)
})

// Node's own rmSync deletes read-only files, so only the packaged runtime
// shows the difference. Keep the call that fails there out of the sources.
test('nothing in the main process deletes a folder with rmSync', () => {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const sources = readdirSync(here).filter(name => name.endsWith('.ts'))
  const offenders = sources.filter(name => /rmSync\([^\n]*recursive/.test(readFileSync(join(here, name), 'utf8')))
  assert.deepEqual(offenders, [], 'use removeTree')
})
