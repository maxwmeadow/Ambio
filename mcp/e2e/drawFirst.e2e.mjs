import assert from 'node:assert/strict'
import test from 'node:test'
import { startHarness } from './mcpHarness.mjs'

test('draw-first guidance reaches every MCP client and a real sheet keeps proposals pending', { timeout: 90000 }, async () => {
  const harness = await startHarness()
  try {
    const { client } = harness
    assert.match(harness.initialization.instructions, /Keep the map matching the code/)
    assert.match(harness.initialization.instructions, /Small or contained changes do not need a sheet/)
    const files = harness.snapshot.files
    const contextFile = files.find(file => file.relPath === 'api/handlers.py')
    const created = await client.callTool('edit_sheet', { op: 'create', name: 'CSV export boundary', purpose: 'API calls a new export service', members: [contextFile.id] })
    assert.equal(created.isError, false, created.text)
    const sheetId = created.payload.created.id
    const proposal = await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'CSV Export', kind: 'system', notes: 'Owns export formatting, called by the API' })
    assert.equal(proposal.isError, false, proposal.text)
    assert.equal(proposal.payload.approvalStatus, 'pending')
    assert.match(proposal.payload.instruction, /record with edit_sheet approve/)
    const plannedId = proposal.payload.id
    const connection = { op: 'connect', sheet: sheetId, from: contextFile.id, to: plannedId, kind: 'DEPENDS_ON', body: 'API delegates export formatting' }
    const drawn = await client.callTool('edit_sheet', connection)
    assert.equal(drawn.isError, false, drawn.text)
    assert.equal(drawn.payload.srcLive, contextFile.id)
    assert.equal(drawn.payload.dstPlanned, plannedId)
    const retry = await client.callTool('edit_sheet', connection)
    assert.equal(retry.isError, false, retry.text)
    assert.equal(retry.payload.id, drawn.payload.id, 'a retry must not duplicate the relationship')
    const read = await client.callTool('edit_sheet', { op: 'get', sheet: sheetId })
    assert.equal(read.isError, false, read.text)
    // Only what the sheet changes, by name, each with its approval.
    assert.match(read.text, /Planned:\n  system "CSV Export" in the top level; waiting for approval, not built yet/)
    assert.match(read.text, /Connections:\n  .+ uses planned CSV Export: API delegates export formatting; waiting for approval/)
    assert.doesNotMatch(read.text, /positionX|"x":/, 'no coordinates')
    const before = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    assert.equal(before.payload.equivalent, false)
    assert.ok(before.payload.differences.some(difference => difference.kind === 'approval'))
    const annotation = await client.callTool('edit_sheet', { op: 'note', sheet: sheetId, body: 'Keep HTTP in API; move export formatting into CSV Export. Await review.' })
    assert.equal(annotation.isError, false, annotation.text)
    for (const args of [
      { ...connection, to: contextFile.id },
      { ...connection, from: 'foreign-or-missing-node' },
      { ...connection, kind: 'invalid kind' },
    ]) {
      const refused = await client.callTool('edit_sheet', args)
      assert.equal(refused.isError, true, `invalid relationship accepted: ${JSON.stringify(args)}`)
    }
    const other = await client.callTool('edit_sheet', { op: 'create', name: 'Unrelated plan', members: [contextFile.id] })
    const offSheet = await client.callTool('edit_sheet', { ...connection, sheet: other.payload.created.id })
    assert.equal(offSheet.isError, true)
    assert.match(offSheet.text, /not on this sheet/)
    // The person's yes in the conversation is recorded with their words; without them nothing is approved.
    const silent = await client.callTool('edit_sheet', { op: 'approve', sheet: sheetId })
    assert.equal(silent.isError, true)
    assert.match(silent.text, /said/)
    const decision = await client.callTool('edit_sheet', { op: 'approve', sheet: sheetId, said: 'Yeah, I love all of this. Go ahead and do all of it.' })
    assert.equal(decision.isError, false, decision.text)
    assert.deepEqual(decision.payload.approved, ['CSV Export'])
    assert.equal(decision.payload.connections, 1)
    const approved = await client.callTool('edit_sheet', { op: 'get', sheet: sheetId })
    assert.match(approved.text, /system "CSV Export" in the top level; approved, not built yet/)
    assert.match(approved.text, /Notes \(noteId: body\):\n  \S+ \(agent\): Keep HTTP in API/)
    // A planned item is connected by its name.
    const byName = await client.callTool('edit_sheet', { ...connection, from: 'CSV Export', to: contextFile.relPath, kind: 'CALLS' })
    assert.equal(byName.isError, false, byName.text)
    assert.equal(byName.payload.srcPlanned, plannedId)
    const after = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
    assert.ok(after.payload.differences.some(difference => difference.kind === 'relationship'))
    assert.equal(after.payload.equivalent, false, 'approval is not proof of implementation')
  } finally { await harness.stop() }
})
