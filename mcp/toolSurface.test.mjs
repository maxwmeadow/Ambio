import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { AGENT_IN_APP_GUIDE } from '../src/shared/agentWorkflow.ts'

/**
 * Guards the size of the advertised tool surface.
 *
 * Two budgets (DECISIONS 2026-12-23), because clients differ: some send only the
 * guide and each tool's name until a tool is opened, others send every schema
 * with every request. Ambio previously advertised 59 tools costing ~9,600
 * tokens. These tests exist so that cost cannot creep back without someone
 * deciding to raise a limit on purpose. `mcp/e2e/toolCost.manual.mjs` measures
 * what the installed clients really count.
 */

// Normalized on read: git checks this file out with CRLF on Windows, and a
// regex anchored to "\n" silently matches nothing rather than failing loudly.
const source = readFileSync(new URL('./ambio-mcp.ts', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

function sliceBetween(start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end)
  assert.ok(from >= 0 && to > from, `could not locate ${start}`)
  return source.slice(from, to)
}

const coreBlock = sliceBetween('const CORE_TOOLS = [', 'const MAPPING_EDIT_SYSTEMS = {')

function toolNames(block) {
  return [...block.matchAll(/^    name: '([^']+)',$/gm)].map(m => m[1])
}

test('the advertised surface stays small', () => {
  const core = toolNames(coreBlock)
  assert.ok(core.length <= 15, `core surface grew to ${core.length}: ${core.join(', ')}`)
})

// Source characters per token, set from Claude Code's own count of these tools
// and the guide on 2026-12-23 (3,616 and 631 tokens).
const CHARS_PER_TOKEN = 3.1
const teamBlock = sliceBetween('const TEAM_TOOL = {', '// Every session Ambio runs can find')
const sessionsBlock = sliceBetween('const SESSIONS_TOOL = {', 'const conversationCall = ')

test('every tool loaded together stays within budget', () => {
  // What a client that defers nothing pays, for a team's lead, who is offered
  // the most. Raise it only for a new capability, never for wording.
  const tokens = Math.round((coreBlock.length + teamBlock.length + sessionsBlock.length) / CHARS_PER_TOKEN)
  assert.ok(tokens < 6000, `the tools are ~${tokens} tokens together, budget is 6,000`)
})

test('what a session starts with stays within budget', () => {
  // What a client that defers tools pays: the guide, and about 17 tokens to name each tool.
  const names = [coreBlock, teamBlock, sessionsBlock].flatMap(block => [...block.matchAll(/^ {2,4}name: '([^']+)',$/gm)])
  assert.ok(names.length >= 9, `expected every tool's name, found ${names.length}`)
  const tokens = Math.round(AGENT_IN_APP_GUIDE.length / CHARS_PER_TOKEN) + names.length * 17
  assert.ok(tokens < 1000, `the guide and tool names are ~${tokens} tokens, budget is 1,000`)
})

test('only the core tools are advertised; there is no debug profile', () => {
  assert.doesNotMatch(source, /AMBIO_MCP_PROFILE|debug_runtime/)
  // Claude's permission prompts go through the Agent SDK, not an MCP tool.
  assert.doesNotMatch(source, /approve_action|AMBIO_RUN_MESSAGE_ID/)
})

test('no legacy tool name leaks back into the listing', () => {
  // These were merged away. Re-advertising one means the merge was undone.
  const merged = [
    'get_systems_overview', 'get_system_files', 'get_neighbors', 'get_family',
    'get_node', 'get_raw_files', 'get_unclassified_files', 'get_systems_with_files',
    'get_cross_system_dependencies', 'get_infra_for_files', 'list_infra',
    'list_infra_services', 'get_architecture_changes',
    'create_system', 'update_system', 'delete_system', 'assign_files_to_system',
    'merge_systems', 'update_systems_bulk',
    'create_infra_node', 'update_infra_node', 'delete_infra_node', 'connect_infra',
    'list_sheets', 'get_sheet', 'create_sheet', 'add_to_sheet', 'annotate_sheet',
    'get_symbols_for_files', 'get_function_body',
    'get_call_graph', 'get_call_graph_for_files',
    'get_canvas_updates', 'await_canvas', 'get_build_spec', 'get_plan_status',
    'note_work', 'finish_work',
    'watch_function', 'inject_value', 'launch_target',
    'start_investigation', 'annotate_investigation',
  ]
  const advertised = new Set(toolNames(coreBlock))
  for (const name of merged) {
    assert.equal(advertised.has(name), false, `"${name}" was merged away but is advertised again`)
  }
})

test('every legacy handler survives as an adapter', () => {
  // Consolidation must not remove capability. The handlers stay; only the
  // advertisement shrinks, so an existing agent config keeps working.
  const handlers = [...source.matchAll(/^      case '([^']+)':/gm)].map(m => m[1])
  assert.ok(handlers.length >= 55, `only ${handlers.length} handlers remain; capability was lost`)
  for (const name of ['create_system', 'get_neighbors', 'inject_value', 'note_work']) {
    assert.ok(handlers.includes(name), `legacy handler "${name}" was deleted rather than kept`)
  }
})

test('descriptions stay short enough to be worth their tokens', () => {
  // Tool-level descriptions only, at four-space indentation - the nested
  // descriptions on schema properties are not what dominates the listing.
  const descriptions = [...coreBlock.matchAll(/\n {4}description: (['"])(.*?)\1,\n/gs)]
    .map(m => m[2])
  assert.ok(descriptions.length >= 5, `expected one per core tool, found ${descriptions.length}`)
  const longest = Math.max(...descriptions.map(d => d.length))
  // edit_systems is deliberately the longest: agents keeping the map true is
  // the product, so that tool reads as a first-class instruction rather than
  // a label. Everything else earns its length.
  assert.ok(longest < 460, `longest description is ${longest} chars; keep them tight`)
})

test('docs/MCP_SURFACE.md lists the real core tools and their ops', () => {
  const doc = readFileSync(new URL('../docs/MCP_SURFACE.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const table = doc.slice(doc.indexOf('## Core profile'), doc.indexOf('## Not tools'))
  const rows = new Map([...table.matchAll(/^\| `([a-z_]+)` \| (.*) \|$/gm)].map(m => [m[1], m[2]]))
  const core = toolNames(coreBlock)
  assert.deepEqual([...rows.keys()].sort(), [...core].sort(), 'the Core table and CORE_TOOLS disagree')
  assert.match(table, new RegExp(`## Core profile - ${core.length} tools`))
  for (const name of core) {
    const start = coreBlock.indexOf(`    name: '${name}',`)
    const next = coreBlock.indexOf("\n    name: '", start + 1)
    const block = coreBlock.slice(start, next < 0 ? undefined : next)
    const ops = block.match(/op: \{ type: 'string', enum: \[([^\]]*)\]/)
    if (!ops) continue
    const real = [...ops[1].matchAll(/'([^']+)'/g)].map(m => m[1]).sort()
    const documented = rows.get(name).split(/,\s*/).map(op => op.replace(/ - .*$/, '').trim()).sort()
    assert.deepEqual(documented, real, `${name}: documented ops differ from the schema`)
  }
})

test('the team and sessions tools are offered only to those who can use them', () => {
  // Each is listed only with its endpoint, and never during mapping.
  assert.match(source, /mappingAttemptId \? CORE_TOOLS[\s\S]*?: \[\.\.\.CORE_TOOLS, \.\.\.\(TEAM_URL && TEAM_TOKEN \? \[TEAM_TOOL\] : \[\]\), \.\.\.\(SESSIONS_URL && SESSIONS_TOKEN \? \[SESSIONS_TOOL, SCREEN_TOOL\] : \[\]\)\]/)
  // Its calls never carry the daemon's token: the module's fetch adds it.
  const call = sliceBetween('async function endpointCall(', 'server.setRequestHandler(ListToolsRequestSchema')
  assert.match(call, /globalThis\.fetch\(/)
  assert.doesNotMatch(call, /[^.]\bfetch\(/)
})
