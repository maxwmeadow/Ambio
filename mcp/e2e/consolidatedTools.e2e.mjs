import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
    ['hotspots', { limit: 5 }],
    ['cross_dependencies', { limit: 5 }],
    ['node', { id: fileId }],
    ['neighbors', { id: fileId, depth: 1 }],
    ['infra_for_files', { ids: [fileId] }],
  ]
  if (systemId) {
    scopes.push(['system_files', { id: systemId }])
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

  const renamed = await client.callTool('edit_systems', {
    op: 'update', systemId, name: 'HarnessRenamed',
  })
  assert.equal(renamed.isError, false, renamed.text)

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

  // The agent does the work: the file moves on disk.
  const claimed = await client.callTool('get_inbox', { messageId: id, expectedWorkspaceId: harness.workspaceId })
  assert.equal(claimed.isError, false, claimed.text)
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

  const answer = await client.callTool('reply_to_canvas', {
    messageHandle: claimed.payload.messages[0].messageHandle, body: 'Moved routes.py into storage/.',
  })
  assert.equal(answer.isError, false, answer.text)
  assert.equal(answer.payload?.message?.codeChecks?.[0]?.state, 'agrees', answer.text)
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

  // An agent can propose taking code away; nothing is deleted, and compare
  // reports the removal as open work until the code is gone.
  const removed = await client.callTool('edit_sheet', { op: 'remove', sheet: 'HarnessSheet', members: ['api/serializers.py'] })
  assert.equal(removed.isError, false, removed.text)
  const compared = await client.callTool('edit_sheet', { op: 'compare', sheet: 'HarnessSheet' })
  assert.ok(compared.payload?.differences?.some(difference => difference.kind === 'removal'), compared.text)
  const restored = await client.callTool('edit_sheet', { op: 'restore', sheet: 'HarnessSheet', members: ['api/serializers.py'] })
  assert.equal(restored.isError, false, restored.text)
})

test('an agent drafts a sheet from a Markdown spec and reads it back', async () => {
  const spec = '# Harness spec\n\nQueue the exports.\n\n## Add\n- service `Export Queue` at `api/export_queue.py` - batches exports\n\n## Remove\n- file `api/serializers.py`\n'
  const imported = await client.callTool('edit_sheet', { op: 'import', body: spec })
  assert.equal(imported.isError, false, imported.text)
  assert.equal(imported.payload?.sheet?.name, 'Harness spec', imported.text)
  assert.deepEqual(imported.payload?.warnings, [], imported.text)
  const exported = await client.callTool('edit_sheet', { op: 'export', sheet: 'Harness spec' })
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
  const refused = await client.callTool('edit_sheet',{op:'resolve',sheet:sheetId,revision,token})
  assert.equal(refused.isError,true,'must not archive unfinished structure')
  const applied = await client.callTool('edit_sheet',{op:'apply_nesting',sheet:sheetId,nodeId:'sheet-child',revision,token})
  assert.equal(applied.isError,false,applied.text)
  const matched = await client.callTool('edit_sheet',{op:'compare',sheet:sheetId})
  assert.equal(matched.payload.equivalent,true,matched.text)
  const resolution = {op:'resolve',sheet:sheetId,revision:matched.payload.revision,token:matched.payload.token}
  for(let i=0;i<2;i++) {
    const result = await client.callTool('edit_sheet',resolution)
    assert.equal(result.isError,false,result.text)
    assert.ok(result.payload.resolvedAt)
  }
  const active = await client.callTool('edit_sheet',{op:'list'})
  assert.equal(active.payload.some(sheet => sheet.id===sheetId),false)
  const history = await client.callTool('edit_sheet',{op:'list',includeResolved:true})
  assert.ok(history.payload.find(sheet => sheet.id===sheetId)?.resolvedAt)
  const reopened = await client.callTool('edit_sheet',{op:'reopen',sheet:sheetId,revision:matched.payload.revision})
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
  const catalog = await client.callTool('get_architecture', { scope: 'infra_catalog' })
  assert.equal(catalog.isError, false, catalog.text)
  const services = Array.isArray(catalog.payload)
    ? catalog.payload
    : catalog.payload?.services ?? []
  assert.ok(services.length > 0, `registry returned no services: ${catalog.text}`)
  const service = services[0]

  const created = await client.callTool('edit_infra', {
    op: 'create',
    name: 'HarnessInfra',
    service: service.id ?? service.service ?? service.name,
    category: service.category,
  })
  assert.equal(created.isError, false, created.text)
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
  const result = await client.callTool('get_architecture', { scope: 'infra' })
  assert.equal(result.isError, false, result.text)
  assert.match(result.text, /database.migrations \(staging\): Indexes are created at startup \[planned by/)
})

test('the work session lifecycle runs through two tools', async () => {
  const started = await client.callTool('start_work', {
    goal: 'Exercise the consolidated surface', agent: 'harness',
  })
  assert.equal(started.isError, false, started.text)
  assert.equal(started.payload.rootId, harness.snapshot.files[0].rootId)

  const noted = await client.callTool('update_work', { note: 'halfway through' })
  assert.equal(noted.isError, false, noted.text)

  const finished = await client.callTool('update_work', {
    done: true, summary: 'surface verified end to end',
  })
  assert.equal(finished.isError, false, finished.text)
})

test('the inbox answers without blocking', async () => {
  const result = await client.callTool('get_inbox', {})
  assert.equal(result.isError, false, result.text)
})

test('an addressed canvas request requires its explicit work-order ID', async () => {
  const id = 'addressed-e2e'
  const post = (path, data) => fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const sent = await post('send', { id, workspaceId: harness.workspaceId, note: 'Handle only this task', deliveryMode: 'addressed' })
  assert.equal(sent.status, 200, await sent.text())
  const verified = await client.callTool('get_inbox', { verifyOnly: true, expectedWorkspaceId: harness.workspaceId })
  assert.equal(verified.isError, false, verified.text)
  assert.equal(verified.payload.inboxReady, true)
  assert.equal(verified.payload.workspace.workspaceId, harness.workspaceId)
  const presence = await fetch(`${harness.apiBase}/api/agent/presence?workspace=${encodeURIComponent(harness.workspaceId)}`)
  assert.ok((await presence.json()).connections.some(connection => connection.lastToolAt > 0), 'host tool call must verify its live connection')
  const untouched = await fetch(`${harness.apiBase}/api/canvas/history?workspace=${encodeURIComponent(harness.workspaceId)}`)
  assert.equal((await untouched.json()).messages.find(message => message.id === id).status, 'queued', 'connection check must not claim work')
  const wrongCheck = await client.callTool('get_inbox', { verifyOnly: true, expectedWorkspaceId: 'wrong-project' })
  assert.equal(wrongCheck.isError, true)
  const unsafeCheck = await client.callTool('get_inbox', { verifyOnly: true, expectedWorkspaceId: harness.workspaceId, messageId: id })
  assert.equal(unsafeCheck.isError, true)
  const unspecific = await client.callTool('get_inbox', {})
  assert.equal(unspecific.isError, false, unspecific.text)
  assert.equal(unspecific.payload.messages.length, 0, 'an unspecific inbox check must not claim addressed work')
  const wrongWorkspace = await client.callTool('get_inbox', { messageId: id, expectedWorkspaceId: 'wrong-project' })
  assert.equal(wrongWorkspace.isError, true)
  assert.match(wrongWorkspace.text, /bound to workspace/)
  const specific = await client.callTool('get_inbox', { messageId: id, expectedWorkspaceId: harness.workspaceId })
  assert.equal(specific.isError, false, specific.text)
  assert.equal(specific.payload.messages[0].id, id)
  const competitor = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'another-chat', agent: 'Claude Code', messageId: id })
  assert.equal(competitor.status, 409, await competitor.text())
  const answer = await client.callTool('reply_to_canvas', { messageHandle: specific.payload.messages[0].messageHandle, body: 'This work order is complete.' })
  assert.equal(answer.isError, false, answer.text)
})

test('two addressed requests keep separate work sessions on one MCP connector', async () => {
  const ids = ['parallel-chat-a', 'parallel-chat-b']
  const post = (path, data) => fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const sessions = []
  for (const id of ids) {
    const sent = await post('send', { id, workspaceId: harness.workspaceId, note: `Handle ${id}`, deliveryMode: 'addressed' })
    assert.equal(sent.status, 200, await sent.text())
    const claimed = await client.callTool('get_inbox', { messageId: id, expectedWorkspaceId: harness.workspaceId })
    assert.equal(claimed.isError, false, claimed.text)
    const started = await client.callTool('start_work', { goal: `Work on ${id}`, agent: 'codex', messageHandle: claimed.payload.messages[0].messageHandle })
    assert.equal(started.isError, false, started.text)
    assert.equal(started.payload.messageId, id)
    assert.equal(started.payload.sessionId, started.payload.id)
    sessions.push(started.payload.sessionId)
  }
  const ambiguous = await client.callTool('update_work', { note: 'Which chat?' })
  assert.equal(ambiguous.isError, true)
  assert.match(ambiguous.text, /Several work sessions/)
  for (let i = 0; i < ids.length; i++) {
    const noted = await client.callTool('update_work', { sessionId: sessions[i], note: `Progress for ${ids[i]}` })
    assert.equal(noted.isError, false, noted.text)
  }
  const historyResponse = await fetch(`${harness.apiBase}/api/canvas/history?workspace=${encodeURIComponent(harness.workspaceId)}`)
  assert.equal(historyResponse.status, 200)
  const history = await historyResponse.json()
  for (let i = 0; i < ids.length; i++) {
    const message = history.messages.find(item => item.id === ids[i])
    assert.equal(message.sessions.length, 1)
    assert.equal(message.sessions[0].id, sessions[i])
    assert.equal(message.sessions[0].notes[0].text, `Progress for ${ids[i]}`)
    const finished = await client.callTool('update_work', { sessionId: sessions[i], done: true, summary: `Done ${ids[i]}` })
    assert.equal(finished.isError, false, finished.text)
  }
})

test('a conversation reaches the agent with its earlier turns, and a watching session picks up the next one', async () => {
  const send = body => fetch(`${harness.apiBase}/api/canvas/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: harness.workspaceId, ...body }),
  })
  const asked = await send({ id: 'chat-1', deliveryMode: 'addressed', mode: 'ask', note: 'Where is the task store?' })
  assert.equal(asked.status, 200, await asked.text())
  const first = await client.callTool('get_inbox', { messageId: 'chat-1', expectedWorkspaceId: harness.workspaceId })
  assert.equal(first.isError, false, first.text)
  assert.equal(first.payload.messages[0].mode, 'ask')
  assert.equal(first.payload.messages[0].conversation, undefined, 'the first turn has nothing before it')
  const answered = await client.callTool('reply_to_canvas', { messageHandle: first.payload.messages[0].messageHandle, body: 'In storage/task_store.py.' })
  assert.equal(answered.isError, false, answered.text)

  // The user tells this session to watch. It waits, and Ambio can see that.
  const watching = client.callTool('get_inbox', { watch: true })
  let seen = false
  for (let attempt = 0; attempt < 40 && !seen; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    const presence = await (await fetch(`${harness.apiBase}/api/agent/presence?workspace=${encodeURIComponent(harness.workspaceId)}`)).json()
    seen = (presence.connections ?? []).some(connection => (connection.watchingUntil ?? 0) > Date.now())
  }
  assert.ok(seen, 'Ambio never saw the session watching')

  // The next turn of the same conversation is left open for it.
  const proposed = await send({ id: 'chat-2', deliveryMode: 'open', threadId: 'chat-1', mode: 'propose', note: 'Propose giving it its own system.' })
  assert.equal(proposed.status, 200, await proposed.text())
  const picked = await watching
  assert.equal(picked.isError, false, picked.text)
  const turn = picked.payload.messages[0]
  assert.equal(turn?.id, 'chat-2', picked.text)
  assert.equal(turn.mode, 'propose')
  assert.equal(turn.threadId, 'chat-1')
  assert.deepEqual(turn.conversation.map(earlier => [earlier.mode, earlier.request, earlier.reply]), [['ask', 'Where is the task store?', 'In storage/task_store.py.']])
  assert.match(picked.payload.note, /conversation/)
  const drawn = await client.callTool('reply_to_canvas', { messageHandle: turn.messageHandle, body: 'Drawn on a sheet for you to confirm.' })
  assert.equal(drawn.isError, false, drawn.text)

  // A turn cannot be attached to a conversation that does not exist.
  const stray = await send({ id: 'chat-stray', deliveryMode: 'addressed', threadId: 'no-such-conversation', note: 'Hello?' })
  assert.notEqual(stray.status, 200)
})

test('the loop prompts are advertised and filled in', async () => {
  const listed = await client.request('prompts/list', {})
  const names = listed.result.prompts.map(prompt => prompt.name)
  for (const name of ['review-canvas', 'name-architecture', 'propose', 'implement', 'review']) assert.ok(names.includes(name), names.join(', '))
  const prompt = await client.request('prompts/get', { name: 'implement', arguments: { sheet: 'Payment flow' } })
  assert.match(prompt.result.messages[0].content.text, /get_build_plan with sheet "Payment flow"/)
})

test('canvas instruction survives retries, prompt previews and desktop project switches', async () => {
  const file = harness.snapshot.files[0]
  // The file, and lines of it attached from the editor.
  const body = { id: 'inbox-e2e', workspaceId: harness.workspaceId, note: 'Explain this file', selection: JSON.stringify([`ambio://file/${file.id}?label=Original%20file`, `ambio://file/${file.id}?label=Original%20file%3A2-4&lines=2-4`]) }
  const post = (path, data) => fetch(`${harness.apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  for (let i = 0; i < 2; i++) {
    const sent = await post('send', body)
    assert.equal(sent.status, 200, await sent.text())
  }
  // Retrieving an MCP prompt must not claim the queued instruction.
  await client.request('prompts/get', { name: 'review-canvas' })
  const received = await client.callTool('get_inbox')
  assert.equal(received.isError, false, received.text)
  assert.equal(received.payload.messages.length, 1)
  const message = received.payload.messages[0]
  assert.equal(message.targets[0].id, file.id)
  assert.equal(message.targets[0].lines, undefined)
  assert.deepEqual({ ...message.targets[1], reference: undefined }, { reference: undefined, type: 'file', id: file.id, label: 'Original file:2-4', lines: '2-4' })
  assert.equal(message.leaseToken, undefined)
  const again = await client.callTool('get_inbox')
  assert.equal(again.payload.messages[0].messageHandle, message.messageHandle)
  const competitor = await post('claim', { workspaceId: harness.workspaceId, connectionId: 'competitor', agent: 'Other' })
  assert.deepEqual((await competitor.json()).messages, [])
  const context = await client.callTool('get_inbox', { messageHandle: message.messageHandle, contextOffset: 0 })
  assert.equal(context.isError, false, context.text)
  assert.equal(context.payload.nextOffset, -1)
  const previous = readFileSync(harness.activeProjectPath, 'utf8')
  try {
    writeFileSync(harness.activeProjectPath, JSON.stringify({ workspaceId: 'unrelated-project' }))
    const answer = { messageHandle: message.messageHandle, body: 'This file is responsible for storage.' }
    for (let i = 0; i < 2; i++) {
      const reply = await client.callTool('reply_to_canvas', answer)
      assert.equal(reply.isError, false, reply.text)
      assert.equal(reply.payload.message.workspaceId, harness.workspaceId)
    }
    const changed = await client.callTool('reply_to_canvas', { ...answer, body: 'Different answer' })
    assert.equal(changed.isError, true)
    const history = await fetch(`${harness.apiBase}/api/canvas/history?workspace=${harness.workspaceId}`)
    const messages = (await history.json()).messages
    assert.equal(messages.filter(item => item.id === body.id).length, 1)
    assert.equal(messages.find(item => item.id === body.id).reply.body, answer.body)
  } finally { writeFileSync(harness.activeProjectPath, previous) }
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
