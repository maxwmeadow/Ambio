import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { startHarness, harnessFetch as fetch } from './mcpHarness.mjs'

/**
 * Proves the consolidated tool surface actually works end to end.
 *
 * The routing unit tests assert the table maps the right names. They cannot
 * catch the failure that matters: a consolidated tool handing a legacy handler
 * an argument under a name it does not read. That produces a passing table and
 * a tool that silently returns nothing.
 *
 * So every scope and every op is executed against a real archd here.
 */

let harness
let client

test.before(async () => {
  harness = await startHarness()
  client = harness.client
}, { timeout: 90000 })

test.after(() => harness?.stop())

test('the advertised surface is the consolidated one', async () => {
  const response = await client.request('tools/list', {})
  const names = response.result.tools.map(tool => tool.name)

  assert.ok(names.length <= 15, `advertised ${names.length} tools: ${names.join(', ')}`)
  assert.ok(names.includes('get_architecture'))
  assert.ok(names.includes('edit_systems'))
  assert.equal(names.includes('get_neighbors'), false, 'a merged tool is advertised again')
  assert.equal(names.includes('debug_runtime'), false, 'debug profile leaked into the default')
  // Agents are given their request and Ambio records the answer (DECISIONS 2026-11-16).
  for (const retired of ['get_inbox', 'reply_to_canvas']) assert.equal(names.includes(retired), false, `${retired} is advertised`)
})

test('a legacy name still executes even though it is not advertised', async () => {
  // Existing agent configurations must keep working through the migration.
  const result = await client.callTool('get_systems_overview', {})
  assert.equal(result.isError, false, result.text)
})

test('every architecture scope returns without error', async () => {
  const files = harness.snapshot.files ?? []
  const systems = harness.snapshot.systems ?? []
  const fileId = files[0]?.id
  const systemId = systems[0]?.id ?? files[0]?.systemId

  const scopes = [
    ['overview', {}],
    ['unclassified', {}],
    ['files', {}],
    ['dependency_graph', {}],
    ['infra', {}],
    ['infra_catalog', {}],
    ['outline', {}],
    ['find', { query: 'routes' }],
    ['find', { files: ['api/routes.py'] }],
    ['cross_dependencies', {}],
    ['node', { id: fileId }],
    ['neighbors', { id: fileId, depth: 1 }],
    ['infra_for_files', { ids: [fileId] }],
  ]
  if (systemId) {
    scopes.push(['system_files', { id: systemId }])
    scopes.push(['cross_dependencies', { path: systemId }])
    scopes.push(['system', { path: systemId }])
    scopes.push(['systems', { ids: [systemId] }])
    scopes.push(['family', { id: systemId, depth: 1 }])
  }

  for (const [scope, args] of scopes) {
    const result = await client.callTool('get_architecture', { scope, ...args })
    assert.equal(result.isError, false, `scope "${scope}" failed: ${result.text}`)
  }
})

test('an unknown scope fails loudly instead of returning nothing', async () => {
  const result = await client.callTool('get_architecture', { scope: 'nonsense' })
  assert.equal(result.isError, true)
  assert.match(result.text, /unknown op/)
})

test('symbols and function bodies both resolve', async () => {
  const files = harness.snapshot.files ?? []
  const target = files.find(file => file.relPath.endsWith('task_store.py')) ?? files[0]

  const symbols = await client.callTool('get_symbols', { fileIds: [target.id] })
  assert.equal(symbols.isError, false, symbols.text)

  const body = await client.callTool('get_symbols', { file: target.relPath, symbol: 'add' })
  assert.equal(body.isError, false, body.text)
})

test('search reaches the fixture', async () => {
  const result = await client.callTool('search_symbols', { query: 'TaskStore', limit: 5 })
  assert.equal(result.isError, false, result.text)
  assert.match(JSON.stringify(result.payload), /TaskStore/)
})

test('tracing works in both shapes', async () => {
  const files = harness.snapshot.files ?? []
  const caller = files.find(file => file.relPath.endsWith('index.py'))
  const callee = files.find(file => file.relPath.endsWith('task_store.py'))

  const graph = await client.callTool('trace_calls', {
    fileIds: [caller.id], direction: 'out', depth: 2,
  })
  assert.equal(graph.isError, false, graph.text)

  const path = await client.callTool('trace_calls', {
    from: caller.relPath, to: callee.relPath,
  })
  assert.equal(path.isError, false, path.text)
})

test('an agent can curate the architecture map', async () => {
  // This is the bidirectional thesis: the indexer gets most of the way, the
  // agent closes the gap. If these break, the product premise breaks.
  const created = await client.callTool('edit_systems', {
    op: 'create', name: 'HarnessSystem', description: 'created by the e2e harness',
  })
  assert.equal(created.isError, false, created.text)
  const systemId = created.payload?.systemId ?? created.payload?.id
  assert.ok(systemId, `create returned no id: ${created.text}`)

  // The files listed on create go into the system; one the map lacks is named.
  const known = harness.snapshot.files.find(file => !file.systemId)
  const filled = await client.callTool('edit_systems', { op: 'create', name: 'HarnessFilled', filePaths: [known.relPath, 'no/such/file.ts'] })
  assert.equal(filled.isError, false, filled.text)
  assert.deepEqual([filled.payload.assignedCount, filled.payload.notFound], [1, ['no/such/file.ts']], filled.text)
  const placed = await client.callTool('get_architecture', { scope: 'find', files: [known.relPath] })
  assert.match(placed.text, /HarnessFilled/)
  await client.callTool('edit_systems', { op: 'delete', systemId: filled.payload.systemId })

  const renamed = await client.callTool('edit_systems', {
    op: 'update', systemId, name: 'HarnessRenamed', color: '#3b6ea5',
  })
  assert.equal(renamed.isError, false, renamed.text)

  const readBack = await client.callTool('get_architecture', {
    scope: 'system', path: 'HarnessRenamed',
  })
  assert.equal(readBack.isError, false, readBack.text)
  assert.match(readBack.text, /Color: #3b6ea5/)

  const files = harness.snapshot.files ?? []
  const assigned = await client.callTool('edit_systems', {
    op: 'assign', systemId, fileIds: [files[0].id],
  })
  assert.equal(assigned.isError, false, assigned.text)

  const removed = await client.callTool('edit_systems', { op: 'delete', systemId })
  assert.equal(removed.isError, false, removed.text)

  // Every one of those edits is recorded and attributed to the agent, so the
  // human can review and undo it.
  const response = await fetch(`${harness.apiBase}/api/query`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: harness.workspaceId, sql: 'SELECT kind, actor FROM structural_events', params: [] }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  const kinds = (await response.json()).filter(event => event.actor === 'agent').map(event => event.kind)
  for (const kind of ['system.created', 'system.renamed', 'file.assigned', 'system.ungrouped']) {
    assert.ok(kinds.includes(kind), `${kind} was not recorded for the agent: ${kinds.join(', ')}`)
  }

  // An agent that puts a file where the code disagrees is told so.
  const storage = files.filter(file => file.relPath.startsWith('storage/')).map(file => file.id)
  const handler = files.find(file => file.relPath === 'api/handlers.py')
  const home = await client.callTool('edit_systems', { op: 'create', name: 'HarnessStorage' })
  const homeId = home.payload?.systemId
  await client.callTool('edit_systems', { op: 'assign', systemId: homeId, fileIds: storage })
  const misplaced = await client.callTool('edit_systems', { op: 'assign', systemId: homeId, fileIds: [handler.id] })
  assert.equal(misplaced.isError, false, misplaced.text)
  assert.ok(
    misplaced.payload?.codeDisagrees?.some(item => item.toFix.includes('storage/handlers.py')),
    `no code disagreement reported: ${misplaced.text}`,
  )

  // And any agent can read back what changed on the map.
  const changes = await client.callTool('get_architecture', { scope: 'changes' })
  assert.equal(changes.isError, false, changes.text)
  assert.ok(Array.isArray(changes.payload?.changes), changes.text)
  assert.ok(changes.payload.changes.some(change => change.kind === 'ungrouped'), changes.text)
})

test('making the code match the map is verified by Ambio, and the moved file keeps its place', async () => {
  const files = harness.snapshot.files ?? []
  const storage = files.filter(file => file.relPath.startsWith('storage/')).map(file => file.id)
  const routes = files.find(file => file.relPath === 'api/routes.py')
  const created = await client.callTool('edit_systems', { op: 'create', name: 'HarnessStore' })
  const systemId = created.payload?.systemId
  await client.callTool('edit_systems', { op: 'assign', systemId, fileIds: [...storage, routes.id] })

  // The human sends the order the notice offers; Ambio keeps the files to check.
  const id = 'make-code-match-e2e'
  const sent = await fetch(`${harness.apiBase}/api/canvas/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id, workspaceId: harness.workspaceId, deliveryMode: 'addressed',
      note: 'Move api/routes.py to storage/routes.py', codeFitFileIds: [routes.id],
    }),
  })
  assert.equal(sent.status, 200, await sent.text())
  const history = async () => {
    const response = await fetch(`${harness.apiBase}/api/canvas/history?workspace=${encodeURIComponent(harness.workspaceId)}`)
    return (await response.json()).messages.find(message => message.id === id)
  }
  assert.equal((await history()).codeChecks?.[0]?.state, 'disagrees')

  // Ambio holds the turn for the agent it runs, which does the work: the file moves on disk.
  const claimed = await (await fetch(`${harness.apiBase}/api/canvas/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: harness.workspaceId, connectionId: `ambio-run:codex:${id}`, agent: 'codex', messageId: id }) })).json()
  const leaseToken = claimed.messages[0].leaseToken
  assert.ok(leaseToken, JSON.stringify(claimed))
  mkdirSync(join(harness.projectDir, 'storage'), { recursive: true })
  renameSync(join(harness.projectDir, 'api', 'routes.py'), join(harness.projectDir, 'storage', 'routes.py'))

  let state
  for (let attempt = 0; attempt < 60 && state !== 'agrees'; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250))
    state = (await history()).codeChecks?.[0]?.state
  }
  assert.equal(state, 'agrees', `Ambio never saw the code agree: ${JSON.stringify((await history()).codeChecks)}`)

  const moved = await fetch(`${harness.apiBase}/api/query`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: harness.workspaceId, sql: 'SELECT id, system_id AS systemId FROM files WHERE rel_path = ?', params: ['storage/routes.py'] }),
  })
  const [row] = await moved.json()
  assert.deepEqual(row, { id: routes.id, systemId }, 'the moved file lost its identity or its system')

  // When the turn ends Ambio records what the agent last wrote as its answer.
  const answer = await fetch(`${harness.apiBase}/api/canvas/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: harness.workspaceId, msgId: id, leaseToken, body: 'Moved routes.py into storage/.' }) })
  const answered = await answer.json()
  assert.equal(answer.status, 200, JSON.stringify(answered))
  assert.equal(answered.message?.codeChecks?.[0]?.state, 'agrees', JSON.stringify(answered))
})

test('sheet ops route correctly', async () => {
  const listed = await client.callTool('edit_sheet', { op: 'list' })
  assert.equal(listed.isError, false, listed.text)

  const created = await client.callTool('edit_sheet', {
    op: 'create', name: 'HarnessSheet', purpose: 'e2e',
  })
  assert.equal(created.isError, false, created.text)

  const fetched = await client.callTool('edit_sheet', { op: 'get', sheet: 'HarnessSheet' })
  assert.equal(fetched.isError, false, fetched.text)
  assert.match(fetched.text, /^Sheet "HarnessSheet", revision \d+: e2e\nThe sheet changes nothing yet\./)

  // An agent can propose taking code away; nothing is deleted, and compare
  // reports the removal as open work until the code is gone.
  const removed = await client.callTool('edit_sheet', { op: 'remove', sheet: 'HarnessSheet', members: ['api/serializers.py'] })
  assert.equal(removed.isError, false, removed.text)
  const compared = await client.callTool('edit_sheet', { op: 'compare', sheet: 'HarnessSheet' })
  assert.ok(compared.payload?.differences?.some(difference => difference.kind === 'removal'), compared.text)
  const restored = await client.callTool('restore_sheet_removal', { sheet: 'HarnessSheet', members: ['api/serializers.py'] })
  assert.equal(restored.isError, false, restored.text)
})

test('an agent drafts a sheet from a Markdown spec and reads it back', async () => {
  const spec = '# Harness spec\n\nQueue the exports.\n\n## Add\n- service `Export Queue` at `api/export_queue.py` - batches exports\n\n## Remove\n- file `api/serializers.py`\n'
  const imported = await client.callTool('import_sheet_markdown', { body: spec })
  assert.equal(imported.isError, false, imported.text)
  assert.equal(imported.payload?.sheet?.name, 'Harness spec', imported.text)
  assert.deepEqual(imported.payload?.warnings, [], imported.text)
  const exported = await client.callTool('export_sheet_markdown', { sheet: 'Harness spec' })
  assert.equal(exported.isError, false, exported.text)
  assert.match(exported.text, /service `Export Queue` at `api\/export_queue.py` - batches exports/)
  assert.match(exported.text, /file `api\/serializers.py`/)
})

test('an agent finds a sheet, implements nesting, resolves it and restores it', async () => {
  const workspaceId = harness.workspaceId
  const post = async (path, body) => {
    const response = await fetch(`${harness.apiBase}${path}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ workspaceId, ...body }) })
    assert.equal(response.status,200,await response.clone().text())
    return response.json()
  }
  await post('/api/systems', { id:'sheet-parent',name:'Sheet parent',actor:{kind:'human'} })
  await post('/api/systems', { id:'sheet-child',name:'Sheet child',actor:{kind:'human'} })
  const created = await client.callTool('edit_sheet', {op:'create',name:'Checkout structural redesign',members:['sheet-child']})
  assert.equal(created.isError,false,created.text)
  const sheetId = created.payload.created.id
  await post(`/api/sheets/${sheetId}/layouts/batch`, {layouts:[{nodeId:'sheet-child',nodeType:'system',parentNodeId:'sheet-parent',parentNodeType:'system',positionX:900,positionY:800,width:400,height:300,scale:1}]})
  const comparison = await client.callTool('edit_sheet',{op:'compare',sheet:'Checkout structural'})
  assert.equal(comparison.isError,false,comparison.text)
  assert.equal(comparison.payload.equivalent,false)
  const {revision,token} = comparison.payload
  const refused = await client.callTool('resolve_sheet',{sheet:sheetId,revision,token})
  assert.equal(refused.isError,true,'must not archive unfinished structure')
  const early = await client.callTool('edit_sheet',{op:'resolve',sheet:sheetId})
  assert.equal(early.isError,true)
  assert.match(early.text,/Not finished/)
  const applied = await client.callTool('edit_sheet',{op:'apply_nesting',sheet:sheetId,nodeId:'sheet-child'})
  assert.equal(applied.isError,false,applied.text)
  assert.match(applied.payload.next,/edit_sheet resolve/)
  const matched = await client.callTool('edit_sheet',{op:'compare',sheet:sheetId})
  assert.equal(matched.payload.equivalent,true,matched.text)
  const resolution = {sheet:sheetId,revision:matched.payload.revision,token:matched.payload.token}
  for(let i=0;i<2;i++) {
    const result = await client.callTool('resolve_sheet',resolution)
    assert.equal(result.isError,false,result.text)
    assert.ok(result.payload.resolvedAt)
  }
  const active = await client.callTool('edit_sheet',{op:'list'})
  assert.equal(active.payload.some(sheet => sheet.id===sheetId),false)
  const history = await client.callTool('edit_sheet',{op:'list',includeResolved:true})
  assert.ok(history.payload.find(sheet => sheet.id===sheetId)?.resolvedAt)
  const reopened = await client.callTool('reopen_sheet',{sheet:sheetId,revision:matched.payload.revision})
  assert.equal(reopened.isError,false,reopened.text)
  assert.equal(reopened.payload.resolvedAt,undefined)
  await client.callTool('edit_sheet',{op:'create',name:'Checkout structural alternative'})
  const ambiguous = await client.callTool('edit_sheet',{op:'compare',sheet:'Checkout structural'})
  assert.equal(ambiguous.isError,true)
  assert.match(ambiguous.text,/Ambiguous sheet/)
})

test('infra catalog and creation route correctly', async () => {
  // The service must exist in the registry, so read the catalog rather than
  // guessing a name - guessing is what a real agent would get wrong too.
  const roles = await client.callTool('get_architecture', { scope: 'infra_catalog' })
  assert.equal(roles.isError, false, roles.text)
  assert.match(roles.text, /^database {2}\d+ services/m)
  assert.ok(roles.text.length < 4000, `the role list stays small: ${roles.text.length} chars`)

  const catalog = await client.callTool('get_architecture', { scope: 'infra_catalog', query: 'postgres' })
  assert.equal(catalog.isError, false, catalog.text)
  const service = catalog.text.split('\n').map(line => line.split(/\s+/)[0]).find(id => id.includes('/'))
  assert.ok(service, `no service matched: ${catalog.text}`)

  const created = await client.callTool('edit_infra', { op: 'create', name: 'HarnessInfra', service })
  assert.equal(created.isError, false, created.text)

  const unknown = await client.callTool('edit_infra', { op: 'create', name: 'Wrong', service: 'postgresql/postgress' })
  assert.equal(unknown.isError, true)
  assert.match(unknown.text, /Closest: postgresql\/postgres/)
})

test('agent setup plans are visible in infrastructure reads', async () => {
  const created = await client.callTool('edit_infra', { op: 'create', service: 'mongodb/mongodb', name: 'Application data' })
  assert.equal(created.isError, false, created.text)
  const id = created.payload.id
  const record = await client.callTool('edit_infra', { op: 'record', id })
  assert.equal(record.isError, false, record.text)
  const collections = record.payload.sections.find(section => section.kind === 'collection')
  assert.ok(collections?.fields.some(field => field.key === 'indexes'), 'a document database lists collections with their indexes')
  assert.ok(record.payload.fields.some(field => field.key === 'mongodb/mongodb.cluster'))
  const planned = await client.callTool('edit_infra', {
    op: 'contents', id, items: [{ kind: 'collection', name: 'orders', detail: { fields: ['customerId', 'total'], indexes: ['customerId'] } }],
  })
  assert.equal(planned.isError, false, planned.text)
  const filled = await client.callTool('edit_infra', { op: 'record', id })
  const orders = filled.payload.items.find(item => item.name === 'orders')
  assert.deepEqual(orders.detail.indexes, ['customerId'])
  assert.ok(orders.detail._by.indexes, 'the profile says who wrote an attribute')
  const edit = { field: 'database.migrations', environment: 'staging', revision: 0, value: 'Indexes are created at startup', state: 'planned' }
  const saved = await client.callTool('edit_infra', { op: 'record', id, items: [edit] })
  assert.equal(saved.isError, false, saved.text)
  assert.equal(saved.payload.entries[0].source, 'agent')
  const stale = await client.callTool('edit_infra', { op: 'record', id, items: [edit] })
  assert.equal(stale.isError, true)
  assert.match(stale.text, /record changed/)
  // The outline says a node has settings; opening it by name shows them.
  const outline = await client.callTool('get_architecture', { scope: 'infra' })
  assert.equal(outline.isError, false, outline.text)
  assert.match(outline.text, /  Application data \([^)]*mongodb[^)]*\): .*\d+ settings?/)
  assert.doesNotMatch(outline.text, /Indexes are created at startup/)
  const result = await client.callTool('get_architecture', { scope: 'infra', path: 'Application data' })
  assert.equal(result.isError, false, result.text)
  assert.match(result.text, /database.migrations \(staging\): Indexes are created at startup \[planned by/)
  // edit_infra takes the same name.
  assert.equal((await client.callTool('edit_infra', { op: 'record', id: 'Application data' })).isError, false)
})

test('agents do not declare their work: Ambio opens a session for every turn it runs', async () => {
  const listed = await client.request('tools/list', {})
  const names = listed.result.tools.map(tool => tool.name)
  for (const name of ['start_work', 'update_work']) {
    assert.ok(!names.includes(name), name)
    assert.equal((await client.callTool(name, { goal: 'x', note: 'x' })).isError, true, name)
  }
  // A note is kept only while mapping.
  const note = await client.callTool('edit_systems', { op: 'note', note: 'outside mapping' })
  assert.equal(note.isError, true)
  assert.match(note.text, /only while mapping/)
})

test('the retired inbox tools no longer run', async () => {
  for (const name of ['get_inbox', 'reply_to_canvas', 'get_canvas_updates', 'await_canvas']) {
    const result = await client.callTool(name, {})
    assert.equal(result.isError, true, `${name}: ${result.text}`)
  }
})

test('Ambio holds a turn for the agent it runs: one holder, a fenced answer, and a release when there is none', async () => {
  const id = 'held-e2e'
  const post = async (path, data) => {
    const response = await fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  const sent = await post('send', { id, workspaceId: harness.workspaceId, note: 'Handle only this task', deliveryMode: 'addressed' })
  assert.equal(sent.status, 200, JSON.stringify(sent.body))
  const held = await post('claim', { workspaceId: harness.workspaceId, connectionId: `ambio-run:claude-code:${id}`, agent: 'claude-code', messageId: id })
  assert.equal(held.status, 200, JSON.stringify(held.body))
  const token = held.body.messages[0].leaseToken
  // Renewing returns the same hold; nobody else can take it meanwhile.
  const renewed = await post('claim', { workspaceId: harness.workspaceId, connectionId: `ambio-run:claude-code:${id}`, agent: 'claude-code', messageId: id })
  assert.equal(renewed.body.messages[0].leaseToken, token)
  const competitor = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'another-run', agent: 'codex', messageId: id })
  assert.equal(competitor.status, 409, JSON.stringify(competitor.body))
  // The agent stopped without an answer: the hold is let go and the turn can be sent again at once.
  assert.equal((await post('release', { workspaceId: harness.workspaceId, msgId: id, leaseToken: 'not-the-token' })).status, 409)
  assert.equal((await post('release', { workspaceId: harness.workspaceId, msgId: id, leaseToken: token })).status, 200)
  const again = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'another-run', agent: 'codex', messageId: id })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  const answer = { workspaceId: harness.workspaceId, msgId: id, leaseToken: again.body.messages[0].leaseToken, body: 'This turn is answered.' }
  for (let i = 0; i < 2; i++) assert.equal((await post('reply', answer)).status, 200, 'an identical retry of the answer is safe')
  assert.equal((await post('reply', { ...answer, body: 'Different answer' })).status, 409)
  assert.equal((await post('reply', { ...answer, leaseToken: token })).status, 409, 'the released hold cannot answer')
})

test('a held turn carries the conversation so far and its sent context', async () => {
  const send = body => fetch(`${harness.apiBase}/api/canvas/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: harness.workspaceId, ...body }),
  })
  const post = async (path, data) => (await fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).json()
  assert.equal((await send({ id: 'chat-1', deliveryMode: 'addressed', note: 'Where is the task store?' })).status, 200)
  const first = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'ambio-run:codex:chat-1', agent: 'codex', messageId: 'chat-1' })
  assert.equal(first.messages[0].conversation, undefined, 'the first turn has nothing before it')
  await post('reply', { workspaceId: harness.workspaceId, msgId: 'chat-1', leaseToken: first.messages[0].leaseToken, body: 'In storage/task_store.py.' })

  assert.equal((await send({ id: 'chat-2', deliveryMode: 'addressed', threadId: 'chat-1', plan: true, note: 'Propose giving it its own system.' })).status, 200)
  const next = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'ambio-run:codex:chat-2', agent: 'codex', messageId: 'chat-2' })
  const turn = next.messages[0]
  assert.equal(turn.plan, true)
  assert.equal(turn.threadId, 'chat-1')
  assert.deepEqual(turn.conversation.map(earlier => [!!earlier.plan, earlier.request, earlier.reply]), [[false, 'Where is the task store?', 'In storage/task_store.py.']])
  const context = await post('context', { workspaceId: harness.workspaceId, msgId: 'chat-2', leaseToken: turn.leaseToken, offset: 0 })
  assert.equal(context.nextOffset, -1)

  // A turn cannot be attached to a conversation that does not exist.
  const stray = await send({ id: 'chat-stray', deliveryMode: 'addressed', threadId: 'no-such-conversation', note: 'Hello?' })
  assert.notEqual(stray.status, 200)
})

test('the loop prompts are advertised and filled in', async () => {
  const listed = await client.request('prompts/list', {})
  const names = listed.result.prompts.map(prompt => prompt.name)
  for (const name of ['name-architecture', 'propose', 'implement', 'review']) assert.ok(names.includes(name), names.join(', '))
  assert.equal(names.includes('review-canvas'), false, 'the inbox prompt is retired')
  const prompt = await client.request('prompts/get', { name: 'implement', arguments: { sheet: 'Payment flow' } })
  assert.match(prompt.result.messages[0].content.text, /edit_sheet op "get" with sheet "Payment flow"/)
})

test('a request sent twice is stored once', async () => {
  const file = harness.snapshot.files[0]
  const body = { id: 'retry-e2e', workspaceId: harness.workspaceId, note: 'Explain this file', selection: JSON.stringify([`ambio://file/${file.id}?label=Original%20file`]) }
  const post = (path, data) => fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  for (let i = 0; i < 2; i++) {
    const sent = await post('send', body)
    assert.equal(sent.status, 200, await sent.text())
  }
  const history = await fetch(`${harness.apiBase}/api/canvas/history?workspace=${harness.workspaceId}`)
  assert.equal((await history.json()).messages.filter(item => item.id === body.id).length, 1)
})

test('agent actions are logged with targets the canvas can light up', async () => {
  // The action log is what makes agent work visible. If a call does not land
  // here, the canvas cannot show it and the visual log stays empty.
  const files = harness.snapshot.files ?? []
  await client.callTool('get_architecture', { scope: 'node', id: files[0].id })

  // Logging is fire-and-forget on the MCP side.
  await new Promise(resolve => setTimeout(resolve, 600))

  const res = await fetch(
    `${harness.apiBase}/api/agent/actions?workspace=${harness.workspaceId}&limit=50`,
  )
  assert.ok(res.ok, `agent log fetch failed: ${res.status}`)
  const actions = await res.json()
  assert.ok(actions.length > 0, 'no agent actions were recorded')

  // Logged under the name the agent called, not the legacy name it routed to.
  const architecture = actions.find(action => action.tool === 'get_architecture')
  assert.ok(architecture, `expected a get_architecture entry, got: ${
    actions.map(a => a.tool).join(', ')}`)
  assert.equal(architecture.rootId, harness.snapshot.files[0].rootId)
  assert.equal(architecture.agent, 'ambio-harness')
  assert.equal(architecture.kind, 'read')
  assert.ok(
    architecture.targets.includes(files[0].id),
    'the read did not record the node it looked at',
  )

  const write = actions.find(action => action.kind === 'write')
  assert.ok(write, 'architecture curation was not logged as a write')
})

test('the running MCP process renews a harness-tagged presence lease', async () => {
  let presence
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const res = await fetch(
      `${harness.apiBase}/api/agent/presence?workspace=${harness.workspaceId}`,
    )
    assert.ok(res.ok, `agent presence fetch failed: ${res.status}`)
    presence = await res.json()
    if (presence.connected) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }

  assert.equal(presence?.connected, true)
  assert.ok(
    presence.connections.some(connection => connection.hostId === 'ambio-harness'),
    `missing tagged harness presence: ${JSON.stringify(presence)}`,
  )
})
