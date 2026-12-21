import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { captureZoomedControl, paintContrast } from './appearanceContrast'

// A map per branch and many live sessions (DECISIONS 2026-11-24): the session
// strip beside the map, switching the Floor to a session's branch map, and
// what a merge leaves for the person. archd is answered here.

let app: ElectronApplication
let page: Page
let home: string

const SHOTS = process.env.AMBIO_E2E_SHOTS
const WORKTREE = '/home/dev/.codex/worktrees/a1b2/ambio'

function checkout(overrides: Record<string, unknown> = {}) {
  return {
    rootId: 'root_demo', path: '/code/ambio', branch: 'main', headCommit: '9fc31ab4470e', headState: 'commit',
    isPrimary: true, isFocused: true, changedFiles: 0, ahead: 0, behind: 0, agents: [],
    touchedSystems: 0, collidingSystems: 0, overlay: [], ...overrides,
  }
}

const CHECKOUTS = (focused: 'main' | 'agent') => ({
  workspaceId: 'demo', vcs: 'git', collisions: [], repositories: [],
  checkouts: [
    checkout({ isFocused: focused === 'main' }),
    checkout({
      rootId: 'root_agent', path: WORKTREE, branch: 'codex/retry-checkout', headCommit: 'b81e2f0c991a',
      isPrimary: false, isFocused: focused === 'agent', changedFiles: 1,
      agents: [{ sessionId: 's1', agent: 'codex', goal: 'Retry failed checkout payments', startedAt: 1 }],
      overlay: focused === 'agent' ? [] : [{ path: 'src/renderer/canvas/AmbioCanvas.tsx', change: 'modified', fileId: 'file_canvas', systemId: 'sys_canvas' }],
    }),
  ],
})

const summary = (fields: Record<string, unknown>) => ({ parent: 'main', rootIds: [], systems: [], created: [], files: 0, ...fields })

interface Fixture {
  live: 'main' | 'codex/retry-checkout'
  conflicts: unknown[]
  gone: boolean
  previousMap?: string
  nested?: boolean
  mergeError?: string
}

const BRANCH_MAPS = (fixture: Fixture) => ({
  enabled: true, live: fixture.nested ? undefined : fixture.live, root: 'main', nested: fixture.nested,
  branches: [
    ...(fixture.nested && fixture.gone ? ['First draft', 'Later draft'].map((name, index) =>
      summary({ branch: 'web / previous checkout', parent: 'web / main', gone: true, revision: 'version-' + index, renamed: { sys_canvas: name } })) : []),
    summary({ branch: 'main', parent: '', rootIds: ['root_demo'] }),
    summary({ branch: 'codex/retry-checkout', rootIds: ['root_agent'], systems: ['sys_canvas'], renamed: { sys_canvas: 'Canvas Shell' }, mergeError: fixture.mergeError }),
    ...(fixture.gone && !fixture.nested ? [summary({ branch: fixture.previousMap ?? 'spike/old-idea', gone: true, systems: ['sys_daemon'], renamed: { sys_daemon: 'Engine' } })] : []),
  ],
  conflicts: fixture.conflicts,
})

const now = Date.now()
const turn = (id: string, fields: Record<string, unknown>) => ({
  id, workspaceId: 'demo', sheetId: null, selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
  threadId: id, deliveredTo: null, answerAnnotationId: null, ...fields,
})
// Three conversations: Codex finished in its worktree with a reply waiting,
// one works on main, and one waits for the person to approve something.
const MESSAGES = [
  turn('t-retry', { note: 'Retry failed checkout payments', status: 'answered', createdAt: now - 300_000, agent: 'codex',
    reply: { agent: 'codex', body: 'Payments now retry three times.', createdAt: now - 20_000 } }),
  turn('t-explain', { note: 'Explain how the canvas draws', status: 'delivered', createdAt: now - 200_000, agent: 'claude-code', leaseExpiresAt: now + 600_000 }),
  turn('t-migrate', { note: 'Add the orders migration', status: 'delivered', createdAt: now - 100_000, agent: 'antigravity-cli', leaseExpiresAt: now + 600_000 }),
]

let fixture: Fixture
let focusRequests: unknown[] = []
let mergeRequests: unknown[] = []
let resolveRequests: unknown[] = []
let dismissRequests: unknown[] = []

async function launch(start: Partial<Fixture> = {}, messages = MESSAGES) {
  fixture = { live: 'main', conflicts: [], gone: false, ...start }
  focusRequests = []; mergeRequests = []; resolveRequests = []; dismissRequests = []
  const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...env } = process.env
  home = mkdtempSync(join(tmpdir(), 'ambio-e2e-maps-'))
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  const root = join(home, 'ambio-e2e')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), '{ "name": "ambio-e2e" }\n')
  mkdirSync(join(home, '.ambio', 'delivery'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{
    id: 'demo', name: 'Ambio Canvas Fixture', rootPath: root, ignoredPaths: [], languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 }, openedAt: 2,
  }]))
  // Codex's run in its own worktree, finished.
  const key = 'a'.repeat(64)
  writeFileSync(join(home, '.ambio', 'delivery', `${key}.json`), JSON.stringify({
    key, workspaceId: 'demo', messageId: 't-retry', revision: '1', hostId: 'codex', rootPath: WORKTREE,
    state: 'completed', detail: 'Finished.', logPath: join(home, 'run.log'), startedAt: now - 290_000, threadId: 't-retry',
  }))
  app = await electron.launch({
    args: ['.'],
    env: { ...env, AMBIO_E2E: '1', AMBIO_E2E_ROOT: root, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') },
  })
  page = await appWindow(app)
  await skipAgentGuides(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
    const url = new URL(route.request().url())
    const json = () => route.request().postDataJSON()
    let body: unknown = []
    if (url.pathname === '/api/checkouts/focus') {
      focusRequests.push(json())
      fixture.live = json().rootId === 'root_agent' ? 'codex/retry-checkout' : 'main'
      body = { ok: true }
    } else if (url.pathname === '/api/checkouts') body = CHECKOUTS(fixture.live === 'main' ? 'main' : 'agent')
    else if (url.pathname === '/api/branch-maps') body = BRANCH_MAPS(fixture)
    else if (url.pathname === '/api/branch-maps/merge') { mergeRequests.push(json()); fixture.gone = false; body = { from: json().branch, into: 'main', applied: 2, conflicts: 0 } }
    else if (url.pathname === '/api/branch-maps/resolve') { resolveRequests.push(json()); fixture.conflicts = []; body = { into: 'main', from: 'codex/retry-checkout', applied: 1, conflicts: 0 } }
    else if (url.pathname === '/api/branch-maps/dismiss') { dismissRequests.push(json()); fixture.gone = false; body = { branch: json().branch } }
    else if (url.pathname === '/api/canvas/history') body = { messages: [...messages].reverse(), nextCursor: '', availableCount: messages.length }
    else if (url.pathname === '/api/agent/permission') body = { requests: [{ id: 'p1', workspaceId: 'demo', messageId: 't-migrate', hostId: 'antigravity-cli', title: 'Run npm run migrate', askedAt: now, expiresAt: now + 600_000 }] }
    else if (url.pathname === '/api/agent/presence') body = { connections: [] }
    else if (url.pathname === '/api/checkouts/changes') body = { files: [], ignored: [] }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.reload()
  await skipAgentGuides(page)
  await expect(page.locator('.ambio-canvas-preparation')).toHaveCount(0)
  await expect(page.locator('.react-flow__node').first()).toBeAttached()
}

test.afterEach(async () => {
  await app?.close()
  if (home) rmSync(home, { recursive: true, force: true })
})

test('every live session has a square beside the map that says how it is doing and where', async () => {
  await launch()
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  await expect(strip).toBeVisible()
  const squares = strip.locator('.ambio-session-strip__square')
  await expect(squares).toHaveCount(3)
  // Oldest first, so a square never jumps because another one spoke.
  await expect(squares.nth(0)).toHaveAttribute('aria-label', /^Codex, Retry failed checkout payments\. Reply ready\. On codex\/retry-checkout, in its own worktree\.$/)
  await expect(squares.nth(0)).toHaveAttribute('data-floor', 'elsewhere')
  await expect(strip.locator('.ambio-session-strip__branch')).toHaveText('codex/retry-checkout')
  await expect(squares.nth(1)).toHaveAttribute('data-state', 'working')
  await expect(squares.nth(1)).toHaveAttribute('data-floor', 'here')
  await expect(squares.nth(2)).toHaveAttribute('data-state', 'needs-you')
  await expect(squares.nth(2).locator('.ambio-session-strip__count')).toHaveText('1')
  // The strip sits beside the map, clear of the toolbar, inside the window.
  const box = (await strip.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(1440)
  expect(box.y).toBeGreaterThan(80)

  // Each square says what it is doing in a word, without hovering.
  await expect(strip.locator('.ambio-session-strip__word')).toHaveText(['READY', 'WORKING', 'ASKING'])
  await expect(squares.nth(1).locator('.ambio-session-strip__pulse')).toBeVisible()
  await expect(squares.nth(0).locator('.ambio-session-strip__ready')).toBeVisible()

  // The card: the title, when, and the start of the answer; nothing else.
  await squares.nth(0).hover()
  const card = strip.getByRole('tooltip')
  await expect(card.locator('strong')).toHaveText('Retry failed checkout payments')
  await expect(card.locator('time')).toHaveText(/ago$/)
  await expect(card.locator('time')).toHaveAttribute('data-unread', 'true')
  await expect(card.locator('.ambio-session-strip__card-branch')).toHaveText('codex/retry-checkout')
  await expect(card.locator('.ambio-session-strip__card-preview')).toBeVisible()
  await expect(card.locator('.ambio-session-strip__card-status')).toHaveCount(0)
  await expect(card).not.toContainText('IDLE')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-strip.png') })
  // Asking: what it wants, in red, and no answer preview.
  await squares.nth(2).hover()
  await expect(card.locator('.ambio-session-strip__card-status')).toHaveText('Waiting for you: Run npm run migrate')
  await expect(card.locator('.ambio-session-strip__card-preview')).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-strip-asking.png') })
})

test('dark agent rail keeps provider marks and session states legible at 150 percent interface zoom', async ({}, info) => {
  await launch({}, [...MESSAGES, turn('t-idle', { note: 'Check file placement', status: 'answered', createdAt: now - 60_000,
    agent: 'antigravity-cli', reply: { agent: 'antigravity-cli', body: 'Placement checked.', createdAt: now - 30_000 } })])
  await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark', uiZoom: 1.5 }))
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  await expect(strip).toHaveCSS('background-color', 'rgb(32, 32, 32)')
  const square = strip.locator('.ambio-session-strip__square').first()
  const glyph = square.locator('.ambio-session-strip__glyph')
  await expect(glyph).toHaveCSS('background-color', 'rgb(240, 238, 231)')
  expect(await paintContrast(strip.locator('.ambio-session-strip__heading'), strip)).toBeGreaterThanOrEqual(4.5)
  expect(await paintContrast(square, strip, 'border-bottom-color')).toBeGreaterThanOrEqual(3)
  expect(await paintContrast(strip.locator('.ambio-session-strip__count'))).toBeGreaterThanOrEqual(4.5)
  for (const word of await strip.locator('.ambio-session-strip__word').all()) {
    expect(await paintContrast(word, strip)).toBeGreaterThanOrEqual(4.5)
  }
  const last = strip.locator('[data-session="t-idle"] .ambio-session-strip__square')
  await expect(last).toBeVisible()
  await last.click()
  await expect(last).toHaveAttribute('data-state', 'idle')
  await expect(last.locator('.ambio-session-strip__glyph')).toHaveCSS('opacity', '1')
  await last.click()
  await captureZoomedControl(page, strip, info.outputPath('Agent-sessions-150.png'))
  await last.hover()
  await captureZoomedControl(page, strip.getByRole('tooltip'), info.outputPath('Agent-session-card-150.png'))
})

test('a session can be pinned to the strip, removed from it, and brought back from the panel', async () => {
  await launch()
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  const squares = strip.locator('.ambio-session-strip__square')
  await expect(squares).toHaveCount(3)
  const menu = page.getByRole('menu')

  // Pinned: a tack, and it moves to the top.
  await squares.nth(2).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Pin to the strip' }).click()
  await expect(squares.nth(0)).toHaveAttribute('aria-label', /^Antigravity, Add the orders migration\..* Pinned\.$/)
  await expect(squares.nth(0).locator('.ambio-session-strip__tack')).toBeVisible()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-strip-pinned.png') })

  // Removed: gone, even while it works, until it does something new.
  const explain = strip.getByRole('button', { name: /^Claude, Explain how the canvas draws/ })
  await explain.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Remove from the strip' }).click()
  await expect(explain).toHaveCount(0)
  await expect(squares).toHaveCount(2)

  // The agent panel's conversation menu brings it back, and can pin too.
  await squares.nth(1).click()
  const panel = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: /^Conversation:/ }).click()
  const conversations = panel.getByRole('menu', { name: 'Conversations' })
  await conversations.getByLabel('Actions for Explain how the canvas draws').click()
  await conversations.getByRole('button', { name: 'Show on the strip' }).click()
  await expect(explain).toHaveCount(1)
  await expect(squares).toHaveCount(3)

  // Unpinned, the migration goes back to its own place.
  await squares.nth(0).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Unpin from the strip' }).click()
  await expect(squares.nth(2)).toHaveAttribute('aria-label', /^Antigravity, Add the orders migration/)
  await expect(strip.locator('.ambio-session-strip__tack')).toHaveCount(0)
})

test('the strip stays on the map, and the properties panel docks beside the agent panel and moves the map controls', async () => {
  await launch()
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  await expect(strip).toBeVisible()
  // Code is the editor's room: the strip leaves it, and comes back on the map.
  const view = page.getByRole('group', { name: 'Workspace view' })
  await view.getByRole('button', { name: 'Code', exact: true }).click()
  await expect(strip).toBeHidden()
  await view.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(strip).toBeVisible()

  // Properties open: the strip, minimap and view controls all sit left of it.
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    store.getState().setInspectedNode(store.getState().systems[0].id)
  })
  const properties = page.locator('.ambio-detail-panel')
  await expect(properties).toBeVisible()
  await page.waitForTimeout(400)
  const left = async (selector: string) => (await page.locator(selector).first().boundingBox())!
  const panel = await left('.ambio-detail-panel')
  for (const selector of ['.ambio-session-strip', '.ambio-canvas-minimap', '.ambio-canvas-view__fader']) {
    const box = await left(selector)
    expect(box.x + box.width, selector).toBeLessThanOrEqual(panel.x + 1)
  }
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'properties-docked.png') })

  // The agent panel too: properties docks beside it, never under it.
  await strip.locator('.ambio-session-strip__square').nth(1).click()
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(inbox).toBeVisible()
  await page.waitForTimeout(400)
  const agent = (await inbox.boundingBox())!
  const docked = await left('.ambio-detail-panel')
  expect(docked.x + docked.width).toBeLessThanOrEqual(agent.x + 1)
  const stripBox = await left('.ambio-session-strip')
  expect(stripBox.x + stripBox.width).toBeLessThanOrEqual(docked.x + 1)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'properties-and-agent.png') })

  // Closing properties gives the map its width back.
  await page.evaluate(() => (window as any).__ambioGraphStore.getState().setInspectedNode(null))
  await expect(properties).toHaveCount(0)
  await expect.poll(async () => (await left('.ambio-session-strip')).x + (await left('.ambio-session-strip')).width).toBeGreaterThan(agent.x - 80)
})

test('a cursor sets out from its session square, says what it thinks, and goes home when the turn ends', async () => {
  await launch()
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  const square = strip.locator('.ambio-session-strip__slot[data-session="t-explain"] .ambio-session-strip__square')
  await expect(square).toBeVisible()
  const step = (fields: Record<string, unknown>) => page.evaluate(fields => {
    const store = (window as any).__ambioGraphStore
    store.getState().applyAgentFileStep({ workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', at: Date.now(), itemId: String(Math.random()), targets: [], ...fields })
  }, fields)
  const near = async (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }, slack = 14) =>
    Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) < slack && Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) < slack

  // Thinking before it touches anything: it leaves its square for a clear
  // spot on the map, named by its conversation, with what it is thinking
  // under the tag, clear of the strip and the minimap.
  await step({ thought: 'Working out which canvas files draw nodes' })
  const cursor = page.locator('.ambio-agent-cursor')
  const dot = cursor.locator('.ambio-agent-cursor__dot')
  await expect(cursor).toHaveAttribute('data-placed', 'true')
  await expect.poll(async () => near((await dot.boundingBox())!, (await square.boundingBox())!, 120)).toBe(false)
  const tag = page.getByRole('button', { name: /^Claude, Explain how the canvas draws: / })
  const clear = async (box: { x: number; y: number; width: number; height: number } | null, other: { x: number; y: number; width: number; height: number } | null) =>
    !box || !other || box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y || other.y + other.height <= box.y
  await expect.poll(async () => clear(await tag.boundingBox(), await strip.boundingBox()) && clear(await tag.boundingBox(), await page.locator('.ambio-canvas-minimap').boundingBox())).toBe(true)
  await expect(tag).toContainText('Explain how the canvas draws')
  await expect(tag.locator('.ambio-agent-cursor__thought')).toHaveText('Working out which canvas files draw nodes')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursor-home-thinking.png') })

  // A file: it flies out, leaving a dotted trail that follows it and fades.
  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await step({ targets: [{ path, operation: 'read' }], phase: 'running' })
  await expect(tag).toContainText(/Reading /)
  await expect.poll(() => page.locator('.ambio-agent-cursors__trace').count()).toBeGreaterThan(2)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursor-trail.png') })
  await expect.poll(async () => near((await dot.boundingBox())!, (await square.boundingBox())!, 40)).toBe(false)
  await expect.poll(() => page.locator('.ambio-agent-cursors__trace').count(), { timeout: 4000 }).toBe(0)
  // It edits another file: the change waits until the cursor lands on it.
  const other = await page.evaluate(() => {
    const files = (window as any).__ambioGraphStore.getState().files
    return { id: files[files.length - 1].id, path: files[files.length - 1].path, lines: files[files.length - 1].lineCount ?? 0 }
  })
  await step({ targets: [{ path: other.path, operation: 'edit' }], phase: 'running' })
  await page.evaluate(other => {
    const store = (window as any).__ambioGraphStore
    const file = store.getState().files.find((candidate: { id: string }) => candidate.id === other.id)
    store.getState().applyDbPatch({ type: 'file:updated', payload: { file: { ...file, lineCount: other.lines + 7 }, change: 'updated', animate: true } })
  }, other)
  const lines = () => page.evaluate(id => (window as any).__ambioGraphStore.getState().files.find((candidate: { id: string }) => candidate.id === id).lineCount ?? 0, other.id)
  expect(await lines()).toBe(other.lines)
  await expect.poll(lines, { timeout: 3000 }).toBe(other.lines + 7)
  // Still: no endless ping around it.
  await expect.poll(() => dot.evaluate(element => getComputedStyle(element, '::after').animationIterationCount)).toBe('1')

  // The turn ends: home to its square, then gone.
  await step({ ended: true })
  await expect(cursor).toHaveAttribute('data-homing', 'true')
  // Its tag is not left under the strip on the way.
  await expect(tag).toHaveCSS('opacity', '0')
  await expect.poll(async () => near((await dot.boundingBox())!, (await square.boundingBox())!)).toBe(true)
  await expect(cursor).toHaveCount(0, { timeout: 5000 })
})

test('two sessions never cover each other, thinking or on the same file, and their words are never cut', async () => {
  await launch()
  const step = (threadId: string, agent: string, fields: Record<string, unknown>) => page.evaluate(({ threadId, agent, fields }) => {
    (window as any).__ambioGraphStore.getState().applyAgentFileStep({ workspaceId: 'demo', threadId, agent, at: Date.now(), itemId: String(Math.random()), targets: [], ...fields })
  }, { threadId, agent, fields })
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  const tags = page.locator('.ambio-agent-cursor__tag')
  const apart = async () => {
    const [a, b] = [await tags.nth(0).boundingBox(), await tags.nth(1).boundingBox()]
    return !!a && !!b && !overlap(a, b)
  }

  await step('t-explain', 'claude-code', { thought: 'Reading how the canvas lays out nodes before changing anything' })
  await step('t-migrate', 'antigravity-cli', { thought: 'Planning the orders migration and its rollback' })
  await expect(tags).toHaveCount(2)
  await page.waitForTimeout(1500)
  await expect.poll(apart).toBe(true)
  // Out in the open, clear of the strip.
  const strip = (await page.getByRole('navigation', { name: 'Agent sessions' }).boundingBox())!
  for (const index of [0, 1]) expect(overlap((await tags.nth(index).boundingBox())!, strip)).toBe(false)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursors-thinking-apart.png') })

  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await step('t-explain', 'claude-code', { targets: [{ path, operation: 'read' }], phase: 'running' })
  await step('t-migrate', 'antigravity-cli', { targets: [{ path, operation: 'edit' }], phase: 'running' })
  await page.waitForTimeout(1200)
  await expect.poll(apart).toBe(true)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursors-same-file.png') })
  // Every line of a tag is whole: nothing is cut at the bottom.
  for (const part of await page.locator('.ambio-agent-cursor__tag :is(strong, .ambio-agent-cursor__activity)').all()) {
    expect(await part.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
  }
})

test('a system an agent makes appears where its cursor lands; one it removes dissolves once the cursor is there', async () => {
  await launch()
  const store = (code: string, arg?: unknown) => page.evaluate(({ code, arg }) => new Function('store', 'arg', code)((window as any).__ambioGraphStore, arg), { code, arg })
  const thought = { workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', itemId: 'th', targets: [], thought: 'Planning the search engine' }
  await store('store.getState().applyAgentFileStep({ ...arg, at: Date.now() })', thought)
  const cursor = page.locator('.ambio-agent-cursor')
  await expect(cursor).toHaveAttribute('data-placed', 'true')
  await page.waitForTimeout(900)

  // The daemon says the system exists before the agent's call is logged: it
  // is placed, but not shown yet.
  const system = await store("const s = store.getState().systems.find(x => !x.parentId); return { ...s, id: 'sys_search', name: 'Search Engine', parentId: null }")
  await store("store.getState().applyDbPatch({ type: 'system:upserted', payload: arg })", system)
  const node = page.locator('.react-flow__node[data-id="sys_search"]')
  await expect(node).toBeAttached()
  await expect.poll(() => store("return store.getState().nodeFx.sys_search?.kind")).toBe('veiled')
  // The call arrives: the cursor goes there, and the system enters as it lands.
  await store("store.getState().applyAgentAction({ id: 99, workspaceId: 'demo', ts: Date.now(), agent: 'claude-code', tool: 'edit_systems', kind: 'write', summary: 'Created Search Engine', targets: ['sys_search'], durationMs: 1, status: 'ok' })")
  await expect.poll(() => store("return store.getState().nodeFx.sys_search?.kind"), { timeout: 3000 }).toBe('enter')
  const dot = (await cursor.locator('.ambio-agent-cursor__dot').boundingBox())!
  const box = (await node.boundingBox())!
  expect(dot.x + dot.width / 2).toBeGreaterThan(box.x - 20)
  expect(dot.x + dot.width / 2).toBeLessThan(box.x + box.width + 20)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'system-enters-at-cursor.png') })

  // Removing it: it stays until the cursor is there, then dissolves.
  await page.waitForTimeout(1500)
  const victim = await store("return store.getState().systems.find(x => x.id !== 'sys_search' && !x.parentId).id")
  await store("store.getState().applyDbPatch({ type: 'system:deleted', payload: { id: arg } })", victim)
  const present = () => store("const s = store.getState(); return s.systems.some(x => x.id === arg) && s.nodeFx[arg]?.kind !== 'dissolve'", victim)
  expect(await present()).toBe(true)
  await store("store.getState().applyAgentAction({ id: 100, workspaceId: 'demo', ts: Date.now(), agent: 'claude-code', tool: 'edit_systems', kind: 'write', summary: 'Deleted a system', targets: [arg], durationMs: 1, status: 'ok' })", victim)
  await expect.poll(present, { timeout: 4000 }).toBe(false)

  // A file with no place on the map: the cursor works in the open, its tag
  // whole and inside the map, never down at the bin or on an unrelated file.
  await store("store.getState().applyAgentFileStep({ workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', itemId: 'new', at: Date.now(), phase: 'running', targets: [{ path: '/elsewhere/brand-new.ts', operation: 'add' }] })")
  const tag = page.getByRole('button', { name: /^Claude, Explain how the canvas draws: Adding brand-new\.ts/ })
  await expect(tag).toBeVisible()
  const bin = (await page.getByRole('button', { name: 'Unsorted files' }).boundingBox())!
  const map = (await page.locator('.ambio-agent-cursors').boundingBox())!
  await expect.poll(async () => {
    const t = (await tag.boundingBox())!
    return t.y + t.height <= map.y + map.height && t.x + t.width <= map.x + map.width && Math.hypot(t.x - bin.x, t.y - bin.y) > 200
  }, { timeout: 4000 }).toBe(true)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursor-off-map.png') })
})

test('a fast agent\'s burst plays beat by beat: every change appears with the cursor on it', async () => {
  test.setTimeout(90_000)
  await launch()
  const store = (code: string, arg?: unknown) => page.evaluate(({ code, arg }) => new Function('store', 'arg', code)((window as any).__ambioGraphStore, arg), { code, arg })
  // Watch every frame: when a node starts to enter or show an edit, how far is the cursor?
  await page.evaluate(() => {
    const w = window as any
    w.__reveals = []
    const seen = new Map()
    const watch = () => {
      const state = w.__ambioGraphStore.getState()
      for (const [id, fx] of Object.entries<any>(state.nodeFx)) {
        if ((fx.kind === 'enter' || fx.kind === 'edit') && seen.get(id) !== fx.key) {
          seen.set(id, fx.key)
          const node = document.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect()
          const dot = document.querySelector('.ambio-agent-cursor__dot')?.getBoundingClientRect()
          const distance = node && dot ? Math.max(0, Math.abs(dot.x - (node.x + node.width / 2)) - node.width / 2, Math.abs(dot.y - (node.y + node.height / 2)) - node.height / 2) : -1
          w.__reveals.push({ id, kind: fx.kind, distance })
        }
      }
      requestAnimationFrame(watch)
    }
    requestAnimationFrame(watch)
  })
  const files = await store("return store.getState().files.filter(f => f.systemId).slice(0, 3).map(f => ({ id: f.id, path: f.path, file: f }))")
  const base = await store("return store.getState().systems.find(x => !x.parentId)")
  const step = { workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code' }
  await store("store.getState().applyAgentFileStep({ ...arg, itemId: 'go', at: Date.now(), targets: [], thought: 'Building fast' })", step)
  // The whole burst lands in about 200 ms, the way a very fast model works.
  for (let index = 0; index < 3; index++) {
    const system = { ...base, id: `sys_fast_${index}`, name: `Fast ${index}`, parentId: null }
    await store("store.getState().applyDbPatch({ type: 'system:upserted', payload: arg })", system)
    await store("store.getState().applyAgentAction({ id: 500 + arg.index, workspaceId: 'demo', ts: Date.now(), agent: 'claude-code', threadId: 't-explain', tool: 'edit_systems', kind: 'write', summary: 'Created ' + arg.name, targets: [arg.id], durationMs: 1, status: 'ok' })", { ...system, index })
    const file = files[index]
    await store("store.getState().applyAgentFileStep({ ...arg.step, itemId: 'e' + arg.index, at: Date.now(), phase: 'running', targets: [{ path: arg.file.path, operation: 'edit' }] })", { step, file, index })
    await store("store.getState().applyDbPatch({ type: 'file:updated', payload: { file: { ...arg.file.file, lineCount: (arg.file.file.lineCount ?? 0) + 9 }, change: 'updated', animate: true } })", { file })
  }
  // Everything shows, in its turn.
  await expect.poll(() => page.evaluate(() => (window as any).__reveals.length), { timeout: 30_000 }).toBeGreaterThanOrEqual(6)
  const reveals = await page.evaluate(() => (window as any).__reveals)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'burst-end.png') })
  for (const reveal of reveals) expect(reveal.distance, `${reveal.kind} of ${reveal.id} appeared ${reveal.distance}px from the cursor`).toBeLessThan(60)
})

test('a session on another branch opens its conversation and swaps the Floor to its map', async () => {
  await launch()
  const strip = page.getByRole('navigation', { name: 'Agent sessions' })
  const retry = strip.locator('.ambio-session-strip__square').first()
  // The Floor says which map it shows once there is more than one.
  await expect(page.locator('.ambio-floor-branch')).toContainText('MAP')
  await expect(page.locator('.ambio-floor-branch')).toContainText('main')
  await retry.click()
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_agent' }])
  const veil = page.getByRole('status').filter({ hasText: /SWITCHING MAP|NOW SHOWING/ })
  await expect(veil).toContainText('codex/retry-checkout')
  const panel = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Payments now retry three times.')
  // Arrived: the Floor shows the branch's map, and that session is now here.
  await expect(page.locator('.ambio-floor-branch')).toContainText('codex/retry-checkout', { timeout: 10_000 })
  await expect(page.locator('.ambio-floor-branch')).toContainText('over main')
  await expect(veil).toHaveCount(0, { timeout: 5_000 })
  await expect(retry).toHaveAttribute('data-floor', 'here')
  await expect(retry).toHaveAttribute('data-selected', 'true')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-switched.png') })

  // The open session's square folds the panel away; the strip stays.
  await retry.click()
  await expect(panel).toBeHidden()
  await expect(strip).toBeVisible()
  // The migration works on main, now another branch's map: its square is
  // dashed, and opening it brings main's map back.
  const migrate = strip.locator('.ambio-session-strip__square').nth(2)
  await expect(migrate).toHaveAttribute('data-floor', 'elsewhere')
  focusRequests = []
  await migrate.click()
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Add the orders migration')
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_demo' }])
  await expect(page.locator('.ambio-floor-branch')).toContainText('main', { timeout: 10_000 })
  await expect(migrate).toHaveAttribute('data-floor', 'here')
  // A session on the Floor's branch opens without moving the Floor.
  focusRequests = []
  await strip.locator('.ambio-session-strip__square').nth(1).click()
  await expect(panel).toContainText('Explain how the canvas draws')
  await page.waitForTimeout(400)
  expect(focusRequests).toEqual([])
})

test('a clash a merge left is settled with one choice per system', async () => {
  await launch({ conflicts: [{
    into: 'main', from: 'codex/retry-checkout', subject: 'system', id: 'sys_canvas', label: 'Canvas Renderer',
    keys: ['s/sys_canvas/name'], revision: 'reviewed', ours: 'named Canvas Core', theirs: 'named Canvas Shell',
  }] })
  const notice = page.locator('.ambio-branch-notice[data-kind="conflict"]')
  await expect(notice).toContainText('MAP CLASH')
  await expect(notice).toContainText('1 change from codex/retry-checkout needs a choice')
  await notice.getByRole('button', { expanded: false }).click()
  await expect(notice.getByRole('list', { name: 'Map clashes' })).toContainText('Canvas Renderer')
  await expect(notice.getByRole('button', { name: /Keep main's named Canvas Core/ })).toBeVisible()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'map-clash.png') })
  await notice.getByRole('button', { name: /Take codex\/retry-checkout's named Canvas Shell/ }).click()
  await expect.poll(() => resolveRequests).toEqual([{ workspaceId: 'demo', into: 'main', keys: ['s/sys_canvas/name'], revision: 'reviewed', choice: 'theirs' }])
  await expect(notice).toHaveCount(0)
})

test('a nested recovery and conflict target the exact reviewed version', async () => {
  await launch({ nested: true, gone: true, conflicts: [{
    into: 'api / main', from: 'api / checkout', subject: 'system', id: 'sys_daemon', label: 'Payments',
    keys: ['s/sys_daemon/name'], revision: 'api-version', ours: 'named Payments', theirs: 'named Orders',
  }] })
  const recovery = page.locator('.ambio-branch-notice[data-kind="gone"]').filter({ hasText: 'Later draft' })
  await recovery.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: 'web / previous checkout', revision: 'version-1' }])
  const conflict = page.locator('.ambio-branch-notice[data-kind="conflict"]')
  await conflict.getByRole('button', { expanded: false }).click()
  await conflict.getByRole('button', { name: /Keep api \/ main's named Payments/ }).click()
  await expect.poll(() => resolveRequests).toEqual([{ workspaceId: 'demo', into: 'api / main', keys: ['s/sys_daemon/name'], revision: 'api-version', choice: 'ours' }])
})

test('a background merge failure is visible without claiming success', async () => {
  await launch({ mergeError: 'Two systems would be named Billing. Rename one and try again.' })
  const notice = page.locator('.ambio-branch-notice[data-kind="error"]')
  await expect(notice).toContainText('MAP MERGE PAUSED')
  await expect(notice).toContainText('codex/retry-checkout into main')
  await expect(notice).toContainText('Rename one and try again.')
  await expect(page.locator('.ambio-branch-notice[data-kind="merged"]')).toHaveCount(0)
})

test('a previous map can be recovered without selecting the new branch with its name', async () => {
  const previousMap = 'archive:1234:codex/retry-checkout'
  await launch({ gone: true, previousMap })
  const notice = page.locator('.ambio-branch-notice[data-kind="gone"]')
  await expect(notice).toContainText('PREVIOUS MAP')
  await expect(notice).toContainText('previous codex/retry-checkout')
  await expect(notice).not.toContainText('archive:')
  await notice.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: previousMap }])
  await expect(notice).toHaveCount(0)
})

test('a branch Git no longer has can bring its map in or be set aside', async () => {
  await launch({ gone: true })
  const notice = page.locator('.ambio-branch-notice[data-kind="gone"]')
  await expect(notice).toContainText('spike/old-idea is no longer in Git')
  await expect(notice).toContainText('Renames a system to Engine')
  await notice.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: 'spike/old-idea' }])
  const merged = page.locator('.ambio-branch-notice[data-kind="merged"]')
  await expect(merged).toContainText("spike/old-idea's map is in main: 2 changes")
  await expect(notice).toHaveCount(0)

  await app.close()
  await launch({ gone: true })
  await page.locator('.ambio-branch-notice[data-kind="gone"]').getByRole('button', { name: 'Set aside' }).click()
  await expect.poll(() => dismissRequests).toEqual([{ workspaceId: 'demo', branch: 'spike/old-idea' }])
  await expect(page.locator('.ambio-branch-notice[data-kind="gone"]')).toHaveCount(0)
})
