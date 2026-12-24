import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ScopeScanner } from './scopeScanner.ts'

test('scans run off the calling thread, report progress, and a newer count replaces an older one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-scanner-'))
  const scanner = new ScopeScanner(new URL('./scopeWorker.ts', import.meta.url))
  try {
    for (let folder = 0; folder < 60; folder++) {
      fs.mkdirSync(path.join(root, `f${folder}`))
      for (let file = 0; file < 10; file++) fs.writeFileSync(path.join(root, `f${folder}`, `m${file}.ts`), '')
    }
    const seen = []
    const older = scanner.estimate(root, [], [])
    const newer = scanner.estimate(root, [`${path.join(root, 'f0')}/**`], [], progress => seen.push(progress))
    // An open folder's reasons do not wait for the count.
    const reasons = scanner.reasons(root, path.join(root, 'f1'))
    assert.equal(await older, null)
    assert.equal((await newer).sourceFiles, 590)
    assert.deepEqual(await reasons, {})
    assert.ok(seen.some(progress => progress.phase === 'counting'))
  } finally {
    await scanner.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a scan that cannot run is refused instead of never answering', async () => {
  const scanner = new ScopeScanner(new URL('./no-such-worker.ts', import.meta.url))
  await assert.rejects(scanner.reasons(os.tmpdir(), os.tmpdir()))
  await scanner.close()
})
