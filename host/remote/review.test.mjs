import assert from 'node:assert/strict'
import test from 'node:test'
import { readReview, readReviewFile } from './review.ts'

const entry = {
  kind: 'conversation', id: 'c1', workspaceId: 'ws', rootPath: '/p', title: 'Add login', agent: 'Claude Code', startedAt: 100, lastAt: 100, endedAt: 200,
  outcome: 'completed', turns: 1, before: 'abc', after: 'def', mapSince: 90, mapUntil: 210,
  files: [{ path: 'src/login.ts', status: 'added', additions: 3, deletions: 0 }],
}
const history = {
  conversation: async (_workspaceId, id) => (id === 'c1' ? entry : undefined),
  versions: async (_workspaceId, _id, path) => ({ path, before: null, after: 'a\nb\nc\n' }),
}
const claim = (id, score, extra = {}) => ({ id, kind: 'system.coupling', title: `Claim ${id}`, subtitle: 'why', severity: 1, score, actor: 'agent', ts: 1, createsCycle: false, internal: false, evidence: [{ kind: 'import', label: 'login.ts imports auth' }], ...extra })

test('a review leads with the map: claims by weight, churn left out, the turn\'s own account', async () => {
  const asked = []
  const archd = async (path, init) => {
    asked.push([path, JSON.parse(init.body)])
    return { status: 200, body: { windows: { c1: {
      claims: [claim('small', 1), claim('big', 9, { createsCycle: true }), claim('churn', 5, { internal: true })],
      sessions: [{ messageId: 't1', agent: 'claude-code', goal: 'Add login', notes: [{ ts: 1, text: 'Kept auth separate' }] }, { messageId: 'other', goal: 'Someone else' }],
    } } } }
  }
  const view = await readReview(history, archd, 'ws', 'c1', new Set(['t1']))
  assert.deepEqual(asked, [['/api/history/map', { workspaceId: 'ws', path: '/p', windows: [{ id: 'c1', since: 90, until: 210 }] }]])
  assert.deepEqual(view.claims.map(item => [item.id, item.createsCycle]), [['big', true], ['small', false]])
  assert.deepEqual(view.claims[0].evidence, [{ label: 'login.ts imports auth' }])
  assert.deepEqual(view.notes, [{ agent: 'claude-code', goal: 'Add login', notes: ['Kept auth separate'] }])
  assert.deepEqual(view.files, [{ path: 'src/login.ts', status: 'added', additions: 3, deletions: 0 }])
  assert.equal(view.recorded, true)
})

test('without the map the files still come; without a record there is nothing to review', async () => {
  const down = await readReview(history, async () => { throw new Error('archd is restarting') }, 'ws', 'c1', new Set())
  assert.equal(down.mapUnavailable, true)
  assert.equal(down.files.length, 1)
  assert.deepEqual(await readReview(history, undefined, 'ws', 'nothing', new Set()), { recorded: false, ownCheckout: false, running: false, files: [], claims: [], notes: [] })
})

test('a file comes as its diff, never as both versions', async () => {
  const file = await readReviewFile(history, 'ws', 'c1', 'src/login.ts')
  assert.deepEqual(file.diff.hunks[0].lines.map(line => line.kind), ['added', 'added', 'added'])
  assert.equal(file.diff.additions, 3)
  assert.equal('before' in file, false)
  const binary = await readReviewFile({ ...history, versions: async path => ({ path, before: null, after: null, binary: true }) }, 'ws', 'c1', 'logo.png')
  assert.deepEqual(binary, { path: 'logo.png', binary: true })
})
