import assert from 'node:assert/strict'
import test from 'node:test'
import { startHarness, harnessFetch as fetch } from './mcpHarness.mjs'

// An agent proposing a split could only draw empty top-level boxes, could not
// read symbols by path, and was told a parent system held no files because they
// all sat in its sub-systems. These are the reads and draws a proposal needs.
test('a proposal is drawn inside its parent, owns the files it takes over, and reads the map it builds on', { timeout: 90000 }, async () => {
  const harness = await startHarness()
  try {
    const { client, workspaceId, apiBase } = harness
    const file = path => harness.snapshot.files.find(candidate => candidate.relPath === path)
    const created = async (name, parentId) => {
      const result = await client.callTool('edit_systems', { op: 'create', name, description: name, ...(parentId ? { parentId } : {}) })
      assert.equal(result.isError, false, result.text)
      return result.payload?.systemId ?? result.payload?.id
    }
    const storage = await created('Storage')
    const records = await created('Records', storage)
    const assigned = await client.callTool('edit_systems', { op: 'assign', systemId: records, fileIds: [file('storage/record.py').id, file('storage/task_store.py').id] })
    assert.equal(assigned.isError, false, assigned.text)

    // The parent's files live in its sub-system: it is not empty.
    const outline = await client.callTool('get_architecture', {})
    assert.match(outline.text, /\nStorage \(2 files\)\n  Records \(2 files\)\n    storage\/record\.py\n    storage\/task_store\.py/, outline.text)
    const detail = await client.callTool('get_architecture', { scope: 'system', path: 'Storage' })
    assert.match(detail.text, /^Storage \(2 files\)\n(?:.*\n)*Systems: Records \(2 files\)/, detail.text)
    const owners = await client.callTool('get_architecture', { scope: 'find', files: ['storage/task_store.py'] })
    assert.equal(owners.text, 'storage/task_store.py: Storage > Records')
    // The map names systems by path, so editing it takes the same path.
    const described = await client.callTool('edit_systems', { op: 'update', systemId: 'Storage > Records', description: 'Task and record storage' })
    assert.equal(described.isError, false, described.text)
    assert.match((await client.callTool('get_architecture', { scope: 'system', path: 'Storage > Records' })).text, /^Storage > Records \(2 files\)\nTask and record storage/)

    const sheet = await client.callTool('edit_sheet', { op: 'create', name: 'Split records', purpose: 'Task storage gets its own boundary', members: [storage] })
    const sheetId = sheet.payload.created.id
    // A new system inside Storage that takes over task_store.py.
    const tasks = await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'Task Records', kind: 'system', parent: 'Storage', owns: ['storage/task_store.py'] })
    assert.equal(tasks.isError, false, tasks.text)
    assert.equal(tasks.payload.parentSystemId, storage)
    assert.deepEqual(tasks.payload.owns, ['storage/task_store.py'])
    // A planned parent works by name too, and a file is no parent.
    const nested = await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'Task Index', kind: 'system', parent: 'Task Records' })
    assert.equal(nested.payload.parentSystemId, `planned:${tasks.payload.id}`)
    const fileParent = await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'Nowhere', kind: 'system', parent: 'storage/record.py' })
    assert.equal(fileParent.isError, true)
    // Drawn again, a waiting item changes instead of standing there twice, and the agent can take it back.
    const again = await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'task index', kind: 'system', parent: 'Task Records', notes: 'Finds a task by name' })
    assert.equal(again.payload.id, nested.payload.id, again.text)
    const takenBack = await client.callTool('edit_sheet', { op: 'remove', sheet: sheetId, members: ['Task Index'] })
    assert.deepEqual(takenBack.payload.takenOffSheet, ['task index'], takenBack.text)
    // An existing node changes boundary; moving a system inside itself is refused.
    const moved = await client.callTool('edit_sheet', { op: 'move', sheet: sheetId, members: ['storage/index.py'], target: 'Task Records' })
    assert.equal(moved.isError, false, moved.text)
    const cycle = await client.callTool('edit_sheet', { op: 'move', sheet: sheetId, members: [storage], target: 'Records' })
    assert.equal(cycle.isError, true)
    assert.match(cycle.text, /inside itself/)

    // The sheet carries the moves: each file once, under its new parent, with
    // no layout pinning it anywhere - the canvas places it inside its parent.
    const stored = await (await fetch(`${apiBase}/api/sheets/${sheetId}?workspace=${workspaceId}`)).json()
    const element = path => stored.elements.filter(candidate => candidate.fileId === file(path).id)
    assert.equal(element('storage/task_store.py').length, 1)
    assert.equal(element('storage/task_store.py')[0].parentSystemId, `planned:${tasks.payload.id}`)
    assert.equal(element('storage/index.py')[0].parentSystemId, `planned:${tasks.payload.id}`)
    assert.ok(!stored.layouts.some(layout => layout.nodeId === file('storage/task_store.py').id))
    // compare reads the intended parent from the sheet.
    const compared = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    // An agent gets the differences by name, with the nodeId bind and apply_nesting take.
    assert.deepEqual(Object.keys(compared.payload).sort(), ['differences', 'equivalent', 'next', 'revision', 'token'])
    assert.match(compared.payload.next, /edit_sheet approve/)
    const taskStore = compared.payload.differences.find(difference => difference.nodeId === file('storage/task_store.py').id && difference.kind === 'parent')
    assert.equal(taskStore?.name, 'storage/task_store.py', compared.text)
    assert.equal(taskStore.expected, 'planned Task Records')

    // An agent's moves and relationships wait for the human, like its planned nodes.
    assert.equal(element('storage/index.py')[0].approvalStatus, 'pending')
    const related = await client.callTool('edit_sheet', { op: 'connect', sheet: sheetId, from: tasks.payload.id, to: records, kind: 'DEPENDS_ON' })
    assert.equal(related.isError, false, related.text)
    assert.equal(related.payload.approvalStatus, 'pending')
    const waiting = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    const approvals = waiting.payload.differences.filter(difference => difference.kind === 'approval').map(difference => difference.detail)
    assert.ok(approvals.includes('Proposed move still needs user approval'))
    assert.ok(approvals.includes('Proposed relationship still needs user approval'))
    // The human decides through the API: confirm the task store move and the
    // planned system, reject moving index.py, which goes back where it was.
    const post = (path, body) => fetch(`${apiBase}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, ...body }) })
    for (const [path, decision] of [
      [`/api/sheets/${sheetId}/elements/${element('storage/task_store.py')[0].id}/approval`, 'approved'],
      [`/api/sheets/${sheetId}/elements/${element('storage/index.py')[0].id}/approval`, 'rejected'],
      [`/api/sheets/${sheetId}/planned-edges/${related.payload.id}/approval`, 'rejected'],
      [`/api/planned/${tasks.payload.id}/approval`, 'approved'],
    ]) {
      const response = await post(path, { decision })
      assert.ok(response.ok, await response.text())
    }
    const decided = await (await fetch(`${apiBase}/api/sheets/${sheetId}?workspace=${workspaceId}`)).json()
    const index = decided.elements.find(candidate => candidate.fileId === file('storage/index.py').id)
    assert.equal(index.approvalStatus, 'rejected')
    // Rejecting the proposal restores the current live membership.
    const current = (await (await fetch(`${apiBase}/api/snapshot/${workspaceId}`)).json()).files.find(candidate => candidate.relPath === 'storage/index.py')
    assert.equal(index.parentSystemId, current.systemId ?? null)
    // A system can be proposed under a new name; a file cannot (its name is its path).
    const renamed = await client.callTool('edit_sheet', { op: 'rename', sheet: sheetId, members: ['Records'], name: 'Record Store' })
    assert.equal(renamed.isError, false, renamed.text)
    assert.deepEqual([renamed.payload.proposedName, renamed.payload.status], ['Record Store', 'pending'])
    const fileRename = await client.callTool('edit_sheet', { op: 'rename', sheet: sheetId, members: ['storage/record.py'], name: 'x.py' })
    assert.equal(fileRename.isError, true)
    const pendingRename = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    assert.ok(pendingRename.payload.differences.some(difference => difference.detail === 'Proposed rename still needs user approval'))
    const recordsElement = (await (await fetch(`${apiBase}/api/sheets/${sheetId}?workspace=${workspaceId}`)).json()).elements.find(candidate => candidate.systemId === records)
    const confirmRename = await post(`/api/sheets/${sheetId}/elements/${recordsElement.id}/rename-approval`, { decision: 'approved' })
    assert.ok(confirmRename.ok, await confirmRename.text())
    // Confirmed, it is work: compare wants the map renamed, and the builder is told.
    const toRename = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    assert.ok(toRename.payload.differences.some(difference => difference.kind === 'rename' && difference.expected === 'Record Store'))

    // Only what was confirmed reaches the builder: the move, not the rejected relationship.
    const spec = await client.callTool('edit_sheet', { op: 'get', sheet: sheetId })
    const specText = spec.text
    assert.match(specText, /storage\/task_store\.py into planned Task Records; approved/)
    assert.match(specText, /Storage > Records to "Record Store"; approved/)
    assert.match(specText, /storage\/index\.py into .*; rejected/)
    assert.match(specText, /planned Task Records uses .*; rejected/)
  } finally { await harness.stop() }
})
