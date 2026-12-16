import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { DEFAULT_GRANTS } from '../policy/authorization.ts'
import { AuditLog } from './audit.ts'
import { RemoteCommands } from './commands.ts'

const phone = { kind: 'device', deviceId: 'dev1', name: 'Phone' }

/** archd with one plan in ws1: a new file in a system, a move, a rename and a relationship, all waiting. */
function fakeArchd() {
  const calls = []
  const layer = {
    sheet: { id: 's1', workspaceId: 'ws1', name: 'Replay tool', purpose: 'Replay recorded runs', revision: 4, updatedAt: 10 },
    planned: [
      { id: 'p1', kind: 'file', name: 'replay', declaredPath: 'src/replay.ts', approvalStatus: 'pending', parentSystemId: 'sys-runtime', notes: 'Reads a recording' },
      { id: 'p2', kind: 'system', name: 'Old', approvalStatus: 'approved' },
    ],
    elements: [
      { id: 'e1', systemId: 'sys-ui', parentSystemId: 'sys-runtime', approvalStatus: 'pending' },
      { id: 'e2', systemId: 'sys-ui', renameStatus: 'pending', proposedName: 'Console' },
    ],
    plannedEdges: [{ id: 'g1', kind: 'CALLS', srcPlanned: 'p1', dstLive: 'sys-ui', approvalStatus: 'pending' }],
  }
  const graph = { systems: [{ id: 'sys-runtime', name: 'Runtime' }, { id: 'sys-ui', name: 'UI', parentId: null }], files: [] }
  const archd = async (url, init) => {
    calls.push([url, init?.method ?? 'GET', init?.body ? JSON.parse(init.body) : undefined])
    if (url === '/api/sheets?workspace=ws1') return { status: 200, body: [layer.sheet, { id: 's2', workspaceId: 'ws1', name: 'Done', revision: 1, updatedAt: 5, resolvedAt: 6 }] }
    if (url === '/api/sheets/s1?workspace=ws1') return { status: 200, body: layer }
    if (url === '/api/snapshot/ws1') return { status: 200, body: graph }
    if (url === '/api/sheets/s1/review') {
      const body = JSON.parse(init.body)
      if (body.revision !== layer.sheet.revision) return { status: 409, body: { error: 'the plan changed; refresh and review its current details' } }
      for (const choice of body.choices) {
        const item = choice.kind === 'addition' ? layer.planned.find(node => node.id === choice.id) : layer.plannedEdges.find(edge => edge.id === choice.id)
        item.approvalStatus = body.decision
      }
      layer.sheet.revision++
      return { status: 200, body: {} }
    }
    if (url === '/api/sheets/s1/elements/e1/approval') { layer.elements[0].approvalStatus = JSON.parse(init.body).decision; return { status: 200, body: [] } }
    return { status: 404, body: { error: 'not found' } }
  }
  return { archd, calls, layer }
}

function setup(t, grants) {
  const store = new HostStore(':memory:')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-plans-'))
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const fake = fakeArchd()
  const remote = new RemoteCommands(new ConversationService(store), new AuditLog(dir), principal => (principal.kind === 'device' ? grants : undefined), { archd: fake.archd })
  return { remote, ...fake }
}

test('a phone lists the plans waiting for it and reads one as its changes', async t => {
  const { remote } = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'] })
  const listed = await remote.run(phone, 'r1', 'plans.list', {})
  assert.deepEqual(listed.result, [{ workspaceId: 'ws1', sheetId: 's1', name: 'Replay tool', pending: 4, updatedAt: 10 }])
  const opened = await remote.run(phone, 'r2', 'plan.open', { workspaceId: 'ws1', sheetId: 's1' })
  assert.equal(opened.result.purpose, 'Replay recorded runs')
  assert.deepEqual(opened.result.items.map(item => [item.key, item.title, item.detail ?? '']), [
    ['planned:p1', 'Add replay.ts', 'File, in Runtime'],
    ['move:e1', 'Move UI into Runtime', 'From the top level'],
    ['rename:e2', 'Rename UI', 'to Console'],
    ['edge:g1', 'replay.ts calls UI', ''],
  ])
  assert.equal(opened.result.items[0].note, 'Reads a recording')
  // Another project's plan is not this phone's.
  assert.equal((await remote.run(phone, 'r3', 'plan.open', { workspaceId: 'ws2', sheetId: 's1' })).ok, false)
})

test('deciding a plan needs the approve grant, the revision reviewed, and sends the reason to the agent', async t => {
  const reader = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'], approve: false })
  assert.equal((await reader.remote.run(phone, 'r1', 'plan.decide', { workspaceId: 'ws1', sheetId: 's1', revision: 4, keys: ['planned:p1'], decision: 'approved' })).ok, false)

  const { remote, calls, layer } = setup(t, { ...DEFAULT_GRANTS, projects: ['ws1'], approve: true })
  assert.equal((await remote.run(phone, 'r2', 'plan.decide', { workspaceId: 'ws1', sheetId: 's1', revision: 3, keys: ['planned:p1'], decision: 'approved' })).error.code, 'conflict')
  const decided = await remote.run(phone, 'r3', 'plan.decide', { workspaceId: 'ws1', sheetId: 's1', revision: 4, keys: ['planned:p1', 'edge:g1', 'move:e1'], decision: 'rejected', reason: 'Keep the UI where it is' })
  assert.equal(decided.ok, true, JSON.stringify(decided))
  const review = calls.find(call => call[0] === '/api/sheets/s1/review')
  assert.deepEqual(review[2], { workspaceId: 'ws1', revision: 4, choices: [{ kind: 'addition', id: 'p1' }, { kind: 'relationship', id: 'g1' }], decision: 'rejected', reason: 'Keep the UI where it is' })
  assert.equal(layer.elements[0].approvalStatus, 'rejected')
  assert.deepEqual(decided.result.items.map(item => item.key), ['rename:e2'])
  // A change already decided is refused, not decided twice.
  assert.equal((await remote.run(phone, 'r4', 'plan.decide', { workspaceId: 'ws1', sheetId: 's1', revision: decided.result.revision, keys: ['planned:p1'], decision: 'approved' })).error.code, 'conflict')
})
