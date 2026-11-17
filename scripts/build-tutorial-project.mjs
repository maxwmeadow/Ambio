// Builds the map for the Getting Started tutorial project (Harbor) and exports
// it to resources/tutorial/harbor.ambiomap, which ships with Ambio and is
// installed on first launch (electron/tutorialProject.ts).
//
// The map is made the way a person and an agent would make it, through the
// real archd and the real MCP server: an agent maps the systems and a person
// approves them; a person draws two sheets and sends one; the agent builds it
// in an attributed work session, answers a question and proposes a third
// sheet; a person renames a system; the agent saves an investigation. So
// everything the tour shows is real Ambio data, not a mock-up.
//
// Run after a schema change (an older map still imports, but regenerate so it
// shows current features):  npm run build:archd && node scripts/build-tutorial-project.mjs
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startHarness, harnessFetch as fetch } from '../mcp/e2e/mcpHarness.mjs'
import { TUTORIAL_PROJECT_ID, TUTORIAL_SHEETS } from '../src/shared/tutorial.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE = join(ROOT, 'resources', 'tutorial', 'harbor')
const BEFORE = join(ROOT, 'scripts', 'tutorial', 'before')
const OUT = join(ROOT, 'resources', 'tutorial', 'harbor.ambiomap')
const AGENT = 'Claude Code'
/**
 * Where the map says Harbor lives. Installing relocates from here to the real
 * copy (archd db/relocate.go rewrites every path derived from the root), and
 * nothing about the machine that built the map ships with Ambio.
 */
const PLACEHOLDER_ROOT = '/harbor'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const step = text => console.log(`- ${text}`)

function filesUnder(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

async function must(promise, what) {
  const result = await promise
  if (result?.isError) throw new Error(`${what}: ${result.text}`)
  return result?.payload ?? result
}

async function api(apiBase, path, body, method = 'POST') {
  const response = await fetch(`${apiBase}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`)
  try { return JSON.parse(text) } catch { return text }
}

async function waitFor(what, check, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await sleep(250)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function main() {
  // Start from Harbor as it was before the agent built Loyalty.
  const projectDir = mkdtempSync(join(tmpdir(), 'ambio-tutorial-'))
  cpSync(SOURCE, projectDir, { recursive: true })
  rmSync(join(projectDir, 'src', 'loyalty'), { recursive: true, force: true })
  cpSync(BEFORE, projectDir, { recursive: true })
  const sourceFiles = filesUnder(projectDir).filter(file => file.endsWith('.ts')).length

  const harness = await startHarness({
    projectDir, workspaceId: TUTORIAL_PROJECT_ID, projectName: 'Harbor', minFiles: sourceFiles,
    // Attributed to a named agent, as a real Claude Code session would be.
    mcpLauncher: ({ command, args }) => ({ command, args: [...args, '--ambio-host=claude-code'] }),
  })
  const { client: agent, apiBase, workspaceId } = harness
  const snapshot = async () => api(apiBase, `/api/snapshot/${workspaceId}`, undefined, 'GET')
  const fileId = async rel => {
    const file = (await snapshot()).files.find(item => item.relPath === rel)
    if (!file) throw new Error(`no file ${rel}`)
    return file.id
  }

  try {
    // ── The agent maps Harbor; the person approves it ──────────────────────
    step('mapping the systems')
    const files = dir => readdirSync(join(projectDir, dir)).map(name => `${dir}/${name}`)
    const session = await must(agent.callTool('edit_systems', { op: 'begin_session', rationale: 'Map Harbor by responsibility' }), 'begin mapping')
    await must(agent.callTool('edit_systems', {
      op: 'add_chunk', sessionId: session.sessionId, chunkId: 'harbor',
      systems: [
        { systemKey: 'api', name: 'Api', description: 'Takes HTTP requests and checks who is asking', files: files('src/api') },
        { systemKey: 'commerce', name: 'Commerce', description: 'Everything about selling: the menu, orders and payment' },
        { systemKey: 'orders', name: 'Orders', parentKey: 'commerce', description: 'Builds carts, prices them and places orders', files: files('src/orders') },
        { systemKey: 'menu', name: 'Menu', parentKey: 'commerce', description: 'The catalogue of drinks and food', files: files('src/menu') },
        { systemKey: 'billing', name: 'Billing', parentKey: 'commerce', description: 'Charges cards through Stripe and writes receipts', files: files('src/billing') },
        { systemKey: 'storage', name: 'Storage', description: 'The only part that talks to Postgres and Redis', files: files('src/storage') },
        // Named "Notify" so the person can rename it (Review Changes shows that).
        { systemKey: 'notify', name: 'Notify', description: 'Sends email through SendGrid', files: files('src/notifications') },
        { systemKey: 'shared', name: 'Shared', description: 'Money, logging and configuration used everywhere', files: files('src/shared') },
      ],
    }), 'add mapping chunk')
    await must(agent.callTool('edit_systems', { op: 'commit_session', sessionId: session.sessionId }), 'commit mapping')

    const proposals = await api(apiBase, `/api/architecture-proposals?workspace=${workspaceId}`, undefined, 'GET')
    const head = Array.isArray(proposals) ? proposals[0] : (proposals.proposals?.[0] ?? proposals.proposal ?? proposals)
    let proposal = await api(apiBase, `/api/architecture-proposals/${head.id}?workspace=${workspaceId}`, undefined, 'GET')
    proposal = proposal.proposal ?? proposal
    for (const key of ['api', 'commerce', 'storage', 'notify', 'shared']) {
      const decided = await api(apiBase, `/api/architecture-proposals/${proposal.id}/systems/${key}/decision`,
        { workspaceId, revision: proposal.currentRevision, decision: 'approved' })
      proposal = { ...proposal, currentRevision: decided.currentRevision ?? decided.revision ?? decided.proposal?.currentRevision ?? proposal.currentRevision }
    }
    await api(apiBase, `/api/architecture-proposals/${proposal.id}/finalize`,
      { workspaceId, revision: proposal.currentRevision, decidedBy: 'user', establishDeltaBaseline: true })
    const systemNamed = async name => {
      const found = (await snapshot()).systems?.find(system => system.name === name)
      if (!found) throw new Error(`no system ${name}`)
      return found.id
    }
    await waitFor('systems on the Floor', async () => (await snapshot()).systems?.some(system => system.name === 'Orders'))

    // A note on the Floor, as an agent leaves for the person.
    step('leaving a note on the Floor')
    await must(agent.callTool('edit_sheet', {
      op: 'annotate', sheet: 'floor', positionX: 40, positionY: -160,
      body: '**Start here.** A request comes in through Api, Orders does the work, Storage keeps it. Zoom into Commerce to see inside it.',
    }), 'floor note')

    // ── The person draws Loyalty points and sends it ───────────────────────
    step('drawing and sending Loyalty points')
    const orders = await systemNamed('Orders')
    const commerce = await systemNamed('Commerce')
    const billing = await systemNamed('Billing')
    const loyaltySheet = await api(apiBase, '/api/sheets', {
      workspaceId, name: TUTORIAL_SHEETS.built, purpose: 'A point for every dollar; a free drink at 100', createdBy: 'user',
      elements: [{ systemId: orders }],
    })
    const loyaltySheetId = loyaltySheet.id ?? loyaltySheet.sheet?.id
    const planned = async (sheetId, node) => api(apiBase, `/api/sheets/${sheetId}/planned`, { workspaceId, createdBy: 'user', members: [], ...node })
    const loyalty = await planned(loyaltySheetId, { name: 'Loyalty', kind: 'system', shape: 'folder', parentSystemId: commerce })
    await planned(loyaltySheetId, { name: 'points.ts', kind: 'file', shape: 'box', parentSystemId: `planned:${loyalty.id}`, declaredPath: 'src/loyalty/points.ts' })
    await planned(loyaltySheetId, { name: 'rewards.ts', kind: 'file', shape: 'box', parentSystemId: `planned:${loyalty.id}`, declaredPath: 'src/loyalty/rewards.ts' })
    await api(apiBase, `/api/sheets/${loyaltySheetId}/planned-edges`, { workspaceId, srcLive: orders, dstPlanned: loyalty.id, kind: 'DEPENDS_ON', note: 'Orders awards points when an order is placed' })

    const buildId = crypto.randomUUID()
    await api(apiBase, '/api/canvas/send', {
      id: buildId, workspaceId, sheetId: loyaltySheetId, deliveryMode: 'addressed', mode: 'build', selection: '[]',
      note: 'Build the Loyalty points sheet: award a point per dollar when an order is placed, and tell us when a free drink is ready.',
    })

    // ── The agent builds it in an attributed work session ──────────────────
    step('the agent builds Loyalty')
    const claim = await must(agent.callTool('get_inbox', { messageId: buildId, expectedWorkspaceId: workspaceId }), 'claim build')
    const handle = claim.messageHandle ?? claim.messages?.[0]?.messageHandle ?? claim.message?.messageHandle
    const work = await must(agent.callTool('start_work', { goal: 'Build Loyalty points', agent: AGENT, messageHandle: handle }), 'start work')
    cpSync(join(SOURCE, 'src', 'loyalty'), join(projectDir, 'src', 'loyalty'), { recursive: true })
    cpSync(join(SOURCE, 'src', 'orders', 'orderService.ts'), join(projectDir, 'src', 'orders', 'orderService.ts'))
    // Planned files are realized by themselves once code exists at their path.
    const sheetLayer = () => api(apiBase, `/api/sheets/${loyaltySheetId}?workspace=${workspaceId}`, undefined, 'GET')
    await waitFor('Loyalty files realized', async () => {
      const files = (await sheetLayer()).planned.filter(node => node.kind === 'file')
      return files.length === 2 && files.every(node => node.status === 'realized')
    })
    await must(agent.callTool('update_work', { sessionId: work.sessionId, note: 'Added src/loyalty with points and rewards; Orders awards points after payment.' }), 'work note')
    // The agent gives the new files their system on the Floor, as the sheet drew it.
    const created = await must(agent.callTool('edit_systems', {
      op: 'create', name: 'Loyalty', parentId: commerce, description: 'Points for every order and the free drink they add up to',
    }), 'create Loyalty')
    const loyaltySystem = created.id ?? created.system?.id ?? created.systemId ?? await systemNamed('Loyalty')
    await must(agent.callTool('edit_systems', {
      op: 'assign', systemId: loyaltySystem, filePaths: ['src/loyalty/points.ts', 'src/loyalty/rewards.ts'],
    }), 'assign Loyalty files')
    const latest = await must(agent.callTool('edit_sheet', { op: 'compare', sheet: loyaltySheetId }), 'compare')
    await must(agent.callTool('edit_sheet', {
      op: 'bind', sheet: loyaltySheetId, plannedId: loyalty.id, liveId: loyaltySystem, revision: latest.revision, token: latest.token,
    }), 'bind Loyalty')
    const afterBind = await must(agent.callTool('edit_sheet', { op: 'compare', sheet: loyaltySheetId }), 'compare after bind')
    // The tour says this sheet matches the code; make sure it does.
    if (!afterBind.equivalent) throw new Error('Loyalty points does not match the code: ' + JSON.stringify(afterBind.differences))
    await must(agent.callTool('update_work', { sessionId: work.sessionId, done: true, summary: 'Loyalty points built: one point per dollar, free drink at 100 points.' }), 'finish work')
    await must(agent.callTool('reply_to_canvas', {
      messageHandle: handle,
      body: 'Built **Loyalty** inside Commerce:\n\n- `src/loyalty/points.ts` gives one point per whole dollar.\n- `src/loyalty/rewards.ts` says when a free drink is ready (100 points).\n- `placeOrder` in `src/orders/orderService.ts` awards points once the card is charged.\n\nThe sheet now matches the code.',
      result: { checks: [{ command: 'npm test', outcome: 'passed' }] },
    }), 'reply to build')

    // ── A question, answered ──────────────────────────────────────────────
    step('asking the agent a question')
    const askId = crypto.randomUUID()
    await api(apiBase, '/api/canvas/send', {
      id: askId, workspaceId, deliveryMode: 'addressed', mode: 'ask', selection: '[]',
      note: 'How does checkout work, from the request to the receipt?',
    })
    const asked = await must(agent.callTool('get_inbox', { messageId: askId, expectedWorkspaceId: workspaceId }), 'claim question')
    await must(agent.callTool('reply_to_canvas', {
      messageHandle: asked.messageHandle ?? asked.messages?.[0]?.messageHandle ?? asked.message?.messageHandle,
      body: 'A checkout goes through four systems:\n\n1. **Api** takes `POST /shops/:shopId/orders` in `src/api/routes.ts` and checks the customer in `auth.ts`.\n2. **Orders** builds a `Cart`, prices it in `pricing.ts` and calls `placeOrder`.\n3. **Billing** charges the card through Stripe (`payments.ts`).\n4. **Storage** saves the order, then **Notify** emails the receipt and **Loyalty** adds points.\n\nOne thing to watch: `pricing.ts` rounds tax per line, so a big order can be a cent off.',
    }), 'answer question')

    // ── The person renames a system on the Floor ──────────────────────────
    step('renaming Notify to Notifications')
    await api(apiBase, '/api/architecture/edits', {
      workspaceId, actor: { kind: 'human' }, edits: [{ op: 'rename', systemId: await systemNamed('Notify'), name: 'Notifications' }],
    })

    // ── The person draws Gift cards (not sent yet) ────────────────────────
    step('drawing Gift cards')
    const giftSheet = await api(apiBase, '/api/sheets', {
      workspaceId, name: TUTORIAL_SHEETS.drawn, purpose: 'Buy one for a friend, spend it at checkout', createdBy: 'user', elements: [{ systemId: billing }],
    })
    const giftSheetId = giftSheet.id ?? giftSheet.sheet?.id
    const gift = await planned(giftSheetId, { name: 'Gift Cards', kind: 'system', shape: 'folder', parentSystemId: commerce })
    await planned(giftSheetId, { name: 'giftCards.ts', kind: 'file', shape: 'box', parentSystemId: `planned:${gift.id}`, declaredPath: 'src/giftcards/giftCards.ts' })
    await api(apiBase, `/api/sheets/${giftSheetId}/planned-edges`, { workspaceId, srcLive: billing, dstPlanned: gift.id, kind: 'DEPENDS_ON', note: 'Billing takes gift cards as a way to pay' })

    // ── The agent proposes Refunds and waits for review ───────────────────
    step('the agent proposes Refunds')
    const refunds = await must(agent.callTool('edit_sheet', {
      op: 'create', name: TUTORIAL_SHEETS.proposed, purpose: 'Give money back for a wrong or cancelled order', members: [billing],
    }), 'create refunds sheet')
    const refundsSheetId = refunds.created.id
    const refundsSystem = await must(agent.callTool('plan_element', {
      sheet: refundsSheetId, name: 'Refunds', kind: 'system', parent: commerce,
      notes: 'Owns refund rules and calls Stripe through Billing. Billing keeps charging.',
    }), 'plan refunds')
    await must(agent.callTool('edit_sheet', {
      op: 'connect', sheet: refundsSheetId, from: refundsSystem.id, to: billing, kind: 'DEPENDS_ON', body: 'Refunds go back through the original charge',
    }), 'connect refunds')

    // ── Lay out the Floor ─────────────────────────────────────────────────
    // A real mapping review saves the first layout; this map skips that
    // screen, and Ambio's default placement of a map with no layout puts
    // Storage over Commerce. These are the sizes Ambio itself gives Harbor's
    // top-level systems, placed in two columns; their contents pack inside.
    step('laying out the Floor')
    const frame = (name, x, y, width, height) => systemNamed(name).then(nodeId => ({
      nodeId, nodeType: 'system', parentNodeId: null, parentNodeType: null, containmentKind: 'root',
      positionX: x, positionY: y, width, height, scale: 1, interiorScale: 1,
    }))
    await api(apiBase, '/api/layout/batch', { workspaceId, layouts: await Promise.all([
      frame('Shared', 396, 80, 620, 420),
      frame('Api', 396, 596, 620, 420),
      frame('Notifications', 396, 1112, 620, 420),
      frame('Commerce', 1112, 80, 1276, 898.8),
      frame('Storage', 1112, 1074.8, 620, 420),
    ]) })

    // ── The agent saves an investigation ──────────────────────────────────
    step('saving an investigation')
    await must(agent.callTool('investigation', { op: 'start', name: 'Checkout total off by a cent' }), 'start investigation')
    await must(agent.callTool('trace_calls', { fileIds: [await fileId('src/orders/orderService.ts')], direction: 'out', depth: 2 }), 'trace')
    await must(agent.callTool('investigation', { op: 'note', text: 'priceLines() rounds tax per line, then sums: 3 lattes at $4.50 come to $14.62, the receipt says $14.61.' }), 'note')
    await must(agent.callTool('investigation', { op: 'stop' }), 'stop investigation')

    // ── Export ────────────────────────────────────────────────────────────
    step(`exporting to ${relative(ROOT, OUT)}`)
    if (existsSync(OUT)) rmSync(OUT)
    await api(apiBase, '/api/workspace-export', { workspaceId, path: OUT, manifest: { name: 'Harbor', rootPath: PLACEHOLDER_ROOT } })
    scrubMachinePaths(OUT, projectDir)
    console.log('done')
  } catch (error) {
    console.error(harness.archdLog().split('\n').slice(-40).join('\n'))
    throw error
  } finally {
    harness.stop()
    rmSync(projectDir, { recursive: true, force: true })
  }
}

/**
 * The export holds this machine's temporary folder (and so its user name) in
 * a few places. The root and file paths go to the placeholder, which the
 * install relocates; recorded text (an investigation, the agent's action log)
 * gets paths relative to the project. Fails if anything identifying is left.
 */
function scrubMachinePaths(file, projectDir) {
  const db = new DatabaseSync(file)
  // The folder as recorded text holds it: plain, with forward slashes, and
  // JSON-escaped up to three times (JSON stored inside JSON), each with the
  // separator escaped the same way.
  const escape = text => JSON.stringify(text).slice(1, -1)
  const variants = []
  for (const [dir, separator] of [[projectDir, '\\'], [projectDir.replace(/\\/g, '/'), '/']]) {
    let escapedDir = dir
    let escapedSeparator = separator
    for (let level = 0; level < 4; level++) {
      variants.push({ dir: escapedDir, separator: escapedSeparator })
      escapedDir = escape(escapedDir)
      escapedSeparator = escape(escapedSeparator)
    }
  }
  variants.sort((a, b) => b.dir.length - a.dir.length)
  const forms = [...new Set(variants.map(variant => variant.dir))]
  const relativeText = text => {
    let out = text
    for (const { dir, separator } of variants) out = out.split(dir + separator).join('').split(dir + '/').join('').split(dir).join('.')
    return out
  }
  db.exec('BEGIN')
  db.prepare('UPDATE roots SET path = ?, ignored_paths_json = ?').run(PLACEHOLDER_ROOT, JSON.stringify([PLACEHOLDER_ROOT + '/node_modules/**', PLACEHOLDER_ROOT + '/.git/**']))
  for (const row of db.prepare('SELECT id, rel_path FROM files').all()) {
    db.prepare('UPDATE files SET path = ? WHERE id = ?').run(PLACEHOLDER_ROOT + '/' + row.rel_path, row.id)
  }
  for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)) {
    for (const column of db.prepare(`PRAGMA table_info(${table})`).all().filter(col => /TEXT|^$/i.test(col.type)).map(col => col.name)) {
      for (const form of forms) {
        for (const row of db.prepare(`SELECT rowid AS r, ${column} AS v FROM ${table} WHERE instr(${column}, ?) > 0`).all(form)) {
          db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(relativeText(row.v), row.r)
        }
      }
    }
  }
  db.exec('COMMIT')
  const identifying = [userInfo().username, homedir(), tmpdir()].filter(text => text && text.length > 2)
  for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)) {
    for (const column of db.prepare(`PRAGMA table_info(${table})`).all().map(col => col.name)) {
      for (const text of identifying) {
        const left = db.prepare(`SELECT count(*) AS n FROM ${table} WHERE instr(CAST(${column} AS TEXT), ?) > 0`).get(text).n
        if (left) throw new Error(`${table}.${column} still names this machine (${left} rows)`)
      }
    }
  }
  db.exec('VACUUM')
  db.close()
}

await main()
