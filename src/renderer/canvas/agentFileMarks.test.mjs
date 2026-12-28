import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAgentFileMarks, surfaceAgentFileWrites } from './agentFileMarks.ts'
import { linkedFileChanges, indexedAgentFile } from './agentFileActivity.ts'
import { resolve } from 'node:path'


test('a mark is a projection that leaves untouched nodes identical', () => {
  const nodes = [{ id: 'a', data: { x: 1 } }, { id: 'b', data: {} }]
  const mark = { operation: 'edit', key: 1, step: {} }
  const marked = applyAgentFileMarks(nodes, { a: mark })
  assert.deepEqual(marked[0].data, { x: 1, agentFileMark: mark })
  assert.equal(marked[1], nodes[1])
  assert.equal(applyAgentFileMarks(nodes, {}), nodes)
})

test('a reported add joins one observed change in its own checkout and uses its existing effect', () => {
  const path = resolve('worktree', 'src', 'example.ts')
  const other = resolve('another-worktree', 'src', 'example.ts')
  const step = { workspaceId: 'project', threadId: 'conversation', itemId: 'write', at: 10, targets: [{ path, operation: 'write' }] }
  const change = { key: 8, fileId: 'f1', path, label: 'src/example.ts', operation: 'add', at: 9 }
  const external = { ...change, key: 9, fileId: 'f2', path: other }
  const rows = linkedFileChanges([step], [change, external])
  assert.deepEqual(rows, [{ change, step }])
  assert.equal(indexedAgentFile([{ path, id: 'f1' }], other), undefined)
  const nodes = [{ id: 'f1', position: { x: 0, y: 0 }, data: {} }]
  assert.deepEqual(surfaceAgentFileWrites(nodes, rows, { f1: { key: 8 } }), { f1: { operation: 'add', key: 8, step } })
  assert.deepEqual(surfaceAgentFileWrites(nodes, rows, { f1: { key: 10 } }), {})
  const ambiguous = linkedFileChanges([step, { ...step, itemId: 'parallel' }], [change])
  assert.deepEqual(ambiguous, [])
})
