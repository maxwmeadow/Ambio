import assert from 'node:assert/strict'
import test from 'node:test'
import { coveredLegacyTools, routeTool } from './toolRouting.ts'

test('an unconsolidated name falls through untouched', () => {
  assert.equal(routeTool('search_symbols', { query: 'x' }), null)
  assert.equal(routeTool('plan_element', {}), null)
})

test('one architecture question reaches every graph read', () => {
  const cases = {
    overview: 'get_systems_overview',
    unclassified: 'get_unclassified_files',
    system_files: 'get_system_files',
    systems: 'get_systems_with_files',
    files: 'get_raw_files',
    node: 'get_node',
    neighbors: 'get_neighbors',
    family: 'get_family',
    cross_dependencies: 'map_cross',
    outline: 'map_outline',
    overview: 'map_outline',
    find: 'map_find',
    system: 'map_system',
    dependency_graph: 'get_call_graph',
    infra: 'list_infra',
    infra_for_files: 'get_infra_for_files',
    infra_catalog: 'list_infra_services',
    changes: 'get_architecture_changes',
  }
  for (const [scope, tool] of Object.entries(cases)) {
    assert.equal(routeTool('get_architecture', { scope }).tool, tool, scope)
  }
})

test('one id is spread onto whatever the legacy read calls it', () => {
  // The agent should not have to know that one endpoint says systemId and
  // another says id for the same thing.
  const system = routeTool('get_architecture', { scope: 'system_files', id: 's1' })
  assert.equal(system.args.systemId, 's1')

  // Another branch's map is read where there is one, and never ignored elsewhere.
  assert.equal(routeTool('get_architecture', { branch: 'agent/one' }).args.branch, 'agent/one')
  assert.throws(() => routeTool('get_architecture', { scope: 'infra', branch: 'agent/one' }), /branch works with outline/)
  assert.throws(() => routeTool('get_architecture', { scope: 'branches', branch: 'agent/one' }), /pass it as id/)
  assert.throws(() => routeTool('get_architecture', { branch: '' }), /name of a branch/)

  const node = routeTool('get_architecture', { scope: 'node', id: 'n1' })
  assert.equal(node.args.id, 'n1')

  const files = routeTool('get_architecture', { scope: 'infra_for_files', ids: ['f1'] })
  assert.deepEqual(files.args.fileIds, ['f1'])

  const family = routeTool('get_architecture', { scope: 'family', id: 's1', depth: 2 })
  assert.equal(family.args.descendantDepth, 2)
})

test('the map is read by path, word or file', () => {
  assert.equal(routeTool('get_architecture', {}).tool, 'map_outline')
  assert.deepEqual(routeTool('get_architecture', { scope: 'system', path: 'API > Billing' }).args, { path: 'API > Billing' })
  assert.deepEqual(routeTool('get_architecture', { scope: 'find', files: ['a.ts'] }).args, { files: ['a.ts'] })
})

test('undefined arguments never reach a legacy handler', () => {
  const routed = routeTool('get_architecture', { scope: 'overview' })
  assert.deepEqual(Object.keys(routed.args), [], 'no undefined keys leak through')
})

test('an unknown scope fails loudly and lists the valid ones', () => {
  assert.throws(
    () => routeTool('get_architecture', { scope: 'nonsense' }),
    /unknown op "nonsense".*overview/s,
  )
})

test('architecture curation reaches every write, because agents own the map', () => {
  const cases = {
    create: 'create_system',
    update: 'update_system',
    delete: 'delete_system',
    assign: 'assign_files_to_system',
    merge: 'merge_systems',
    bulk: 'update_systems_bulk',
  }
  for (const [op, tool] of Object.entries(cases)) {
    assert.equal(routeTool('edit_systems', { op }).tool, tool, op)
  }
})

test('chunked proposal operations reach their durable session handlers', () => {
  const operations = {
    begin_session: 'begin_architecture_proposal_draft',
    add_chunk: 'add_architecture_proposal_draft_chunk',
    commit_session: 'commit_architecture_proposal_draft',
    abort_session: 'abort_architecture_proposal_draft',
    session_status: 'get_architecture_proposal_draft',
  }
  for (const [op, tool] of Object.entries(operations)) {
    assert.equal(routeTool('edit_systems', { op }).tool, tool, op)
  }
})

test('short draft operation aliases reach the same handlers', () => {
  const aliases = {
    begin: 'begin_session',
    chunk: 'add_chunk',
    commit: 'commit_session',
    abort: 'abort_session',
    status: 'session_status',
  }
  for (const [alias, canonical] of Object.entries(aliases)) {
    assert.equal(
      routeTool('edit_systems', { op: alias }).tool,
      routeTool('edit_systems', { op: canonical }).tool,
      alias,
    )
  }
})

test('the op discriminator is stripped before the legacy handler sees it', () => {
  const routed = routeTool('edit_systems', { op: 'create', name: 'Storage', parentId: 'p1' })
  assert.deepEqual(routed.args, { name: 'Storage', parentId: 'p1' })
  assert.equal('op' in routed.args, false)
})

test('infra and sheet ops route the same way', () => {
  assert.equal(routeTool('edit_infra', { op: 'connect' }).tool, 'connect_infra')
  assert.equal(routeTool('edit_sheet', { op: 'note', body: 'x' }).tool, 'annotate_sheet')
  assert.equal(routeTool('edit_sheet', { op: 'note', noteId: 'n1', body: 'y', revision: 2 }).tool, 'edit_note')
  assert.equal(routeTool('edit_sheet', { op: 'note', noteId: 'n1', revision: 2 }).tool, 'delete_note')
  const drawn = routeTool('edit_sheet', { op: 'draw', sheet: 's', name: 'Queue', kind: 'class', classMembers: [{ signature: 'push()' }] })
  assert.deepEqual(drawn, { tool: 'plan_element', args: { sheet: 's', name: 'Queue', kind: 'class', members: [{ signature: 'push()' }] } })
  assert.equal(routeTool('edit_sheet', { op: 'resolve', sheet: 's' }).tool, 'resolve_sheet')
  for (const op of ['annotate', 'export', 'restore']) assert.throws(() => routeTool('edit_sheet', { op }), /unknown op/, op)
  assert.throws(() => routeTool('edit_infra', { op: 'explode' }), /unknown op/)
})

test('symbols and bodies are one question with a detail flag', () => {
  assert.equal(
    routeTool('get_symbols', { fileIds: ['f1'] }).tool,
    'get_symbols_for_files',
  )
  const body = routeTool('get_symbols', { file: 'a.py', symbol: 'run' })
  assert.equal(body.tool, 'get_function_body')
  assert.deepEqual(body.args, { file: 'a.py', symbol: 'run' })
})

test('tracing picks the endpoint that matches what was asked', () => {
  assert.equal(routeTool('trace_calls', { from: 'a', to: 'b' }).tool, 'get_call_path')
  const graph = routeTool('trace_calls', { fileIds: ['f1'], direction: 'out', depth: 2 })
  assert.equal(graph.tool, 'get_call_graph_for_files')
  assert.equal(graph.args.depth, 2)
})

test('an empty fileIds list is not a call-graph request', () => {
  assert.equal(routeTool('trace_calls', { from: 'a', to: 'b', fileIds: [] }).tool, 'get_call_path')
})

test('the retired inbox is not a consolidated tool any more (DECISIONS 2026-11-16)', () => {
  assert.equal(routeTool('get_inbox', { messageId: 'work-order-1' }), null)
})

test('a build plan is fetched by id or by sheet', () => {
  assert.equal(routeTool('get_build_plan', { id: 'p1' }).tool, 'get_plan_status')
  assert.equal(routeTool('get_build_plan', { sheet: 'Auth' }).tool, 'get_build_spec')
})

test('a mapping note is an edit_systems op; agents no longer declare work', () => {
  const note = routeTool('edit_systems', { op: 'note', note: 'Shared Types is a guess' })
  assert.equal(note.tool, 'note_work')
  assert.equal(note.args.note, 'Shared Types is a guess')
  // Ambio opens a session for every turn, so there is nothing to route.
  assert.equal(routeTool('update_work', { note: 'x' }), null)
})

test('investigation ops route; debug_runtime is gone', () => {
  assert.equal(routeTool('debug_runtime', { op: 'watch' }), null)
  assert.equal(routeTool('investigation', { op: 'note', text: 'hm' }).tool, 'annotate_investigation')
})

test('every legacy tool a consolidated tool claims actually exists', async () => {
  const { readFileSync } = await import('node:fs')
  // Normalized: git checks this out with CRLF on Windows, and a line-anchored
  // regex would then match nothing and pass vacuously.
  const source = readFileSync(new URL('./ambio-mcp.ts', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
  const implemented = new Set([...source.matchAll(/^      case '([^']+)':/gm)].map(m => m[1]))
  for (const tool of coveredLegacyTools()) {
    assert.ok(implemented.has(tool), `routing targets "${tool}" but no handler implements it`)
  }
})
