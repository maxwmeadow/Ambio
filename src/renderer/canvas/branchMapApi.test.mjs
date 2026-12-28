import assert from 'node:assert/strict'
import test from 'node:test'
import { apiMergeBranchMap, apiResolveBranchMap } from './branchMapApi.ts'

const conflict = { into: 'main', from: 'dev', keys: ['s/orders/name'], revision: 'reviewed' }

test('a map choice submits the reviewed revision and reports a stale decision', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), {
      workspaceId: 'ws', into: 'main', actor: { kind: 'human' }, choices: [{ keys: conflict.keys, revision: 'reviewed', choice: 'ours' }],
    })
    return Response.json({ error: 'Review the latest changes' }, { status: 409 })
  })
  await assert.rejects(apiResolveBranchMap('ws', 'main', [conflict], 'ours'), /Review the latest changes/)
})

test('legacy partial results never produce a successful merge or resolution notice', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    from: 'dev', into: 'main', applied: 1, failed: ['Rename failed'], conflicts: 0,
  }))
  await assert.rejects(apiMergeBranchMap('ws', 'dev'), /Rename failed/)
  await assert.rejects(apiResolveBranchMap('ws', 'main', [conflict], 'theirs'), /Rename failed/)
})
