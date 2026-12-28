import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { startHarness, harnessFetch as fetch } from './mcpHarness.mjs'

// Each branch has its own map (DECISIONS 2026-11-24): an agent working in a
// worktree reads and edits its branch's map through the same tools, and the
// map the Floor shows (main's) does not change until the code merges.

function write(root, relPath, body) {
  const path = join(root, relPath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim()

async function until(description, check, timeout = 20000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`)
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

test('an agent in a worktree edits its own branch\'s map, and merging the code brings it in', { timeout: 120000 }, async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'ambio-mcp-maps-'))
  const worktreeParent = mkdtempSync(join(tmpdir(), 'ambio-mcp-maps-wt-'))
  write(projectDir, 'src/api/api.ts', "import { store } from '../storage/store'\nexport const api = () => store()\n")
  write(projectDir, 'src/api/routes.ts', "import { api } from './api'\nexport const routes = [api]\n")
  write(projectDir, 'src/storage/store.ts', 'export const store = () => 1\n')
  write(projectDir, 'src/storage/pool.ts', "import { store } from './store'\nexport const pool = [store]\n")
  write(projectDir, 'src/email/email.ts', 'export const send = () => 2\n')
  write(projectDir, 'src/email/templates.ts', "import { send } from './email'\nexport const welcome = () => send()\n")
  git(projectDir, 'init', '-b', 'main')
  git(projectDir, 'config', 'user.email', 'ambio-test@example.com')
  git(projectDir, 'config', 'user.name', 'Ambio Test')
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-m', 'base')
  const agentDir = join(worktreeParent, 'agent')
  git(projectDir, 'worktree', 'add', '-b', 'agent/rename', agentDir)

  const harness = await startHarness({ projectDir, minFiles: 6 })
  try {
    const { apiBase, workspaceId } = harness
    const query = async (sql, params = [], cwd) => (await fetch(`${apiBase}/api/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, sql, params, ...(cwd ? { cwd } : {}) }),
    })).json()
    await until('branch maps for both checkouts', async () => {
      const view = await (await fetch(`${apiBase}/api/branch-maps?workspace=${workspaceId}`)).json()
      return view.enabled && view.live === 'main' && view.branches.some(branch => branch.branch === 'agent/rename')
    })
    // A system on main, before the agent works.
    const files = await query("SELECT id FROM files WHERE rel_path LIKE '%store.ts' OR rel_path LIKE '%pool.ts'")
    const created = await (await fetch(`${apiBase}/api/architecture/edits`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, actor: { kind: 'human' }, edits: [{ op: 'create', name: 'Storage', fileIds: files.map(file => file.id) }] }),
    })).json()
    const storage = created.changes[0].systemId
    assert.ok(storage, JSON.stringify(created))

    // The agent works in its worktree, on its own branch.
    const agent = await harness.createClient({ AMBIO_WORKSPACE_ID: workspaceId }, agentDir)
    try {
      const renamed = await agent.callTool('edit_systems', { op: 'update', systemId: 'Storage', name: 'Persistence' })
      assert.equal(renamed.isError, false, renamed.text)
      const theirs = await agent.callTool('get_architecture', { scope: 'overview' })
      assert.equal(theirs.isError, false, theirs.text)
      assert.match(theirs.text, /Persistence/)
      assert.doesNotMatch(theirs.text, /\bStorage\b/)
    } finally { agent.close() }

    // Main's map, the one on the Floor, is unchanged.
    const ours = await harness.client.callTool('get_architecture', { scope: 'overview' })
    assert.match(ours.text, /\bStorage\b/)
    assert.doesNotMatch(ours.text, /Persistence/)
    assert.equal((await query('SELECT name FROM systems WHERE id = ?', [storage]))[0].name, 'Storage')
    assert.equal((await query('SELECT name FROM systems WHERE id = ?', [storage], agentDir))[0].name, 'Persistence')

    // Another agent's map is read by its branch's name, from anywhere in the
    // project, and says whose it is. Nothing falls back to another map.
    const read = (client, args) => client.callTool('get_architecture', args)
    const named = await read(harness.client, { branch: 'agent/rename' })
    assert.equal(named.isError, false, named.text)
    assert.match(named.text, /^Branch agent\/rename's map:/)
    assert.match(named.text, /Persistence/)
    assert.doesNotMatch(named.text, /\bStorage\b/)
    const opened = await read(harness.client, { scope: 'system', path: 'Persistence', branch: 'agent/rename' })
    assert.equal(opened.isError, false, opened.text)
    assert.match(opened.text, /Links come from the code of main/)
    assert.match((await read(harness.client, { scope: 'find', query: 'pool', branch: 'agent/rename' })).text, /Persistence/)
    const bin = await read(harness.client, { scope: 'unclassified', branch: 'agent/rename' })
    assert.equal(bin.payload.branch, 'agent/rename')
    const crossed = await read(harness.client, { scope: 'cross_dependencies', branch: 'main' })
    assert.equal(crossed.isError, false, crossed.text)
    assert.doesNotMatch(crossed.text, /Links come from/)
    const other = await harness.createClient({ AMBIO_WORKSPACE_ID: workspaceId }, agentDir)
    try {
      assert.match((await read(other, { branch: 'main' })).text, /\bStorage\b/)
      assert.match((await read(other, {})).text, /Persistence/)
    } finally { other.close() }
    const missing = await read(harness.client, { branch: 'agent/gone' })
    assert.equal(missing.isError, true)
    assert.match(missing.payload.error, /no open checkout is on branch "agent\/gone".*agent\/rename, main/)
    const listed = await read(harness.client, { scope: 'branches' })
    assert.ok(listed.payload.branches.every(branch => branch.folder), listed.text)
    assert.equal((await query('SELECT name FROM systems WHERE id = ?', [storage]))[0].name, 'Storage')

    // Both sides place the same two files, differently: only someone who knows can say which is right.
    const placed = async (path, cwd) => (await query("SELECT s.name FROM files f LEFT JOIN systems s ON s.id = f.system_id WHERE f.rel_path LIKE ?", [`%${path}`], cwd))[0]?.name
    const placer = await harness.createClient({ AMBIO_WORKSPACE_ID: workspaceId }, agentDir)
    try {
      const api = await placer.callTool('edit_systems', { op: 'create', name: 'Api', filePaths: ['src/api/api.ts', 'src/api/routes.ts'] })
      assert.equal(api.isError, false, api.text)
    } finally { placer.close() }
    assert.equal((await harness.client.callTool('edit_systems', { op: 'assign', systemId: 'Storage', filePaths: ['src/api/api.ts', 'src/api/routes.ts'] })).isError, false)

    // The branch's code merges into main: its map comes with it.
    write(agentDir, 'src/storage/store.ts', 'export const store = () => 2\n')
    git(agentDir, 'commit', '-qam', 'agent work')
    git(projectDir, 'merge', '-q', '--no-edit', 'agent/rename')
    await until('the merged map on main', async () => (await query('SELECT name FROM systems WHERE id = ?', [storage]))[0]?.name === 'Persistence', 40000)
    const history = await (await fetch(`${apiBase}/api/architecture/changes?workspace=${workspaceId}`)).json()
    assert.ok(JSON.stringify(history).includes('Persistence'), 'the merged rename is in the history agents read')

    // An agent sees what the merge left, keeps a branch's side of one, and settles the other by placing it.
    const waiting = async () => (await read(harness.client, { scope: 'branches' })).payload.mapClashes ?? []
    assert.deepEqual((await waiting()).map(clash => clash.file).sort(), ['src/api/api.ts', 'src/api/routes.ts'])
    const vague = await harness.client.callTool('edit_systems', { op: 'settle' })
    assert.equal(vague.isError, true)
    assert.match(vague.text, /main or agent\/rename/)
    const settled = await harness.client.callTool('edit_systems', { op: 'settle', branch: 'agent/rename', filePaths: ['src/api/api.ts'] })
    assert.equal(settled.isError, false, settled.text)
    assert.equal(await placed('src/api/api.ts'), 'Api')
    assert.deepEqual((await waiting()).map(clash => clash.file), ['src/api/routes.ts'])
    assert.equal((await harness.client.callTool('edit_systems', { op: 'assign', systemId: 'Persistence', filePaths: ['src/api/routes.ts'] })).isError, false)
    assert.deepEqual(await waiting(), [])
  } finally {
    await harness.stop()
    for (const dir of [projectDir, worktreeParent]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
