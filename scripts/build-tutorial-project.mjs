// Builds the map for the Getting Started tutorial project (Harbor) and exports
// it to resources/tutorial/harbor.ambiomap, which ships with Ambio and is
// installed on first launch (electron/tutorialProject.ts).
//
// A private daemon indexes Harbor and records its sample work, sheets and
// investigation. No agent client runs while building or using the sample.
// Regenerate with npm run build:tutorial after changing Harbor's source: the
// map carries the commits that source makes.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startHarness, harnessFetch as fetch } from '../mcp/e2e/mcpHarness.mjs'
import { commitTutorialLoyalty, initTutorialGit } from '../electron/tutorialGit.ts'
import { TUTORIAL_PROJECT_ID, TUTORIAL_SHEETS } from '../src/shared/tutorial.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE = join(ROOT, 'resources', 'tutorial', 'harbor')
const BEFORE = join(ROOT, 'resources', 'tutorial', 'before')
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

/**
 * The command the sample investigation runs: Harbor's own priceLines, on a
 * cart named on the command line. It stands in for what Harbor would reach
 * over the network (Postgres and Redis) and lives under node_modules, so the
 * recording holds Harbor's calls and nothing of the scaffolding.
 */
function installPriceCart(projectDir) {
  const add = (name, files) => {
    const dir = join(projectDir, 'node_modules', name)
    mkdirSync(dir, { recursive: true })
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  }
  const module = JSON.stringify({ type: 'module', main: 'index.js' })
  add('ioredis', { 'package.json': module, 'index.js': 'export default class Redis { async get() { return null } async set() {} async del() {} }\n' })
  add('pg', { 'package.json': module, 'index.js': `const rows = [
  { id: 'latte', name: 'Latte', priceCents: 450 },
  { id: 'flat-white', name: 'Flat white', priceCents: 425 },
]
export class Pool { async query() { return { rows } } }
` })
  add('price-cart', {
    'package.json': module,
    // Harbor's imports name no extension; Node needs one.
    'resolve.js': `export async function resolve(specifier, context, next) {
  return next(/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier) ? specifier + '.ts' : specifier, context)
}
`,
    'index.js': `import { register } from 'node:module'
register('./resolve.js', import.meta.url)
const { priceLines } = await import('../../src/orders/pricing.ts')
const PRICES = { latte: 450, 'flat-white': 425 }
const lines = process.argv.slice(2).map(arg => arg.split('=')).map(([itemId, quantity]) => ({ itemId, quantity: Number(quantity) }))
const money = amount => '$' + (amount / 100).toFixed(2)
const charged = await priceLines('harbor-st', lines)
const subtotal = lines.reduce((total, line) => total + PRICES[line.itemId] * line.quantity, 0)
console.log('Charged              ' + money(charged))
console.log('Tax on whole order   ' + money(subtotal + Math.round(subtotal * 0.0825)))
`,
  })
}

async function main() {
  // Start from Harbor as it was before the agent built Loyalty.
  const projectDir = mkdtempSync(join(tmpdir(), 'ambio-tutorial-'))
  cpSync(SOURCE, projectDir, { recursive: true })
  rmSync(join(projectDir, 'src', 'loyalty'), { recursive: true, force: true })
  cpSync(BEFORE, projectDir, { recursive: true })
  const sourceFiles = filesUnder(projectDir).filter(file => file.endsWith('.ts')).length
  await initTutorialGit(projectDir)

  const harness = await startHarness({
    projectDir, workspaceId: TUTORIAL_PROJECT_ID, projectName: 'Harbor', minFiles: sourceFiles,
    daemonOnly: true,
  })
  const { apiBase, workspaceId } = harness
  const post = (path, body) => api(apiBase, path, { workspaceId, ...body })
  const get = path => api(apiBase, path, undefined, 'GET')
  const claim = async messageId => {
    const result = await post('/api/canvas/claim', { messageId, connectionId: 'harbor-example', agent: AGENT })
    return result.messages[0].leaseToken
  }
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
    const definitions = [
        { systemKey: 'api', name: 'Api', description: 'Takes HTTP requests and checks who is asking', files: files('src/api') },
        { systemKey: 'commerce', name: 'Commerce', description: 'Everything about selling: the menu, orders and payment' },
        { systemKey: 'orders', name: 'Orders', parentKey: 'commerce', description: 'Builds carts, prices them and places orders', files: files('src/orders') },
        { systemKey: 'menu', name: 'Menu', parentKey: 'commerce', description: 'The catalogue of drinks and food', files: files('src/menu') },
        { systemKey: 'billing', name: 'Billing', parentKey: 'commerce', description: 'Charges cards through Stripe and writes receipts', files: files('src/billing') },
        { systemKey: 'storage', name: 'Storage', description: 'The only part that talks to Postgres and Redis', files: files('src/storage') },
        // Named "Notify" so the person can rename it (Review Changes shows that).
        { systemKey: 'notify', name: 'Notify', description: 'Sends email through SendGrid', files: files('src/notifications') },
        { systemKey: 'shared', name: 'Shared', description: 'Money, logging and configuration used everywhere', files: files('src/shared') },
    ]
    const indexed = await snapshot()
    const proposal = await post('/api/architecture-proposals', {
      createdBy: AGENT, parentScopeType: 'workspace',
      round: {
        rationale: 'Map Harbor by responsibility', coverage: 'partial',
        systems: definitions.map(({ systemKey, name, description, parentKey }) => ({
          systemKey, name, description, parentRefType: parentKey ? 'proposed_system' : 'scope', parentRefId: parentKey, depth: parentKey ? 1 : 0,
        })),
        memberships: definitions.flatMap(system => (system.files ?? []).map(filePath => {
          const file = indexed.files.find(item => item.relPath === filePath)
          return { id: crypto.randomUUID(), fileId: file.id, rootId: file.rootId, filePath, targetSystemKey: system.systemKey, disposition: 'assign' }
        })),
      },
    })
    for (const key of ['api', 'commerce', 'storage', 'notify', 'shared']) {
      await post(`/api/architecture-proposals/${proposal.id}/systems/${key}/decision`, { revision: proposal.currentRevision, decision: 'approved' })
    }
    await post(`/api/architecture-proposals/${proposal.id}/finalize`, { revision: proposal.currentRevision, decidedBy: 'user', establishDeltaBaseline: true })
    const systemNamed = async name => {
      const found = (await snapshot()).systems?.find(system => system.name === name)
      if (!found) throw new Error(`no system ${name}`)
      return found.id
    }
    await waitFor('systems on the Floor', async () => (await snapshot()).systems?.some(system => system.name === 'Orders'))

    // A note on the Floor, as an agent leaves for the person.
    step('leaving a note on the Floor')
    await post('/api/annotations', {
      author: 'agent', positionX: 40, positionY: -160,
      body: '**Start here.** A request comes in through Api, Orders does the work, Storage keeps it. Zoom into Commerce to see inside it.',
    })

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
      id: buildId, workspaceId, sheetId: loyaltySheetId, deliveryMode: 'addressed', selection: '[]',
      note: 'Build the Loyalty points sheet: award a point per dollar when an order is placed, and tell us when a free drink is ready.',
    })

    // ── The agent builds it in an attributed work session ──────────────────
    step('the agent builds Loyalty')
    const leaseToken = await claim(buildId)
    const work = await post('/api/work/start', { goal: 'Build Loyalty points', agent: AGENT, cwd: projectDir,
      messageId: buildId, claimOwner: 'harbor-example', ownerKey: 'harbor-example', leaseToken,
    })
    cpSync(join(SOURCE, 'src', 'loyalty'), join(projectDir, 'src', 'loyalty'), { recursive: true })
    cpSync(join(SOURCE, 'src', 'orders', 'orderService.ts'), join(projectDir, 'src', 'orders', 'orderService.ts'))
    // Planned files are realized by themselves once code exists at their path.
    const sheetLayer = () => api(apiBase, `/api/sheets/${loyaltySheetId}?workspace=${workspaceId}`, undefined, 'GET')
    await waitFor('Loyalty files realized', async () => {
      const files = (await sheetLayer()).planned.filter(node => node.kind === 'file')
      return files.length === 2 && files.every(node => node.status === 'realized')
    })
    await post('/api/work/note', { sessionId: work.id, text: 'Added src/loyalty with points and rewards. Orders awards points after payment.' })
    const actor = { kind: 'agent', agent: AGENT, sessionId: work.id }
    await post('/api/architecture/edits', { actor, edits: [
      { op: 'create', name: 'Loyalty', parentId: commerce, description: 'Points for every order and the free drink they add up to' },
    ] })
    const loyaltySystem = await systemNamed('Loyalty')
    await post('/api/architecture/edits', { actor, edits: [
      { op: 'assign', systemId: loyaltySystem, fileIds: await Promise.all(['src/loyalty/points.ts', 'src/loyalty/rewards.ts'].map(fileId)) },
    ] })
    const comparison = () => get(`/api/sheets/${loyaltySheetId}/compare?workspace=${workspaceId}`)
    const { revision, token } = await comparison()
    await post(`/api/sheets/${loyaltySheetId}/bind`, { plannedId: loyalty.id, liveId: loyaltySystem, revision, token })
    const afterBind = await comparison()
    // The tour says this sheet matches the code; make sure it does.
    if (!afterBind.equivalent) throw new Error('Loyalty points does not match the code: ' + JSON.stringify(afterBind.differences))
    await commitTutorialLoyalty(projectDir)
    await post('/api/work/finish', { sessionId: work.id, summary: 'Loyalty points built: one point per dollar, free drink at 100 points.' })
    await post('/api/canvas/reply', {
      msgId: buildId, leaseToken,
      body: 'Built **Loyalty** inside Commerce:\n\n- `src/loyalty/points.ts` gives one point per whole dollar.\n- `src/loyalty/rewards.ts` says when a free drink is ready (100 points).\n- `placeOrder` in `src/orders/orderService.ts` awards points once the card is charged.\n\nThe sheet now matches the code.',
    })

    // ── A question, answered ──────────────────────────────────────────────
    step('asking the agent a question')
    const askId = crypto.randomUUID()
    await api(apiBase, '/api/canvas/send', {
      id: askId, workspaceId, deliveryMode: 'addressed', selection: '[]',
      note: 'How does checkout work, from the request to the receipt?',
    })
    await post('/api/canvas/reply', {
      msgId: askId, leaseToken: await claim(askId),
      body: 'A checkout goes through four systems:\n\n1. **Api** takes `POST /shops/:shopId/orders` in `src/api/routes.ts` and checks the customer in `auth.ts`.\n2. **Orders** builds a `Cart`, prices it in `pricing.ts` and calls `placeOrder`.\n3. **Billing** charges the card through Stripe (`payments.ts`).\n4. **Storage** saves the order, then **Notify** emails the receipt and **Loyalty** adds points.\n\nOne thing to watch: `pricing.ts` rounds tax per line, so a big order can be a cent off.',
    })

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
    const refunds = await post('/api/sheets', {
      name: TUTORIAL_SHEETS.proposed, purpose: 'Give money back for a wrong or cancelled order', createdBy: 'agent', elements: [{ systemId: billing }],
    })
    const refundsSystem = await planned(refunds.id, {
      name: 'Refunds', kind: 'system', shape: 'folder', parentSystemId: commerce, createdBy: 'agent',
      notes: 'Owns refund rules and calls Stripe through Billing. Billing keeps charging.',
    })
    await post(`/api/sheets/${refunds.id}/planned-edges`, {
      srcPlanned: refundsSystem.id, dstLive: billing, kind: 'DEPENDS_ON', createdBy: 'agent', note: 'Refunds go back through the original charge',
    })

    // ── Lay out the Floor ─────────────────────────────────────────────────
    // A real mapping review saves the first layout; this map skips that
    // screen, and Ambio's default placement of a map with no layout puts
    // Storage over Commerce. Inside a system it packs equal boxes in the order
    // of their ids, which are new in every build. So everything is placed
    // here, at the sizes Ambio itself gives it, and Harbor always looks the same.
    step('laying out the Floor')
    const GAP = 12, FILE = { width: 220, height: 110 }
    const drawn = await snapshot()
    const row = (nodeId, nodeType, parentNodeId, positionX, positionY, size) => ({
      nodeId, nodeType, parentNodeId, parentNodeType: parentNodeId ? 'system' : null, containmentKind: parentNodeId ? 'part_of' : 'root',
      positionX, positionY, ...size, scale: 1, interiorScale: 1,
    })
    const placed = new Set()
    const frame = (name, parent, x, y, width, height, columns = 1) => {
      const system = drawn.systems.find(item => item.name === name)
      placed.add(system.id)
      const top = parent ? 25.3 : 34.8
      const files = drawn.files.filter(file => file.systemId === system.id).sort((a, b) => a.relPath.localeCompare(b.relPath))
      return [
        row(system.id, 'system', parent ? drawn.systems.find(item => item.name === parent).id : null, x, y, { width, height }),
        ...files.map((file, index) => row(file.id, 'file', system.id,
          GAP + (index % columns) * (FILE.width + GAP), top + Math.floor(index / columns) * (FILE.height + GAP), FILE)),
      ]
    }
    const layouts = [
      ...frame('Shared', null, 396, 80, 620, 420, 2),
      ...frame('Api', null, 396, 596, 620, 420, 2),
      ...frame('Notifications', null, 396, 1112, 620, 420),
      ...frame('Commerce', null, 1112, 80, 1276, 898.8),
      ...frame('Storage', null, 1112, 1074.8, 620, 420, 2),
      // Orders keeps the room on its right: the sheets draw a new system there.
      ...frame('Billing', 'Commerce', 12, 34.8, 320, 391.3),
      ...frame('Menu', 'Commerce', 344, 34.8, 320, 269.3),
      ...frame('Loyalty', 'Commerce', 676, 34.8, 320, 269.3),
      ...frame('Orders', 'Commerce', 12, 438.1, 476, 391.3, 2),
    ]
    const missed = drawn.systems.filter(system => !placed.has(system.id)).map(system => system.name)
    if (missed.length) throw new Error(`No place on the Floor for ${missed.join(', ')}`)
    await api(apiBase, '/api/layout/batch', { workspaceId, layouts })

    // ── The agent saves an investigation ──────────────────────────────────
    step('saving an investigation')
    installPriceCart(projectDir)
    const run = async (hypothesis, cart, watch, prints) => {
      const result = await post('/api/investigation/run', { command: `node node_modules/price-cart ${cart}`, watch, hypothesis, timeoutSec: 60 })
      const text = JSON.stringify(result)
      // The tour tells this story, so the recording must really show it.
      for (const expected of prints) if (!text.includes(expected)) throw new Error(`The sample run of ${cart} did not show ${expected}: ${text}`)
      if (!text.includes('priceLines')) throw new Error(`The sample run of ${cart} recorded no priceLines call: ${text}`)
    }
    await post('/api/investigation/start', { name: 'Checkout total off by a cent',
      symptom: 'Three lattes and three flat whites were charged $28.41. With tax on the whole order they come to $28.42.' })
    await post('/api/investigation/hypothesis', { file: 'src/shared/money.ts', symbol: 'sum', text: 'sum() loses part of a cent when it adds up the lines.' })
    await run('H1', 'latte=3', ['src/orders/pricing.ts:priceLines', 'src/shared/money.ts:sum'], ['$14.61'])
    await post('/api/investigation/verdict', { hypothesis: 'H1', result: 'refuted', run: 'R1',
      text: 'One line comes out right, and sum() only ever receives whole cents. Nothing is lost there.' })
    await post('/api/investigation/hypothesis', { file: 'src/orders/pricing.ts', symbol: 'priceLines', text: 'priceLines() rounds the tax on each line, so every line can lose part of a cent.' })
    await run('H2', 'latte=3 flat-white=3', ['src/orders/pricing.ts:priceLines', 'src/shared/money.ts:cents'], ['$28.41', '$28.42'])
    await post('/api/investigation/verdict', { hypothesis: 'H2', result: 'confirmed', run: 'R2',
      text: 'cents() is called once per line. Tax of 111.375 and 105.1875 cents became 111 and 105, and more than half a cent went missing.' })
    await post('/api/investigation/conclude', { file: 'src/orders/pricing.ts', symbol: 'priceLines',
      rootCause: 'priceLines() rounds tax on each line before adding the lines up, so an order with several lines can be charged a cent less than tax on the whole order.',
      fix: 'Add up the subtotals first, then work out and round the tax once.' })
    await post('/api/investigation/stop', {})

    // ── Export ────────────────────────────────────────────────────────────
    step(`exporting to ${relative(ROOT, OUT)}`)
    const exportPath = join(projectDir, 'harbor.ambiomap')
    await post('/api/workspace-export', { path: exportPath, manifest: { name: 'Harbor', rootPath: PLACEHOLDER_ROOT } })
    scrubMachinePaths(exportPath, projectDir)
    copyFileSync(exportPath, OUT)
    console.log('done')
  } catch (error) {
    console.error(harness.archdLog().split('\n').slice(-40).join('\n'))
    throw error
  } finally {
    await harness.stop()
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
