// Measures what the map and sheet reads cost an agent on a real codebase.
// Indexes this repository into an isolated archd (nothing of a real Ambio is
// read or written) and prints old and new sizes. Run by hand:
//   node mcp/e2e/measure.manual.mjs
import { fileURLToPath } from 'node:url'
import { startHarness, harnessFetch as fetch } from './mcpHarness.mjs'
import { sentSheetText } from '../../electron/directTurn.ts'

const projectDir = fileURLToPath(new URL('../..', import.meta.url))
const tokens = text => Math.round(text.length / 3.6)
const harness = await startHarness({ projectDir, minFiles: 300 })
try {
  const { client, apiBase, workspaceId } = harness
  const query = async (sql, params = []) => (await fetch(`${apiBase}/api/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, sql, params }) })).json()
  const deadline = Date.now() + 120_000
  for (;;) {
    const response = await fetch(`${apiBase}/api/snapshot/${workspaceId}`)
    if (!response.ok) throw new Error(await response.text())
    const indexing = response.headers.get('X-Ambio-Indexing') === 'true'
    await response.body?.cancel()
    if (!indexing) break
    if (Date.now() >= deadline) throw new Error('The benchmark project did not finish indexing')
    await new Promise(resolve => setTimeout(resolve, 2000))
  }

  // Set up an authored test map in the disposable database.
  const edit = async args => {
    const result = await client.callTool('edit_systems', args)
    if (result.isError) throw new Error(result.text)
    return result.payload
  }
  for (const [name, folder] of [['Application', 'electron'], ['Agent interface', 'mcp'], ['Canvas', 'src/renderer'], ['Indexer', 'archd-go']]) {
    const rows = await query(`SELECT f.id FROM files f JOIN roots r ON r.id=f.root_id
      WHERE r.workspace_id=? AND f.rel_path LIKE ? AND f.language NOT IN ('markdown','text')`, [workspaceId, `${folder}/%`])
    if (rows.length === 0) continue
    const { systemId } = await edit({ op: 'create', name })
    await edit({ op: 'assign', systemId, fileIds: rows.map(file => file.id) })
  }
  const [{ systems }] = await query('SELECT COUNT(*) AS systems FROM systems WHERE workspace_id = ?', [workspaceId])
  const [{ files }] = await query('SELECT COUNT(*) AS files FROM files f JOIN roots r ON r.id = f.root_id WHERE r.workspace_id = ?', [workspaceId])
  console.log(`Map: ${systems} systems, ${files} files`)

  const old = await client.callTool('get_systems_overview', {})
  const outline = await client.callTool('get_architecture', {})
  console.log(`overview, old: ~${tokens(JSON.stringify(old.payload, null, 2))} tokens (pretty-printed, as sent before)`)
  console.log(`outline, new: ~${tokens(outline.text)} tokens`)
  const top = (await query('SELECT id, name FROM systems WHERE workspace_id = ? AND parent_id IS NULL ORDER BY name', [workspaceId]))
  const detail = await client.callTool('get_architecture', { scope: 'system', path: top[0].name })
  console.log(`system "${top[0].name}", new: ~${tokens(detail.text)} tokens`)
  const crossOld = await client.callTool('get_cross_system_dependencies', {})
  const crossNew = await client.callTool('get_architecture', { scope: 'cross_dependencies' })
  console.log('cross_dependencies, old: ~' + tokens(crossOld.text) + ' tokens; new: ~' + tokens(crossNew.text) + ' tokens')
  const found = await client.callTool('get_architecture', { scope: 'find', files: ['mcp/ambio-mcp.ts', 'electron/main.ts'] })
  console.log(`find files, new: ~${tokens(found.text)} tokens\n${found.text}`)

  // A sheet cloned from the Floor: every top-level system on it, one change drawn.
  const sheet = await client.callTool('edit_sheet', { op: 'create', name: 'Floor copy', purpose: 'Clone of the Floor', members: top.map(system => system.id) })
  const sheetId = sheet.payload.created.id
  await client.callTool('edit_sheet', { op: 'draw', sheet: sheetId, name: 'Export Service', kind: 'system', notes: 'Writes CSV exports' })
  const at = path => fetch(`${apiBase}/api/sheets/${sheetId}${path}?workspace=${workspaceId}`).then(r => r.json())
  const [context, spec, notes] = await Promise.all([at('/context'), at('/buildspec'), fetch(`${apiBase}/api/annotations?workspace=${workspaceId}&sheet=${sheetId}`).then(r => r.json())])
  const before = JSON.stringify({ ...context, buildPlan: spec.buildSpec, notes }, null, 2)
  const after = await client.callTool('edit_sheet', { op: 'get', sheet: sheetId })
  console.log(`\nsheet with ${top.length} systems and one drawn change, old: ~${tokens(before)} tokens`)
  // What a request carrying this sheet put in the agent's prompt: the frozen context with its comparison, then the build plan.
  const sent = JSON.stringify({ ...context.context, comparisonAtSend: context.comparison }) + '\n' + spec.buildSpec
  console.log(`sent with a request, old: ~${tokens(sent)} tokens; new: ~${tokens(sentSheetText(sent))} tokens`)
  const compared = await client.callTool('edit_sheet', { op: 'compare', sheet: sheetId })
  console.log(`compare, old: ~${tokens(JSON.stringify(context.comparison, null, 2))} tokens; new: ~${tokens(compared.text)} tokens`)
  console.log(`sheet, new: ~${tokens(after.text)} tokens\n\n${outline.text.split('\n').slice(0, 25).join('\n')}\n…\n\n${after.text}`)
} finally { await harness.stop() }
