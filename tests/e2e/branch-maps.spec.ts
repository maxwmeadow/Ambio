import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { captureZoomedControl, paintContrast } from './appearanceContrast'

// A map per branch and many live sessions (DECISIONS 2026-11-24): the Sessions
// list in the left drawer, switching the Floor to a session's branch map, and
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
    summary({ branch: 'codex/retry-checkout', rootIds: ['root_agent'], systems: ['sys_canvas'], renamed: { sys_canvas: 'Canvas Shell' }, mergeError: fixture.mergeError, into: fixture.mergeError ? 'main' : undefined }),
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
/** Without the one that asks, whose question brings a cursor of its own. */
const ONE_AT_WORK = MESSAGES.slice(0, 2)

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
    else if (url.pathname === '/api/branch-maps/resolve') { resolveRequests.push(json())
      const settled = new Set(json().choices.map((choice: { revision: string }) => choice.revision))
      fixture.conflicts = fixture.conflicts.filter(clash => !settled.has((clash as { revision: string }).revision)); body = { eventIds: [], into: 'main', from: 'codex/retry-checkout', applied: 1, conflicts: 0 } }
    else if (url.pathname === '/api/branch-maps/dismiss') { dismissRequests.push(json()); fixture.gone = false; body = { branch: json().branch } }
    else if (url.pathname === '/api/canvas/history') body = { messages: [...messages].reverse(), nextCursor: '', availableCount: messages.length }
    else if (url.pathname === '/api/agent/permission') body = { requests: [{ id: 'p1', workspaceId: 'demo', messageId: 't-migrate', hostId: 'antigravity-cli', title: 'Run npm run migrate', askedAt: now, expiresAt: now + 600_000 }].filter(ask => messages.some(message => message.id === ask.messageId)) }
    else if (url.pathname === '/api/agent/presence') body = { connections: [] }
    else if (url.pathname === '/api/checkouts/changes') body = { files: [], ignored: [] }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.reload()
  await skipAgentGuides(page)
  await expect(page.locator('.ambio-canvas-preparation')).toHaveCount(0)
  await expect(page.locator('.react-flow__node').first()).toBeAttached()
}

const sessionsButton = () => page.getByRole('group', { name: 'Left sidebar' }).getByRole('button', { name: /^Sessions/ })
const sessionList = () => page.getByRole('navigation', { name: 'Sessions in this project' })
const row = (id: string) => sessionList().locator(`[data-session="${id}"]`)
const openRow = (id: string) => row(id).locator('.ambio-session-row__open')

test.afterEach(async () => {
  await app?.close()
  if (home) rmSync(home, { recursive: true, force: true })
})

test('the Sessions button says what waits, and its list says how each session is doing and where', async () => {
  await launch()
  const button = sessionsButton()
  await expect(button).toHaveAccessibleName('Sessions, 1 waiting for you')
  // The one mark for sessions: a small dot, gold while an agent waits.
  await expect(button.locator('.ambio-drawer-buttons__dot')).toHaveAttribute('data-kind', 'alert')
  await expect(button).toHaveText('')
  await expect(page.getByRole('button', { name: 'Message agent', exact: true })).toHaveAttribute('aria-expanded', 'false')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'drawer-drawings.png') })
  await button.click()
  await expect(button).toHaveAccessibleName('Sessions')
  await expect(page.getByRole('complementary', { name: 'Sessions', exact: true })).toBeVisible()
  // The latest to say something first.
  await expect(sessionList().locator('.ambio-session-row__title')).toHaveText(['Retry failed checkout payments', 'Add the orders migration', 'Explain how the canvas draws'])
  await expect(openRow('t-retry')).toHaveAccessibleName('Retry failed checkout payments. Codex. Reply ready. On codex/retry-checkout, in its own worktree.')
  await expect(row('t-retry').locator('.ambio-session-row__unread')).toBeVisible()
  await expect(row('t-explain').locator('.ambio-session-row__working')).toBeVisible()
  await expect(row('t-migrate').locator('.ambio-session-row__asking')).toHaveText('1')
  await expect(openRow('t-migrate')).toHaveAttribute('title', /Waiting for you: Run npm run migrate/)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'drawer-sessions.png') })

  // The lit button closes the drawer; the buttons stay exactly where they were.
  const before = await button.boundingBox()
  await button.click()
  await expect(sessionList()).toBeHidden()
  await expect.poll(() => page.locator('[data-ambio-canvas]').first().evaluate(element => element.getBoundingClientRect().left)).toBe(0)
  expect(await button.boundingBox()).toEqual(before)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'drawer-closed.png') })
})

test('dark Sessions rows and drawer buttons stay legible at 150 percent interface zoom', async ({}, info) => {
  await launch()
  await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark', uiZoom: 1.5 }))
  await sessionsButton().click()
  const drawer = page.getByRole('complementary', { name: 'Sessions', exact: true })
  for (const id of ['t-retry', 't-migrate', 't-explain']) expect(await paintContrast(row(id).locator('.ambio-session-row__title'), drawer)).toBeGreaterThanOrEqual(4.5)
  expect(await paintContrast(row('t-migrate').locator('.ambio-session-row__asking'))).toBeGreaterThanOrEqual(4.5)
  await captureZoomedControl(page, drawer, info.outputPath('Sessions-150.png'))
})

test('a session is pinned, renamed and deleted from its row', async () => {
  await launch()
  await sessionsButton().click()
  const titles = sessionList().locator('.ambio-session-row__title')
  const menu = page.getByRole('menu')

  await openRow('t-explain').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Pin' }).click()
  await expect(titles.first()).toHaveText('Explain how the canvas draws')
  await expect(openRow('t-explain')).toHaveAccessibleName(/ Pinned\.$/)

  // The same menu from the keyboard's way in, the ⋯ button.
  await openRow('t-retry').hover()
  await sessionList().getByRole('button', { name: 'Actions for Retry failed checkout payments' }).click()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'drawer-row-menu.png') })
  await menu.getByRole('menuitem', { name: 'Rename…' }).click()
  await sessionList().getByRole('textbox', { name: 'Conversation name' }).fill('Payment retries')
  await page.keyboard.press('Enter')
  await expect(row('t-retry')).toContainText('Payment retries')

  // A working one cannot be deleted; a finished one asks first.
  await openRow('t-explain').click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Delete conversation…' })).toBeDisabled()
  await menu.getByRole('menuitem', { name: 'Unpin' }).click()
  await expect(titles.last()).toHaveText('Explain how the canvas draws')
  await openRow('t-retry').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Delete conversation…' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Payment retries and its messages will be removed.')
  const deleted = page.waitForRequest(request => request.method() === 'DELETE' || /delete/i.test(request.url()))
  await dialog.getByRole('button', { name: 'Delete conversation' }).click()
  expect((await deleted).url() + ((await deleted).postData() ?? '')).toContain('t-retry')
  await expect(dialog).toHaveCount(0)
})

test('sessions start on the left and only the open conversation is on the right', async () => {
  await launch()
  await sessionsButton().click()
  const panel = page.getByRole('complementary', { name: 'Agent inbox' })
  await openRow('t-explain').click()
  await expect(panel.getByRole('heading', { name: 'Explain how the canvas draws' })).toBeVisible()
  await expect(openRow('t-explain')).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'New conversation', exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'New conversation' }).first()).toBeVisible()
  await expect(panel.getByRole('textbox').first()).toBeFocused()
  const first = sessionList().locator('.ambio-session-row').first()
  await expect(first).toHaveText('New conversation')
  await expect(first).toHaveAttribute('data-selected', 'true')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'drawer-new.png') })
  // Its command works with the list closed and the panel folded away.
  await sessionsButton().click()
  await openRow('t-explain').waitFor({ state: 'hidden' })
  await panel.getByRole('button', { name: 'Close agent inbox' }).click()
  await expect(panel).toBeHidden()
  await page.keyboard.press('Control+Shift+N')
  await expect(panel.getByRole('heading', { name: 'New conversation' }).first()).toBeVisible()
})

test('Code has the same drawer, and remembers its own list', async () => {
  await launch()
  await sessionsButton().click()
  const view = page.getByRole('group', { name: 'Workspace view' })
  await view.getByRole('button', { name: 'Code', exact: true }).click()
  const explorer = page.getByRole('complementary', { name: 'Editor explorer' })
  const buttons = page.locator('.source-preview-dialog').getByRole('group', { name: 'Left sidebar' })
  await expect(explorer.getByRole('region', { name: 'Systems' })).toBeVisible()
  await buttons.getByRole('button', { name: /^Sessions/ }).click()
  const list = explorer.getByRole('navigation', { name: 'Sessions in this project' })
  await expect(list).toBeVisible()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'code-sessions.png') })
  await buttons.getByRole('button', { name: 'Files' }).click()
  await expect(explorer.getByRole('region', { name: 'Files' })).toBeVisible()
  await buttons.getByRole('button', { name: 'Files' }).click()
  await expect.poll(async () => (await explorer.boundingBox())?.width ?? 0).toBe(0)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'code-closed.png') })
  await view.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(page.locator('.ambio-map-workspace').getByRole('navigation', { name: 'Sessions in this project' })).toBeVisible()
  await page.reload()
  await expect(page.locator('.ambio-map-workspace').getByRole('navigation', { name: 'Sessions in this project' })).toBeVisible()
  await view.getByRole('button', { name: 'Code', exact: true }).click()
  await expect.poll(async () => (await explorer.boundingBox())?.width ?? 0).toBe(0)
})

test('the properties panel docks beside the agent panel and moves the map controls', async () => {
  await launch()
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    store.getState().setInspectedNode(store.getState().systems[0].id)
  })
  const properties = page.locator('.ambio-detail-panel')
  await expect(properties).toBeVisible()
  await page.waitForTimeout(400)
  const left = async (selector: string) => (await page.locator(selector).first().boundingBox())!
  const panel = await left('.ambio-detail-panel')
  for (const selector of ['.ambio-canvas-minimap', '.ambio-canvas-view__fader']) {
    const box = await left(selector)
    expect(box.x + box.width, selector).toBeLessThanOrEqual(panel.x + 1)
  }
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'properties-docked.png') })

  // The agent panel too: properties docks beside it, never under it.
  await sessionsButton().click()
  await openRow('t-explain').click()
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(inbox).toBeVisible()
  await page.waitForTimeout(400)
  const agent = (await inbox.boundingBox())!
  const docked = await left('.ambio-detail-panel')
  expect(docked.x + docked.width).toBeLessThanOrEqual(agent.x + 1)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'properties-and-agent.png') })
})

test('a conversation at work has one pointer: level with its row, on what it touches, and gone when its turn ends', async () => {
  await launch({}, ONE_AT_WORK)
  await sessionsButton().click()
  const strip = page.getByRole('complementary', { name: 'Sessions', exact: true })
  const square = row('t-explain').locator('.ambio-session-row__logo')
  await expect(square).toBeVisible()
  const step = (fields: Record<string, unknown>) => page.evaluate(fields => {
    const store = (window as any).__ambioGraphStore
    store.getState().applyAgentFileStep({ workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', at: Date.now(), itemId: String(Math.random()), targets: [], ...fields })
  }, fields)

  // It is there from the start, before the agent touches anything.
  const cursor = page.locator('.ambio-agent-cursor')
  const pointer = cursor.locator('.ambio-agent-cursor__pointer')
  const tag = page.getByRole('button', { name: /^Claude, Explain how the canvas draws: / })
  await expect(cursor).toHaveCount(1)
  await expect(tag).toHaveText(/^(Starting|Thinking)/)
  await expect.poll(async () => Math.abs((await pointer.boundingBox())!.y - (await square.boundingBox())!.y)).toBeLessThan(20)
  const from = (await strip.boundingBox())!
  expect((await pointer.boundingBox())!.x).toBeGreaterThanOrEqual(from.x + from.width - 1)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'pointer-starting.png') })

  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await step({ targets: [{ path, operation: 'read' }], phase: 'running' })
  await expect(tag).toHaveAccessibleName(/: Reading /)
  await page.waitForTimeout(1100)
  // It edits another file: the change waits until the pointer lands on it.
  const other = await page.evaluate(() => {
    const files = (window as any).__ambioGraphStore.getState().files
    return { id: files[files.length - 1].id, path: files[files.length - 1].path, lines: files[files.length - 1].lineCount ?? 0 }
  })
  await step({ itemId: 'edit', targets: [{ path: other.path, operation: 'edit' }], phase: 'running' })
  await page.evaluate(other => {
    const store = (window as any).__ambioGraphStore
    const file = store.getState().files.find((candidate: { id: string }) => candidate.id === other.id)
    store.getState().applyDbPatch({ type: 'file:updated', payload: { file: { ...file, lineCount: other.lines + 7 }, change: 'updated', animate: true } })
  }, other)
  const lines = () => page.evaluate(id => (window as any).__ambioGraphStore.getState().files.find((candidate: { id: string }) => candidate.id === id).lineCount ?? 0, other.id)
  expect(await lines()).toBe(other.lines)
  await expect.poll(lines, { timeout: 3000 }).toBe(other.lines + 7)
  await step({ itemId: 'edit', counts: [{ path: 'src/last.ts', added: 24, removed: 6 }] })
  await expect(tag).toContainText('+24 \u22126')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'pointer-editing.png') })

  // The turn ends: it says so where it is, then it is gone.
  await page.waitForTimeout(600)
  const at = (await pointer.boundingBox())!
  await step({ ended: true })
  await expect(tag).toHaveText('Done, 1 file changed')
  const over = (await pointer.boundingBox())!
  expect(Math.abs(over.x - at.x) + Math.abs(over.y - at.y)).toBeLessThan(2)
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

  await step('t-explain', 'claude-code', { thinking: true })
  await step('t-migrate', 'antigravity-cli', { thinking: true })
  await expect(tags).toHaveCount(2)
  await page.waitForTimeout(1500)
  await expect.poll(apart).toBe(true)
  // Clear of the drawer buttons.
  const strip = (await page.getByRole('group', { name: 'Left sidebar' }).boundingBox())!
  for (const index of [0, 1]) expect(overlap((await tags.nth(index).boundingBox())!, strip)).toBe(false)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursors-thinking-apart.png') })

  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await step('t-explain', 'claude-code', { targets: [{ path, operation: 'read' }], phase: 'running' })
  await step('t-migrate', 'antigravity-cli', { targets: [{ path, operation: 'edit' }], phase: 'running' })
  await page.waitForTimeout(1200)
  await expect.poll(apart).toBe(true)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursors-same-file.png') })
  // Every line of a tag is whole: nothing is cut at the bottom.
  for (const part of await page.locator('.ambio-agent-cursor__face > span').all()) {
    expect(await part.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
  }
})

test('a system an agent makes appears where its pointer lands; one it removes dissolves once the pointer is there', async () => {
  await launch({}, ONE_AT_WORK)
  const store = (code: string, arg?: unknown) => page.evaluate(({ code, arg }) => new Function('store', 'arg', code)((window as any).__ambioGraphStore, arg), { code, arg })
  const thought = { workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', itemId: 'th', targets: [], thinking: true }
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
  const dot = (await cursor.locator('.ambio-agent-cursor__pointer').boundingBox())!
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

  // A file with no place on the map: it is named, and the pointer stays where it was.
  await page.waitForTimeout(1200)
  const stays = (await cursor.locator('.ambio-agent-cursor__pointer').boundingBox())!
  await store("store.getState().applyAgentFileStep({ workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code', itemId: 'new', at: Date.now(), phase: 'running', targets: [{ path: '/elsewhere/brand-new.ts', operation: 'read' }] })")
  await expect(page.getByRole('button', { name: /^Claude, Explain how the canvas draws: Reading brand-new\.ts/ })).toBeVisible()
  const still = (await cursor.locator('.ambio-agent-cursor__pointer').boundingBox())!
  expect(Math.abs(still.x - stays.x) + Math.abs(still.y - stays.y)).toBeLessThan(2)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursor-off-map.png') })
})

test('a fast agent\'s burst is gathered into its next stop: every change shows within moments', async () => {
  test.setTimeout(90_000)
  await launch({}, ONE_AT_WORK)
  const store = (code: string, arg?: unknown) => page.evaluate(({ code, arg }) => new Function('store', 'arg', code)((window as any).__ambioGraphStore, arg), { code, arg })
  // Every node that starts to enter or show an edit.
  await page.evaluate(() => {
    const w = window as any
    w.__reveals = []
    const seen = new Map()
    w.__ambioGraphStore.subscribe((state: any) => {
      for (const [id, fx] of Object.entries<any>(state.nodeFx)) if ((fx.kind === 'enter' || fx.kind === 'edit') && seen.get(id) !== fx.key) {
        seen.set(id, fx.key)
        w.__reveals.push({ id, kind: fx.kind })
      }
    })
  })
  const files = await store("return store.getState().files.filter(f => f.systemId).slice(0, 3).map(f => ({ id: f.id, path: f.path, file: f }))")
  const base = await store("return store.getState().systems.find(x => !x.parentId)")
  const step = { workspaceId: 'demo', threadId: 't-explain', agent: 'claude-code' }
  await store("store.getState().applyAgentFileStep({ ...arg, itemId: 'go', at: Date.now(), targets: [], thinking: true })", step)
  // The whole burst lands in about 200 ms, the way a very fast model works.
  for (let index = 0; index < 3; index++) {
    const system = { ...base, id: `sys_fast_${index}`, name: `Fast ${index}`, parentId: null }
    await store("store.getState().applyDbPatch({ type: 'system:upserted', payload: arg })", system)
    await store("store.getState().applyAgentAction({ id: 500 + arg.index, workspaceId: 'demo', ts: Date.now(), agent: 'claude-code', threadId: 't-explain', tool: 'edit_systems', kind: 'write', summary: 'Created ' + arg.name, targets: [arg.id], durationMs: 1, status: 'ok' })", { ...system, index })
    const file = files[index]
    await store("store.getState().applyAgentFileStep({ ...arg.step, itemId: 'e' + arg.index, at: Date.now(), phase: 'running', targets: [{ path: arg.file.path, operation: 'edit' }] })", { step, file, index })
    await store("store.getState().applyDbPatch({ type: 'file:updated', payload: { file: { ...arg.file.file, lineCount: (arg.file.file.lineCount ?? 0) + 9 }, change: 'updated', animate: true } })", { file })
  }
  // The first stop, then one for all the rest: never a queue acted out long after.
  await expect.poll(() => page.evaluate(() => new Set((window as any).__reveals.map((item: any) => `${item.kind} ${item.id}`)).size), { timeout: 5_000 }).toBeGreaterThanOrEqual(6)
  await expect(page.locator('.ambio-agent-cursor')).toHaveCount(1)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'burst-end.png') })
})

test('a session on another branch opens its conversation and swaps the Floor to its map', async () => {
  await launch()
  await sessionsButton().click()
  // The Floor says which map it shows once there is more than one.
  await expect(page.locator('.ambio-floor-branch')).toContainText('Map')
  await expect(page.locator('.ambio-floor-branch')).toContainText('main')
  await openRow('t-retry').click()
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_agent' }])
  const veil = page.getByRole('status').filter({ hasText: /Switching from|Now showing its map/ })
  await expect(veil).toContainText('codex/retry-checkout')
  const panel = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Payments now retry three times.')
  await expect(page.locator('.ambio-floor-branch')).toContainText('codex/retry-checkout', { timeout: 10_000 })
  await expect(page.locator('.ambio-floor-branch')).toContainText('over main')
  await expect(veil).toHaveCount(0, { timeout: 5_000 })
  await expect(row('t-retry')).toHaveAttribute('data-selected', 'true')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-switched.png') })

  // The migration works on main, now another branch's map: opening it brings main's map back.
  focusRequests = []
  await openRow('t-migrate').click()
  await expect(panel).toContainText('Add the orders migration')
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_demo' }])
  await expect(page.locator('.ambio-floor-branch')).toContainText('main', { timeout: 10_000 })
  // A session on the Floor's branch opens without moving the Floor.
  focusRequests = []
  await openRow('t-explain').click()
  await expect(panel).toContainText('Explain how the canvas draws')
  await page.waitForTimeout(400)
  expect(focusRequests).toEqual([])
})

test('the branch menu moves the Floor to another map, saying so clear of the map controls', async () => {
  await launch()
  await expect(page.locator('.ambio-floor-branch')).toContainText('main')
  // The new map takes a moment, as a real project's does.
  let hold = true
  await page.route('**/api/branch-maps?**', async route => {
    while (hold) await new Promise(resolve => setTimeout(resolve, 50))
    await route.fallback()
  })
  await page.keyboard.press('ControlOrMeta+Shift+B')
  await page.getByRole('dialog', { name: 'Branches and worktrees' }).getByRole('button', { name: 'Show on the Floor' }).click()
  await page.keyboard.press('Escape')
  const notice = page.locator('.ambio-map-switch')
  await expect(notice).toContainText('codex/retry-checkout')
  await expect(notice).toContainText('Switching from main')
  await expect(page.locator('.ambio-floor-branch')).toHaveCount(0)
  await page.waitForTimeout(400)
  if (SHOTS) for (const colorScheme of ['light', 'dark'] as const) {
    await page.evaluate(theme => { document.documentElement.style.colorScheme = theme }, colorScheme)
    await page.screenshot({ path: join(SHOTS, `map-switching-${colorScheme}.png`) })
  }
  const box = (await notice.boundingBox())!
  const controls = (await page.locator('.react-flow__minimap').first().boundingBox())!
  expect(box.y).toBeGreaterThan(controls.y + controls.height)
  hold = false
  await expect(notice).toContainText('Now showing its map')
  await expect(page.locator('.ambio-floor-branch')).toContainText('over main', { timeout: 10_000 })
  await expect(notice).toHaveCount(0)
  await page.waitForTimeout(300)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'map-label-dark.png') })
})

const CLASH = (id: string, ours: string, theirs: string) => ({ into: 'main', from: 'codex/retry-checkout', subject: 'file', id, label: id,
  keys: [`f/${id}`], revision: `r-${id}`, ours: `in ${ours}`, theirs: `in ${theirs}`, oursId: 'sys_canvas', theirsId: 'sys_daemon' })
const CLASHES = [CLASH('src/GearSection.cs', 'Ridge Settings', 'Gear Panel'), CLASH('src/RiverCurves.cs', 'River Networks', 'Smooth Shorelines'),
  CLASH('src/RiverFords.cs', 'River Networks', 'Shallow Crossings'), CLASH('src/RiverPlanner.cs', 'River Networks', 'River Planning')]

test('a map clash is settled in the table above the map button, pick by pick or a side at once', async () => {
  await launch({ conflicts: CLASHES })
  const button = page.locator('button.ambio-floor-branch')
  await expect(button).toContainText('4 files to place')
  const chevron = button.locator('.ambio-chevron')
  await expect(chevron).toHaveAttribute('data-direction', 'right')
  await button.click()
  // It faces what it opened, above it.
  await expect(chevron).toHaveAttribute('data-direction', 'up')
  const table = page.getByRole('table', { name: 'Map clash between main and codex/retry-checkout' })
  await expect(table.getByRole('row')).toHaveCount(5)
  expect((await table.boundingBox())!.y).toBeLessThan((await button.boundingBox())!.y)
  const fords = table.getByRole('row').filter({ hasText: 'RiverFords.cs' })
  await fords.getByRole('button', { name: 'Shallow Crossings' }).click()
  await expect.poll(() => resolveRequests).toEqual([{ workspaceId: 'demo', into: 'main', actor: { kind: 'human' }, choices: [{ keys: ['f/src/RiverFords.cs'], revision: 'r-src/RiverFords.cs', choice: 'theirs' }] }])
  // What was picked stays, highlighted, while the rest waits.
  await expect(fords.getByRole('button', { name: 'Shallow Crossings' })).toHaveAttribute('aria-pressed', 'true')
  await expect(button).toContainText('3 files to place')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'map-clash.png') })
  await table.getByRole('button', { name: "Take all of main's" }).click()
  await expect.poll(() => resolveRequests.length).toBe(2)
  expect((resolveRequests[1] as { choices: unknown[] }).choices).toHaveLength(3)
  await expect(button).not.toContainText('to place')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(table).toHaveCount(0)
})

test('a map clash is given to a conversation, with the clash attached and the request written', async () => {
  await launch({ conflicts: CLASHES })
  const button = page.locator('button.ambio-floor-branch')
  await button.click()
  await page.getByRole('button', { name: 'Give to an agent' }).click()
  const menu = page.getByRole('menu', { name: 'Give to an agent' })
  // Whoever made the branch comes first.
  await expect(menu.getByRole('menuitem').first()).toHaveText(/Retry failed checkout payments.*made this branch/)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'map-clash-give.png') })
  await menu.getByRole('menuitem').first().click()
  const panel = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(panel.getByRole('heading', { name: 'Retry failed checkout payments' })).toBeVisible()
  await expect(panel.locator('.ambio-inbox__chip-open').filter({ hasText: 'Map clash, 4 files' })).toBeVisible()
  await expect(panel.getByRole('textbox').first()).toHaveValue("Place these files where they belong. Ask me if you can't tell.")
  await expect(page.getByRole('table')).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'map-clash-given.png') })
  // The chip opens the table again; taken off, it can be attached from the box like any context.
  await panel.locator('.ambio-inbox__chip-open').filter({ hasText: 'Map clash' }).click()
  await expect(page.getByRole('table')).toBeVisible()
  await panel.getByRole('button', { name: 'Remove Map clash, 4 files from message' }).click()
  await panel.getByRole('button', { name: /Attach/ }).first().click()
  await panel.getByRole('option', { name: /Map clash, 4 files/ }).click()
  await expect(panel.locator('.ambio-inbox__chip-open').filter({ hasText: 'Map clash, 4 files' })).toBeVisible()
})

test('a nested recovery and conflict target the exact reviewed version', async () => {
  await launch({ nested: true, gone: true, conflicts: [{
    into: 'api / main', from: 'api / checkout', subject: 'system', id: 'sys_daemon', label: 'Payments',
    keys: ['s/sys_daemon/name'], revision: 'api-version', ours: 'named Payments', theirs: 'named Orders',
  }] })
  await page.locator('button.ambio-floor-branch').click()
  const recovery = page.locator('.ambio-branch-notice[data-kind="gone"]').filter({ hasText: 'Later draft' })
  await recovery.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: 'web / previous checkout', revision: 'version-1' }])
  await page.getByRole('table').getByRole('button', { name: 'Named Payments' }).click()
  await expect.poll(() => resolveRequests).toEqual([{ workspaceId: 'demo', into: 'api / main', actor: { kind: 'human' }, choices: [{ keys: ['s/sys_daemon/name'], revision: 'api-version', choice: 'ours' }] }])
})

test('a background merge failure is visible without claiming success', async () => {
  await launch({ mergeError: 'Two systems would be named Billing. Rename one and try again.' })
  const button = page.locator('button.ambio-floor-branch'), notice = page.locator('.ambio-branch-notice[data-kind="error"]')
  // It stays on the map's own button, and covers nothing until it is opened.
  await expect(button).toContainText('Merge paused')
  await expect(notice).toHaveCount(0)
  if (SHOTS) {
    await page.emulateMedia({ colorScheme: null }); await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' })); await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, 'merge-paused.png') })
  }
  await button.click()
  if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: join(SHOTS, 'merge-paused-open.png') }) }
  await expect(notice).toContainText('Map merge paused')
  await expect(notice).toContainText('codex/retry-checkout into main')
  await expect(notice).toContainText('Rename one and try again.')
  await expect(page.locator('.ambio-lane[data-kind="notice"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(notice).toHaveCount(0)
  await expect(button).toBeFocused()
  await expect(button).toContainText('Merge paused')
  // What still waits can be brought in by hand, where the notice says it goes.
  await button.click()
  await notice.getByRole('button', { name: 'Bring them in now' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: 'codex/retry-checkout', into: 'main' }])
})

test('a previous map can be recovered without selecting the new branch with its name', async () => {
  const previousMap = 'archive:1234:codex/retry-checkout'
  await launch({ gone: true, previousMap })
  await page.locator('button.ambio-floor-branch').click()
  const notice = page.locator('.ambio-branch-notice[data-kind="gone"]')
  await expect(notice).toContainText('Previous map')
  await expect(notice).toContainText('previous codex/retry-checkout')
  await expect(notice).not.toContainText('archive:')
  await notice.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: previousMap }])
  await expect(notice).toHaveCount(0)
})

test('a branch Git no longer has can bring its map in or be set aside', async () => {
  await launch({ gone: true })
  await page.locator('button.ambio-floor-branch').click()
  const notice = page.locator('.ambio-branch-notice[data-kind="gone"]')
  await expect(notice).toContainText('spike/old-idea is no longer in Git')
  await expect(notice).toContainText('Renames a system to Engine')
  await notice.getByRole('button', { name: 'Bring them in' }).click()
  await expect.poll(() => mergeRequests).toEqual([{ workspaceId: 'demo', branch: 'spike/old-idea' }])
  const merged = page.locator('.ambio-lane[data-kind="notice"]')
  await expect(merged).toContainText("spike/old-idea's map is in main 2 changes.")
  await expect(notice).toHaveCount(0)

  await app.close()
  await launch({ gone: true })
  await page.locator('button.ambio-floor-branch').click()
  await page.locator('.ambio-branch-notice[data-kind="gone"]').getByRole('button', { name: 'Set aside' }).click()
  await expect.poll(() => dismissRequests).toEqual([{ workspaceId: 'demo', branch: 'spike/old-idea' }])
  await expect(page.locator('.ambio-branch-notice[data-kind="gone"]')).toHaveCount(0)
})

test('an agent asks on its own cursor, and by a notice only while its map is out of sight', async () => {
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  let decided: unknown
  await page.route(/\/api\/agent\/permission\/decide$/, route => { decided = route.request().postDataJSON(); return route.fulfill({ json: {} }) })
  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await page.evaluate(path => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 't-migrate', agent: 'antigravity-cli', at: Date.now(), itemId: 'i1', targets: [{ path, operation: 'read' }], phase: 'running' }), path)
  const cursor = page.locator('.ambio-agent-cursor[data-asking]')
  await expect(cursor).toContainText('Run npm run migrate')
  await expect(cursor.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  // Said once: here, not at the top as well.
  await page.waitForTimeout(500)
  await expect(page.locator('.ambio-lane')).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'cursor-asking.png') })
  await cursor.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect.poll(() => decided).toEqual({ workspaceId: 'demo', id: 'p1', decision: 'allow' })
  await expect(page.locator('.ambio-agent-cursor[data-asking]')).toHaveCount(0)
})

test('a notice reads the same whether the map is wide, narrow or closed', async () => {
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  const path = await page.evaluate(() => (window as any).__ambioGraphStore.getState().files[0].path)
  await page.evaluate(path => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 't-migrate', agent: 'antigravity-cli', at: Date.now(), itemId: 'i1', targets: [{ path, operation: 'read' }], phase: 'running' }), path)
  await expect(page.locator('.ambio-agent-cursor[data-asking]')).toContainText('Run npm run migrate')
  const lane = page.locator('.ambio-lane')
  await page.waitForTimeout(500)
  await expect(lane).toHaveCount(0)
  if (!await page.getByRole('complementary', { name: 'Agent inbox' }).isVisible()) await page.getByRole('button', { name: /^Message agent/ }).click()
  // Its own conversation asks in itself; another one is open here.
  await page.keyboard.press('ControlOrMeta+Shift+N')
  const divider = page.getByRole('separator', { name: 'Resize the agent panel' })
  const drawer = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.ambio-project-workbench')!).getPropertyValue('--drawer-inset')) || 0)
  const dragTo = async (x: number) => {
    const box = (await divider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(x, box.y + 200, { steps: 8 })
    await page.mouse.up()
  }
  const inWindow = async () => {
    // Asked here now: the cursor has no room to ask on a map this narrow, or none at all.
    await expect(lane).toContainText('Run npm run migrate')
    await expect(page.locator('.ambio-agent-cursor[data-asking]')).toHaveCount(0)
    const box = (await lane.boundingBox())!, width = await page.evaluate(() => innerWidth)
    // Once: the conversation open here is not the one that asks.
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(1)
    expect(box.x).toBeGreaterThanOrEqual(drawer)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.height).toBeLessThan(90)
    // On top of whatever it is over: a press reaches it.
    const allow = lane.getByRole('button', { name: 'Allow', exact: true })
    await allow.click({ trial: true })
  }
  await dragTo(drawer + 262)
  await expect(page.locator('.ambio-project-workbench')).toHaveAttribute('data-map-narrow', '')
  await expect(page.locator('.ambio-project-workbench')).not.toHaveAttribute('data-map-collapsed', '')
  await inWindow()
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/notice-narrow-map.png' })
  await dragTo(drawer + 5)
  await expect(page.locator('.ambio-project-workbench')).toHaveAttribute('data-map-collapsed', '')
  await inWindow()
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/notice-closed-map.png' })
})

test('a long team list shows ten tasks at a time, and started sessions list the latest first', async () => {
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  await app.evaluate(({ BrowserWindow }, at) => {
    const member = { client: 'codex' }
    const sessions = [{
      id: 's1', workspaceId: 'demo', createdAt: at - 9e6, updatedAt: at,
      team: { id: 'team', name: 'Builders', lead: { candidates: [member] }, roles: [{ id: 'executor', name: 'Executor', purpose: '', candidates: [member] }] },
      lead: { threadId: 't-retry', candidate: 0, member },
      tasks: Array.from({ length: 39 }, (_, index) => ({
        id: `task${index}`, role: 'executor', roleName: 'Executor', title: `Task ${index + 1}`, brief: '', isolation: 'shared', state: index === 0 ? 'working' : 'done',
        attempts: [], delivered: true, createdAt: at - (index + 2) * 60_000, updatedAt: at - (index + 1) * 60_000,
      })),
    }]
    const window = BrowserWindow.getAllWindows()[0]
    window.webContents.send('team-sessions:changed', { workspaceId: 'demo', sessions })
    window.webContents.send('session-links:changed', { workspaceId: 'demo', links: [{ id: 't-explain', parentId: 't-retry' }, { id: 't-migrate', parentId: 't-retry' }] })
  }, now)
  const list = sessionList()
  if (!await list.isVisible()) await page.getByRole('button', { name: /^Sessions/ }).first().click()
  await list.getByRole('button', { name: /^1 of 39 team tasks working/ }).click()
  const tasks = list.locator('.ambio-session-team__tasks .ambio-session-row')
  await expect(tasks).toHaveCount(10)
  await expect(tasks.first()).toContainText('Task 1')
  // Its rows slide open.
  await expect.poll(() => tasks.last().evaluate(row => row.getAnimations({ subtree: true }).length + (row.closest('.ambio-session-team')?.getAnimations({ subtree: true }).length ?? 0))).toBe(0)
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'test-results/team-list-paged.png' })
  await list.getByRole('button', { name: 'Show 10 more of 29' }).click()
  await expect(tasks).toHaveCount(20)
  await list.getByRole('button', { name: 'Show 10 more of 19' }).click()
  await list.getByRole('button', { name: 'Show 9 more' }).click()
  await expect(tasks).toHaveCount(39)
  await expect(list.getByRole('button', { name: /^Show \d+ more/ })).toHaveCount(0)
  // Migrate spoke last, so it is above Explain, which started before it.
  const nested = await list.locator('[data-session="t-explain"], [data-session="t-migrate"]').evaluateAll(rows => rows.map(row => row.getAttribute('data-session')))
  expect(nested).toEqual(['t-migrate', 't-explain'])
})
