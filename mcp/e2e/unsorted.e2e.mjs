import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startHarness, harnessFetch as fetch } from './mcpHarness.mjs'

test('Unsorted lists the same source files as the Floor before and after assignments', { timeout: 90000 }, async () => {
  const harness = await startHarness()
  try {
    const { client, workspaceId, apiBase, projectDir } = harness
    const call = async (tool, args) => {
      const result = await client.callTool(tool, args)
      assert.equal(result.isError, false, result.text)
      return result.payload
    }
    writeFileSync(join(projectDir, 'README.md'), '# Storage fixture\n')
    let snapshot
    for (let attempt = 0; attempt < 40; attempt++) {
      const response = await fetch(`${apiBase}/api/snapshot/${workspaceId}`)
      assert.ok(response.ok, await response.clone().text())
      snapshot = await response.json()
      if (response.headers.get('X-Ambio-Indexing') === 'false' &&
          snapshot.files.some(file => file.relPath === 'README.md') &&
          snapshot.files.some(file => file.relPath === 'storage/task_store.py')) break
      await delay(150)
    }
    const source = path => snapshot.files.find(file => file.relPath === path)
    assert.ok(source('README.md'), 'the document was indexed')
    assert.deepEqual(snapshot.systems, [], 'indexing creates no architecture')
    const allSource = snapshot.files.filter(file => file.relPath.endsWith('.py'))
    assert.ok(allSource.every(file => file.systemId == null), 'indexing assigns no source files')
    const handPlaced = source('api/serializers.py')

    const unsorted = () => call('get_architecture', { scope: 'unclassified' })
    const outline = () => call('get_architecture', {})
    const paths = files => files.map(file => file.relPath).sort()
    assert.deepEqual(paths(await unsorted()), paths(allSource))
    assert.match(await outline(), /^Map: 0 systems, 6 files\./)
    assert.match(await outline(), /Unsorted: 6 files\./)

    const saved = await fetch(`${apiBase}/api/layout/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        layouts: [{ nodeId: handPlaced.id, nodeType: 'file', positionX: 0, positionY: 0, width: 300, height: 100, scale: 1 }],
      }),
    })
    assert.ok(saved.ok, await saved.text())

    const initial = await unsorted()
    assert.deepEqual(paths(initial), paths(allSource.filter(file => file.id !== handPlaced.id)))
    assert.match(await outline(), /Unsorted: 5 files\./)
    const owners = await call('get_architecture', { scope: 'find', files: [handPlaced.relPath, 'README.md', 'storage/task_store.py'] })
    assert.deepEqual(owners.split('\n'), [
      `${handPlaced.relPath}: Floor`, 'README.md: Documents', 'storage/task_store.py: Unsorted',
    ])

    const authored = await call('edit_systems', { op: 'create', name: 'Application' })
    const storage = await call('edit_systems', { op: 'create', name: 'Storage' })
    const storageFiles = initial.filter(file => file.relPath.startsWith('storage/'))
    await call('edit_systems', { op: 'assign', systemId: storage.systemId, fileIds: storageFiles.map(file => file.id) })
    const remaining = await unsorted()
    assert.deepEqual(paths(remaining), paths(initial.filter(file => !file.relPath.startsWith('storage/'))))
    assert.match(await outline(), /Unsorted: 2 files\./)

    await call('edit_systems', { op: 'assign', systemId: authored.systemId, fileIds: remaining.map(file => file.id) })
    assert.deepEqual(await unsorted(), [])
    assert.match(await outline(), /Unsorted: 0 files\./)

    // A burst that the watcher indexes as one batch stays unassigned too.
    const burst = Array.from({ length: 8 }, (_, index) => `feature_${index}.py`)
    for (const [index, path] of burst.entries()) {
      const imported = index ? `from feature_${index - 1} import run\n` : ''
      writeFileSync(join(projectDir, path), `${imported}def run():\n    return ${index}\n`)
    }
    let current = []
    for (let attempt = 0; attempt < 40; attempt++) {
      current = await unsorted()
      if (current.length === burst.length) break
      await delay(150)
    }
    assert.deepEqual(paths(current), burst)
    assert.match(await outline(), /Unsorted: 8 files\./)
  } finally {
    harness.stop()
  }
})
