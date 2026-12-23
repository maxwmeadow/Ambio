import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { skipAgentGuides } from './agentGuides'
import { canvasViewportSettled } from './canvasComponentCounts'
import { appWindow } from './appWindow'

// The branch chip, its Checkouts popover and collision marks on systems
// (docs/GIT_AND_PROJECT_SHAPES.md "The experience"), against the fixture
// graph with archd's /api/checkouts answered here.

let app: ElectronApplication
let page: Page
let e2eHome: string

const SHOTS = process.env.AMBIO_E2E_SHOTS

function checkout(overrides: Record<string, unknown> = {}) {
  return {
    rootId: 'root_demo', path: '/code/ambio', branch: 'main', headCommit: '9fc31ab4470e', headState: 'commit',
    isPrimary: true, isFocused: true, changedFiles: 0, ahead: 0, behind: 0, agents: [],
    touchedSystems: 0, collidingSystems: 0, overlay: [], ...overrides,
  }
}

const PARALLEL = {
  workspaceId: 'demo',
  vcs: 'git',
  checkouts: [
    checkout({ changedFiles: 2, ahead: 1, upstream: 'origin/main', touchedSystems: 1, collidingSystems: 1 }),
    checkout({
      rootId: 'root_agent', path: '/home/dev/.codex/worktrees/a1b2/ambio', branch: 'codex/retry-checkout',
      headCommit: 'b81e2f0c991a', isPrimary: false, isFocused: false, isAmbioRun: true, changedFiles: 4,
      agents: [{ sessionId: 's1', agent: 'codex', goal: 'Retry failed checkout payments', startedAt: 1 }],
      touchedSystems: 2, collidingSystems: 1,
      overlay: [
        { path: 'src/renderer/canvas/AmbioCanvas.tsx', change: 'modified', fileId: 'file_canvas', systemId: 'sys_canvas' },
        { path: 'src/renderer/store/graphStore.ts', change: 'deleted', fileId: 'file_store', systemId: 'sys_canvas' },
        { path: 'src/renderer/canvas/RetryBanner.tsx', change: 'added', systemId: 'sys_canvas' },
      ],
    }),
  ],
  collisions: [{
    systemId: 'sys_canvas', systemName: 'Canvas', branches: [
      { rootId: 'root_demo', branch: 'main', files: ['src/renderer/canvas/AmbioCanvas.tsx'], claims: [] },
      { rootId: 'root_agent', branch: 'codex/retry-checkout', files: ['src/renderer/canvas/AmbioCanvas.tsx', 'src/renderer/store/graphStore.ts'], claims: [{ title: 'Canvas now calls Retry Worker' }] },
    ],
  }],
}

const REVIEW = {
  workspaceId: 'demo', rootId: 'root_agent', branch: 'codex/retry-checkout', headCommit: 'b81e2f0c991a',
  base: 'main', baseCommit: '9fc31ab4470e', files: 3,
  claims: [
    { id: 'c1', kind: 'new_coupling', title: 'Canvas Renderer now depends on Job Queue', subtitle: 'AmbioCanvas.tsx imports retry.ts', severity: 3, score: 1, actor: 'agent', ts: 1, createsCycle: false, internal: false, focusSystemIds: ['sys_canvas'], evidence: [] },
    { id: 'c2', kind: 'files_added', title: 'Canvas Renderer gained RetryBanner.tsx', subtitle: '1 new file', severity: 1, score: 0.5, actor: 'agent', ts: 2, createsCycle: false, internal: false, focusSystemIds: ['sys_canvas'], evidence: [] },
  ],
}

const REPOS = {
  workspaceId: 'demo', vcs: 'repos', collisions: [],
  checkouts: [checkout({ branch: '', headCommit: '', headState: 'none' })],
  repositories: [
    { folder: 'web', frameId: 'sys_canvas', branch: 'redesign', headCommit: 'abc1234', headState: 'commit', changedFiles: 1, ahead: 0, behind: 0 },
    { folder: 'services/api', branch: 'main', headCommit: 'def5678', headState: 'commit', changedFiles: 0, ahead: 2, behind: 0, upstream: 'origin/main' },
  ],
}

const PLAIN = {
  workspaceId: 'demo', vcs: 'none', collisions: [],
  checkouts: [checkout({ branch: '', headCommit: '', headState: 'none' })],
}

let focusRequests: unknown[] = []
let runRequests: Array<{ path: string; body: unknown }> = []
let syncRequests: unknown[] = []
let remoteRequests: unknown[] = []
let changesRequests = 0
// The Floor's checkout's changed files, as /api/checkouts/changes answers;
// staging and committing change them like Git would.
let changes: Array<{ path: string; staged?: string; unstaged?: string; untracked?: boolean }> = []
let commitRequests: unknown[] = []
let createRequests: Array<{ relPath: string; systemId: string }> = []
const CHANGES = () => [
  { path: 'src/renderer/canvas/AmbioCanvas.tsx', unstaged: 'M' },
  { path: 'notes/plan.md', unstaged: 'U', untracked: true },
]

async function launch(checkouts: unknown) {
  let snapshotState = structuredClone(checkouts) as typeof PARALLEL & { recovery?: { locks: string[] } }
  focusRequests = []
  runRequests = []
  syncRequests = []
  remoteRequests = []
  changesRequests = 0
  changes = CHANGES()
  commitRequests = []
  createRequests = []
  const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...env } = process.env
  e2eHome = mkdtempSync(join(tmpdir(), 'ambio-e2e-home-'))
  mkdirSync(join(e2eHome, 'AppData', 'Roaming'), { recursive: true })
  mkdirSync(join(e2eHome, 'AppData', 'Local'), { recursive: true })
  const root = join(e2eHome, 'ambio-e2e')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), '{ "name": "ambio-e2e" }\n')
  mkdirSync(join(e2eHome, '.ambio'), { recursive: true })
  writeFileSync(join(e2eHome, '.ambio', 'projects.json'), JSON.stringify([{
    id: 'demo', name: 'Ambio Canvas Fixture', rootPath: root, ignoredPaths: [], languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 }, openedAt: 2,
  }]))
  app = await electron.launch({
    // HOME does not move Electron's profile on macOS, and open tabs are kept there.
    args: [`--user-data-dir=${join(e2eHome, 'profile')}`, '.'],
    env: { ...env, AMBIO_E2E: '1', AMBIO_E2E_ROOT: root, HOME: e2eHome, USERPROFILE: e2eHome, APPDATA: join(e2eHome, 'AppData', 'Roaming'), LOCALAPPDATA: join(e2eHome, 'AppData', 'Local') },
  })
  page = await appWindow(app)
  // A view that fails to draw only says so on the page; the log has why.
  page.on('console', message => { if (message.type() === 'error' && message.text().includes('[ErrorBoundary]')) console.log(message.text()) })
  await skipAgentGuides(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
    const url = route.request().url()
    if (url.includes('/api/checkouts/focus')) focusRequests.push(route.request().postDataJSON())
    if (url.includes('/api/checkouts/recovery')) {
      runRequests.push({ path: '/api/checkouts/recovery', body: route.request().postDataJSON() })
      delete snapshotState.recovery
    }
    if (url.includes('/api/checkouts/sync')) {
      const request = route.request().postDataJSON()
      syncRequests.push(request)
      const focused = snapshotState.checkouts[0] as any
      if (request.action === 'fetch' && focused) focused.fetchedAt = Date.now()
      if (request.action === 'publish' && focused) focused.upstream = `${request.remote || focused.publishRemote}/${focused.branch}`
    }
    for (const path of ['/api/checkouts/finish', '/api/checkouts/switch', '/api/checkouts/branches/delete']) {
      if (url.includes(path)) runRequests.push({ path, body: route.request().postDataJSON() })
    }
    if (url.includes('/api/checkouts/init')) {
      const request = route.request().postDataJSON()
      runRequests.push({ path: '/api/checkouts/init', body: request })
      snapshotState = {
        ...snapshotState,
        vcs: 'git',
        checkouts: [checkout({ branch: request.branch || 'main', headCommit: '', headState: 'unborn', changedFiles: changes.length })],
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ branch: request.branch || 'main', headState: 'unborn' }) })
      return
    }
    if (url.includes('/api/checkouts/remotes')) {
      const request = route.request().postDataJSON()
      remoteRequests.push(request)
      const focused = snapshotState.checkouts[0] as any
      const currentRemotes: Array<{ name: string; url: string }> = Array.isArray(focused.remotes) ? [...focused.remotes] : []
      if (request.action === 'add') currentRemotes.push({ name: request.name, url: request.url })
      else if (request.action === 'set-url') {
        const entry = currentRemotes.find(item => item.name === request.name)
        if (entry) entry.url = request.url
      } else if (request.action === 'remove') {
        const idx = currentRemotes.findIndex(item => item.name === request.name)
        if (idx >= 0) currentRemotes.splice(idx, 1)
      }
      focused.remotes = currentRemotes
      focused.publishRemote = currentRemotes.length === 1 ? currentRemotes[0].name : currentRemotes.some(item => item.name === 'origin') ? 'origin' : ''
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ remotes: currentRemotes }) })
      return
    }
    // Creating a file answers with the file as the map would hold it.
    if (route.request().method() === 'POST' && url.endsWith('/api/files')) {
      const request = route.request().postDataJSON()
      createRequests.push(request)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        id: `file_new_${createRequests.length}`, rootId: 'root_demo', path: `/code/ambio/${request.relPath}`, relPath: request.relPath,
        language: 'typescript', systemId: request.systemId || null, lineCount: 0,
      }) })
      return
    }
    if (url.includes('/api/checkouts/stage')) {
      const { paths, stage } = route.request().postDataJSON()
      changes = changes.map(change => !paths.includes(change.path) ? change : stage
        ? { path: change.path, staged: change.untracked ? 'A' : change.unstaged }
        : { path: change.path, ...(change.staged === 'A' ? { unstaged: 'U', untracked: true } : { unstaged: change.staged }) })
    }
    if (url.includes('/api/checkouts/commit')) {
      const request = route.request().postDataJSON()
      commitRequests.push(request)
      const files = changes.filter(change => request.all || change.staged).length
      changes = request.all ? [] : changes.filter(change => !change.staged)
      const focused = snapshotState.checkouts[0] as any
      if (focused) {
        focused.headState = 'commit'
        focused.headCommit = 'c0ffee1'
        focused.changedFiles = changes.length
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ commit: 'c0ffee1', branch: 'main', files }) })
      return
    }
    if (url.includes('/api/checkouts/changes?')) changesRequests += 1
    const body = url.includes('/api/checkouts/focus') ? { ok: true }
      : url.includes('/api/checkouts/changes?') ? { branch: 'main', files: changes, ...(url.includes('ignored=1') ? { ignored: ['src/renderer/store/'] } : {}) }
      : url.includes('/api/checkouts/stage') ? { files: route.request().postDataJSON().paths.length }
      : url.includes('/api/checkouts/sync') ? { action: route.request().postDataJSON().action, branch: 'main' }
      : url.includes('/api/checkouts/finish') ? { action: route.request().postDataJSON().action, into: 'main', files: 3 }
      : url.includes('/api/checkouts/switch') ? { branch: route.request().postDataJSON().branch }
      : url.includes('/api/checkouts/branches/delete') ? { branch: route.request().postDataJSON().branch }
      : url.includes('/api/checkouts/branches?') ? { current: 'main', branches: [
        { name: 'main', rootId: 'root_demo', upstream: 'origin/main', ahead: 1, committedAt: Date.now() - 3_600_000, subject: 'Retry the checkout call' },
        { name: 'release/1.2', upstream: 'origin/release/1.2', behind: 2, committedAt: Date.now() - 3 * 86_400_000, subject: 'Cut 1.2' },
        { name: 'codex/retry-checkout', rootId: 'root_agent' },
      ] }
      : url.includes('/api/checkouts/review?') ? REVIEW
      // A file made in the editor is empty and has never been committed.
      : /\/api\/files\/file_new_\d+\/source\?/.test(url) ? { fileId: url.split('/api/files/')[1].split('/')[0], relPath: '', language: 'typescript', lineCount: 0, content: '', hash: 'empty', editable: true }
      : /\/api\/files\/file_new_\d+\/committed\?/.test(url) ? { repository: true, tracked: false, content: '', authors: [] }
      : url.includes('/api/checkouts?') ? snapshotState
      : url.includes('/api/canvas/history') ? { messages: [], nextCursor: '', availableCount: 0 }
      : []
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.reload()
  await skipAgentGuides(page)
  await expect(page.locator('.ambio-canvas-preparation')).toHaveCount(0)
  await expect(page.locator('.react-flow__node').first()).toBeAttached()
  return snapshotState
}

test.afterEach(async () => {
  await app?.close()
  if (e2eHome) rmSync(e2eHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('interrupted Git writes need a fresh lock check and explicit review', async () => {
  const state = await launch({ ...PARALLEL, recovery: {
    action: 'discard', branch: 'main', gitDir: '/repo/.git', originals: '/repo/.git/ambio-discard-test/original',
    before: 'abc', current: 'abc', locks: ['index.lock'], revision: 'reviewed',
  } })
  const chip = page.locator('.ambio-branch-chip')
  await expect(chip).toContainText('Review Git operation')
  await chip.click()
  const panel = page.locator('.ambio-reconnect')
  await expect(panel).toContainText('/repo/.git/ambio-discard-test/original')
  await expect(panel).toContainText('index.lock')
  const resume = panel.getByRole('button', { name: /resume/ })
  await expect(resume).toHaveCount(0)
  state.recovery!.locks = []
  await panel.getByRole('button', { name: 'Check again' }).click()
  await expect(resume).toBeEnabled()
  // Hold a poll that still sees the receipt. Review must start a new
  // read even while this one is outstanding, and the old reply must lose.
  const stale = structuredClone(state)
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  let held = false
  await page.route(url => url.pathname === '/api/checkouts', async route => {
    held = true
    await barrier
    await route.fulfill({ json: stale, headers: { 'x-ambio-test': 'stale' } })
  }, { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:checkouts-changed')))
  await expect.poll(() => held).toBe(true)
  const oldReply = page.waitForResponse(response => response.headers()['x-ambio-test'] === 'stale')
  try {
    await resume.click()
    await expect(chip).toContainText('main')
  } finally {
    release()
  }
  await (await oldReply).finished()
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(chip).toContainText('main')
  expect(runRequests).toEqual([{ path: '/api/checkouts/recovery', body: { workspaceId: 'demo', revision: 'reviewed' } }])
  expect(commitRequests).toHaveLength(0)
})

test('the branch chip shows the Floor’s branch and opens every checkout', async () => {
  await launch(PARALLEL)
  const chip = page.locator('.ambio-branch-chip')
  await expect(chip).toContainText('main')
  const project = page.getByRole('button', { name: 'Switch project, Ambio Canvas Fixture', exact: true })
  await expect(project).toContainText('Ambio Canvas Fixture')
  const projectBox = (await project.boundingBox())!
  const chipBox = (await chip.boundingBox())!
  expect(projectBox.x + projectBox.width).toBeLessThanOrEqual(chipBox.x)
  await expect(chip.locator('.ambio-branch-chip__dirty')).toBeVisible()
  await expect(chip).toContainText('↑1')
  await expect(chip).toContainText('+1 worktree')
  await expect(chip.locator('.ambio-branch-chip__collisions')).toHaveText('1 shared')
  // The floating lane this replaces never opens on its own.
  await expect(page.locator('.ambio-agent-lane')).toHaveCount(0)
  if (SHOTS) await page.locator('.ambio-toolbar').screenshot({ path: join(SHOTS, 'branch-chip.png') })

  await page.keyboard.press('ControlOrMeta+Shift+B')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await expect(popover).toBeVisible()
  const rows = popover.locator('.ambio-checkout')
  await expect(rows).toHaveCount(2)
  // With other checkouts open, the menu's header says which one the Floor shows.
  await expect(popover.locator('.ambio-checkouts__header')).toContainText('on the Floor')
  // The Floor's branch says where it stands and leads with what that calls for.
  await expect(rows.first()).toContainText('origin/main')
  await expect(rows.first().getByLabel('0 to pull, 1 to push')).toBeVisible()
  await expect(rows.first().getByRole('button', { name: 'Push 1 commit' })).toBeVisible()
  await expect(rows.first().getByRole('list', { name: 'Changes', exact: true }).getByRole('listitem')).toHaveCount(2)
  // Opening asked the remote what is new; nothing else ran.
  await expect.poll(() => syncRequests).toEqual([{ workspaceId: 'demo', action: 'fetch' }])
  await rows.first().getByRole('button', { name: 'Push 1 commit' }).click()
  await expect(popover).toContainText('Pushed 1 commit to origin/main.')
  expect(syncRequests.at(-1)).toEqual({ workspaceId: 'demo', action: 'push', expected: { branch: 'main', commit: '9fc31ab4470e' }, expectedUpstream: 'origin/main' })
  await expect(rows.nth(1)).toContainText('codex/retry-checkout')
  await expect(rows.nth(1)).toContainText('Retry failed checkout payments')
  await expect(rows.nth(1)).toContainText('1 shared with another branch')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'checkouts-popover.png') })
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
})

test('a system another branch is changing says so on the map and in Properties', async () => {
  await launch(PARALLEL)
  // The collapsed identity and the open tab band each carry the mark; the one
  // for the current zoom must be the one you see.
  const badge = page.locator('.react-flow__node[data-id="sys_canvas"] .ambio-system-collision').filter({ visible: true }).first()
  await expect(badge).toBeVisible()
  await expect(badge).toHaveText('1')
  await expect(badge).toHaveAttribute('title', /Also changing on codex\/retry-checkout/)
  await expect(page.locator('.react-flow__node[data-id="sys_daemon"] .ambio-system-collision')).toHaveCount(0)

  await page.evaluate(() => {
    const store = (window as unknown as { __ambioGraphStore: { getState: () => { setSelectedNode: (id: string) => void; setInspectedNode: (id: string) => void } } }).__ambioGraphStore
    store.getState().setSelectedNode('sys_canvas')
    store.getState().setInspectedNode('sys_canvas')
  })
  const section = page.locator('.ambio-inspector-section', { hasText: 'Changing on other branches' })
  await expect(section).toContainText('codex/retry-checkout')
  await expect(section).toContainText('Canvas now calls Retry Worker')
  await expect(section).toContainText('may conflict when they merge')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'system-collision.png') })
})

test('a folder without Git says so once plainly and can be initialized and linked to a remote', async () => {
  await launch(PLAIN)
  const chip = page.locator('.ambio-branch-chip')
  await expect(chip).toContainText('No Git')
  await expect(chip).toHaveAttribute('title', 'This folder is not a Git repository')
  await chip.click()
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await expect(popover).toContainText('This folder is not a Git repository.')
  await expect(popover).not.toContainText('No Git')
  await expect(popover).not.toContainText('Ambio’s own record')
  await expect(popover.getByRole('alert')).toHaveCount(0)
  expect(changesRequests).toBe(0)

  await popover.getByRole('button', { name: 'Initialize Git repository' }).click()
  await expect.poll(() => runRequests.at(-1)).toEqual({ path: '/api/checkouts/init', body: { workspaceId: 'demo' } })
  await expect(chip).toContainText('main')
  await expect(popover.getByRole('button', { name: 'Switch branch…' })).toHaveText('main')

  await popover.getByRole('button', { name: 'Link remote…' }).click()
  await popover.getByLabel('Remote URL').fill('https://github.com/max/pose-engine.git')
  await popover.getByRole('button', { name: 'Link remote', exact: true }).click()
  await expect.poll(() => remoteRequests.at(-1)).toEqual({
    workspaceId: 'demo', action: 'add', name: 'origin', url: 'https://github.com/max/pose-engine.git',
  })

  await popover.getByLabel('Commit message').fill('Initial commit')
  await popover.getByRole('button', { name: 'Commit all 2' }).click()
  const publish = popover.getByRole('button', { name: 'Publish to origin' })
  await expect(publish).toBeVisible()
  await publish.click()
  await expect(popover).toContainText('origin/main')
})

test('another branch’s work marks the systems it changes until the lens turns it off', async () => {
  await launch(PARALLEL)
  // One tab under the system's frame per branch changing it, in the colour
  // of the agent working there, saying what that branch does here.
  const tab = page.locator('.react-flow__node[data-id="sys_canvas"] .ambio-branch-elsewhere__tab')
  await expect(tab).toBeVisible()
  await expect(tab).toContainText('codex/retry-checkout')
  await expect(tab).toHaveAttribute('title', /changes AmbioCanvas\.tsx/)
  await expect(tab).toHaveAttribute('title', /deletes graphStore\.ts/)
  await expect(tab).toHaveAttribute('title', /adds RetryBanner\.tsx/)
  await expect(tab).toHaveAttribute('title', /Click to show codex\/retry-checkout's map/)
  // Files carry no branch marks of their own any more.
  await expect(page.locator('.ambio-branch-overlay-mark, .ambio-branch-arrivals')).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'branch-elsewhere.png') })

  await page.keyboard.press('ControlOrMeta+Shift+B')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await expect(popover.locator('.ambio-checkout').nth(1)).toContainText('+1 ~1 \u22121 files on its branch')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'checkouts-lens.png') })
  await popover.getByRole('radio', { name: 'Off' }).click()
  await expect(tab).toHaveCount(0)
  await popover.getByRole('radio', { name: 'Agents only' }).click()
  await expect(tab).toBeVisible()

  await popover.getByRole('button', { name: 'Show on the Floor' }).click()
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_agent' }])
  await page.keyboard.press('Escape')
  // The mark itself shows that branch's map.
  focusRequests = []
  await tab.click()
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_agent' }])
  await expect(page.getByRole('status').filter({ hasText: 'SWITCHING MAP' })).toContainText('codex/retry-checkout')
})

test('a branch is reviewed as architecture, from the branch menu', async () => {
  await launch(PARALLEL)
  await page.keyboard.press('ControlOrMeta+Shift+B')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await popover.locator('.ambio-checkout').nth(1).getByRole('button', { name: 'Review this branch' }).click()
  await expect(popover).toContainText('Review codex/retry-checkout')
  await expect(popover).toContainText('Against main, 3 files')
  const claims = popover.locator('.ambio-delta__claim')
  await expect(claims).toHaveCount(2)
  await expect(claims.first()).toContainText('Canvas Renderer now depends on Job Queue')
  if (SHOTS) {
    // Headless Electron can hand back a stale frame; a pointer move repaints.
    await page.mouse.move(700, 600)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, 'branch-review.png') })
  }
  await claims.first().getByRole('button').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ambioGraphStore: { getState: () => { selectedNodeId: string | null } } }).__ambioGraphStore.getState().selectedNodeId)).toBe('sys_canvas')
  await popover.getByRole('button', { name: '← Back' }).click()
  await expect(popover.locator('.ambio-checkout')).toHaveCount(2)
})

test('branch marks survive compact file presentation on a larger Floor', async () => {
  await launch(PARALLEL)
  const canvasRoot = page.locator('[data-ambio-canvas]').first()
  const backgroundCount = 60
  const expectedNodeCount = Number(await canvasRoot.getAttribute('data-canonical-node-count')) + backgroundCount
  await page.evaluate(backgroundCount => {
    const graph = (window as any).__ambioGraphStore
    const state = graph.getState()
    const systems = Array.from({ length: backgroundCount }, (_, i) => ({ ...state.systems[0],
      id: `background-${i}`, name: `Background ${i}`, parentId: null, depth: 0 }))
    graph.setState({ systems: [...state.systems, ...systems], floorLayouts: [...state.floorLayouts,
      ...systems.map((system, i) => ({ workspaceId: 'demo', nodeId: system.id, nodeType: 'system',
        parentNodeId: null, parentNodeType: null, containmentKind: 'root', positionX: 10000 + (i % 10) * 1000,
        positionY: Math.floor(i / 10) * 900, width: 620, height: 420, scale: 1, interiorScale: 1, updatedAt: 1 }))] })
    if (!graph.getState().expandedSystemIds.has('sys_canvas')) graph.getState().toggleSystemExpanded('sys_canvas')
  }, backgroundCount)
  await expect(canvasRoot).toHaveAttribute('data-canonical-node-count', String(expectedNodeCount))
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // Frame Canvas Renderer at a zoom where its files show but their detail
  // never reveals (below DETAIL_REVEAL_EFFECTIVE_ZOOM), so file_store is a
  // compact card for as long as the camera stays here. Arriving by a search
  // flight would pass through rich detail, and a card is never demoted while
  // on screen, so whether it was compact depended on timing.
  await page.evaluate(async () => {
    const element = document.querySelector('.react-flow') as any
    const key = Object.keys(element).find(key => key.startsWith('__reactFiber$'))!
    let root = element[key]
    while (root.return) root = root.return
    const pending = [root.stateNode?.current ?? root]
    while (pending.length) {
      const fiber = pending.pop()
      const store = fiber.memoizedProps?.value
      if (typeof store?.getState === 'function' && store.getState().domNode === element) {
        const state = store.getState()
        const system = state.nodeLookup.get('sys_canvas')
        const zoom = 0.95
        const cx = system.internals.positionAbsolute.x + (system.measured?.width ?? 0) / 2
        const cy = system.internals.positionAbsolute.y + (system.measured?.height ?? 0) / 2
        // Match explicit navigation so automatic fits yield.
        element.dispatchEvent(new Event('ambio:camera-navigation', { bubbles: true }))
        await state.panZoom.setViewport({ x: state.width / 2 - cx * zoom, y: state.height / 2 - cy * zoom, zoom }, { duration: 0 })
        return
      }
      if (fiber.child) pending.push(fiber.child)
      if (fiber.sibling) pending.push(fiber.sibling)
    }
    throw new Error('no React Flow store')
  })
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  expect(await page.evaluate(() => (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform)).toContain('scale(0.95)')
  const sibling = page.locator('.react-flow__node[data-id="file_store"]')
  await expect(sibling.locator('[data-render-tier]')).toHaveAttribute('data-render-tier', 'identity')
  // What the other branch does inside is said on the system, not on each card.
  await expect(page.locator('.react-flow__node[data-id="sys_canvas"] .ambio-branch-elsewhere__tab')).toHaveAttribute('title', /deletes graphStore\.ts/)
  // Wheel navigation preserves focus. Culling an editor must finish its usual
  // blur commit before removing the input, rather than silently losing a draft.
  const sent: unknown[] = []
  page.on('request', request => {
    if (request.url().includes('/api/architecture/edits') && request.method() === 'POST') {
      sent.push(...(request.postDataJSON().edits ?? []))
    }
  })
  const node = page.locator('.react-flow__node[data-id="sys_canvas"]')
  await node.locator('[data-node-editable="true"]:visible').first().dblclick()
  const input = node.locator('input').first()
  await input.fill('Cancelled draft')
  await input.press('Escape')
  await expect(input).toHaveCount(0)
  expect(sent).toEqual([])
  await node.locator('[data-node-editable="true"]:visible').first().dblclick()
  await input.fill('Rendering draft')
  await expect(input).toBeFocused()
  const canvas = (await page.locator('.react-flow').first().boundingBox())!
  await page.mouse.move(canvas.x + canvas.width - 30, canvas.y + canvas.height - 30)
  for (let i = 0; i < 18; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(35) }
  await expect(node).toHaveCount(0)
  await expect.poll(() => sent).toContainEqual({ op: 'rename', systemId: 'sys_canvas', name: 'Rendering draft' })
  expect(sent.filter((edit: any) => edit.op === 'rename')).toHaveLength(1)
})

test('an Ambio run is applied or discarded, and the Floor switches branch, from the branch menu', async () => {
  await launch(PARALLEL)
  await page.keyboard.press('ControlOrMeta+Shift+B')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const run = popover.locator('.ambio-checkout').nth(1)
  await expect(run).toContainText('Ambio run')
  await run.getByRole('button', { name: 'Apply to main' }).click()
  await expect(popover).toContainText('as uncommitted changes. Review and commit it there.')
  await expect.poll(() => runRequests).toEqual([{ path: '/api/checkouts/finish', body: { workspaceId: 'demo', rootId: 'root_agent', action: 'apply' } }])

  // Discarding asks once more; nothing is sent until it is confirmed.
  await run.getByRole('button', { name: 'Discard…' }).click()
  expect(runRequests).toHaveLength(1)
  await run.getByRole('button', { name: 'Discard its work' }).click()
  await expect.poll(() => runRequests.length).toBe(2)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'run-actions.png') })

  // Icon buttons say what they are when hovered.
  await popover.getByRole('button', { name: 'Reveal folder' }).first().hover()
  await expect(page.getByRole('tooltip')).toHaveText('Reveal folder')

  // The branch name in the menu's header is the switcher: the list opens in
  // place under it, and the same button closes it again.
  const switcher = popover.getByRole('button', { name: 'Switch branch…' })
  await switcher.click()
  await expect(switcher).toHaveAttribute('aria-expanded', 'true')
  const list = popover.getByRole('group', { name: 'Branches' })
  const release = list.locator('li', { hasText: 'release/1.2' })
  await expect(release).toContainText('3 days ago, Cut 1.2')
  await expect(release.getByLabel('2 to pull, 0 to push from origin/release/1.2')).toBeVisible()
  await expect(list.locator('li').first()).toContainText('on the Floor')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'branch-list.png') })
  await switcher.click()
  await expect(list).toHaveCount(0)

  // Each branch has its own actions; deleting asks first.
  await switcher.click()
  await release.getByRole('button', { name: 'Delete branch…' }).click()
  await release.getByRole('button', { name: 'Delete branch', exact: true }).click()
  await expect.poll(() => runRequests.at(-1)).toEqual({ path: '/api/checkouts/branches/delete', body: { workspaceId: 'demo', branch: 'release/1.2' } })
  await release.getByRole('button', { name: /release\/1\.2/ }).click()
  await expect.poll(() => runRequests.at(-1)).toEqual({ path: '/api/checkouts/switch', body: { workspaceId: 'demo', branch: 'release/1.2', expected: { branch: 'main', commit: '9fc31ab4470e' } } })

  // What is typed finds a branch, or is offered as a new one.
  await switcher.click()
  await popover.getByLabel('Find or create a branch').fill('fix retry')
  await expect(list.locator('li')).toHaveCount(0)
  await list.getByRole('button', { name: /Create branch fix-retry from main/ }).click()
  await expect.poll(() => runRequests.at(-1)).toEqual({ path: '/api/checkouts/switch', body: { workspaceId: 'demo', branch: 'fix-retry', create: true, expected: { branch: 'main', commit: '9fc31ab4470e' } } })

  // A branch open in another worktree is shown, not switched to.
  await switcher.click()
  await list.getByRole('button', { name: /codex\/retry-checkout/ }).click()
  await expect.poll(() => focusRequests).toEqual([{ workspaceId: 'demo', rootId: 'root_agent' }])
})

test('an unconfirmed push hides the retry action until a new remote check', async () => {
  await launch({ workspaceId: 'demo', vcs: 'git', collisions: [], checkouts: [
    checkout({ upstream: 'origin/main', ahead: 1, fetchedAt: Date.now(), remoteRevision: 'original' }),
  ] })
  const requests: unknown[] = []
  await page.route(url => url.pathname === '/api/checkouts/sync', route => {
    const request = route.request().postDataJSON()
    requests.push(request)
    return request.action === 'push'
      ? route.fulfill({ status: 409, json: { error: 'Check the remote before retrying.' } })
      : route.fulfill({ json: { action: 'fetch', branch: 'main' } })
  })
  await page.locator('.ambio-branch-chip').click()
  const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const push = panel.getByRole('button', { name: 'Push 1 commit' })
  await push.click()
  await expect(panel.getByText('Remote status unverified')).toBeVisible()
  await expect(panel.getByText(/Check the remote before retrying/)).toBeVisible()
  await expect(push).toHaveCount(0)
  await panel.getByRole('button', { name: 'Check for updates' }).click()
  await expect(push).toBeVisible()
  expect(requests).toEqual([expect.objectContaining({ action: 'push', remoteRevision: 'original', expectedUpstream: 'origin/main' }), expect.objectContaining({ action: 'fetch' })])
})

test('a failed remote check replaces Up to date until a retry succeeds', async () => {
  await launch({ workspaceId: 'demo', vcs: 'git', collisions: [], checkouts: [checkout({ upstream: 'origin/main', fetchedAt: Date.now() })] })
  let fail = true
  await page.route(url => url.pathname === '/api/checkouts/sync', route => fail
    ? route.fulfill({ status: 409, json: { error: 'Remote is offline' } })
    : route.fulfill({ json: { action: 'fetch', branch: 'main' } }))
  await page.locator('.ambio-branch-chip').click()
  const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const current = panel.getByText('Up to date', { exact: true })
  await expect(current).toBeVisible()
  const check = panel.getByRole('button', { name: 'Check for updates' })
  await check.click()
  await expect(panel.getByText('Remote status unverified')).toBeVisible()
  await expect(panel.locator('.ambio-sync__counts')).toHaveCount(0)
  await expect(current).toHaveCount(0)
  fail = false
  await check.click()
  await expect(current).toBeVisible()
  await expect(panel.getByText('Remote status unverified')).toHaveCount(0)
})

test('the branch picker keeps a failed switch visible while its results scroll', async () => {
  const now = Date.now()
  await launch({
    workspaceId: 'demo', vcs: 'git', collisions: [],
    checkouts: [checkout({ changedFiles: 5, upstream: 'origin/main', fetchedAt: now })],
  })
  await page.setViewportSize({ width: 1100, height: 560 })
  await page.route(url => url.pathname === '/api/checkouts/branches', route => route.fulfill({ json: {
    current: 'main',
    branches: [
      { name: 'main', upstream: 'origin/main' },
      { name: 'dev', remote: 'origin/dev', committedAt: now },
      ...Array.from({ length: 40 }, (_, index) => ({
        name: `feature/branch-${index + 1}`, remote: `origin/feature/branch-${index + 1}`, committedAt: now - (index + 1) * 1000,
      })),
    ],
  } }))
  const refusal = 'main has 5 uncommitted changes. Commit or set them aside before switching.'
  await page.route(url => url.pathname === '/api/checkouts/switch', route => route.fulfill({ status: 409, json: { error: refusal } }))

  await page.locator('.ambio-branch-chip').click()
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const header = popover.locator('header')
  const status = header.getByText('Up to date', { exact: true })
  const switcher = header.getByRole('button', { name: 'Switch branch…' })
  await expect(status).toBeVisible()
  await expect(popover.getByText('Up to date', { exact: true })).toHaveCount(1)

  await switcher.click()
  const search = header.getByRole('textbox', { name: 'Find or create a branch' })
  await expect(search).toBeFocused()
  const [branchBox, searchBox, statusBox] = await Promise.all([switcher.boundingBox(), search.boundingBox(), status.boundingBox()])
  expect(searchBox!.x).toBeGreaterThan(branchBox!.x + branchBox!.width)
  expect(searchBox!.x + searchBox!.width).toBeLessThan(statusBox!.x)
  expect(searchBox!.y).toBeLessThan(branchBox!.y + branchBox!.height)
  expect(searchBox!.y + searchBox!.height).toBeGreaterThan(branchBox!.y)
  expect(searchBox!.y).toBeLessThan(statusBox!.y + statusBox!.height)
  expect(searchBox!.y + searchBox!.height).toBeGreaterThan(statusBox!.y)

  const results = popover.getByRole('group', { name: 'Branches' })
  const dev = results.getByRole('button', { name: 'dev on origin', exact: false })
  const alert = header.getByRole('alert')
  await expect(dev).toBeInViewport({ ratio: 1 })
  await dev.click()
  await expect(alert).toHaveText(refusal)
  await expect(alert).toBeInViewport({ ratio: 1 })
  await expect(switcher).toHaveText('main')
  await expect(switcher).toHaveAttribute('aria-expanded', 'true')
  if (SHOTS) await popover.screenshot({ path: join(SHOTS, 'branch-switch-error.png') })

  await results.getByRole('button', { name: /feature\/branch-40/ }).click()
  await expect(dev).not.toBeInViewport()
  await expect(alert).toHaveText(refusal)
  await expect(alert).toBeInViewport({ ratio: 1 })
  await expect(search).toBeInViewport({ ratio: 1 })
})

test('a folder of repositories shows each branch and can locate its frame', async () => {
  await launch(REPOS)
  await page.evaluate(() => {
    const graph = (window as any).__ambioGraphStore
    graph.setState({ systems: graph.getState().systems.map(system =>
      system.id === 'sys_canvas' ? { ...system, name: 'web', kind: 'repository', source: 'cluster' } : system
    ) })
  })
  const chip = page.locator('.ambio-branch-chip')
  await expect(chip).toContainText('2 repos')
  await expect(chip.locator('.ambio-branch-chip__dirty')).toBeVisible()
  await chip.click()
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await expect(popover).toContainText('Repositories')
  const rows = popover.locator('.ambio-checkouts__repositories .ambio-checkout')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('web')
  await expect(rows.first()).toContainText('redesign')
  await expect(rows.nth(1)).toContainText('2 ahead of origin/main')
  if (SHOTS) {
    await page.mouse.move(700, 600)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, 'repositories.png') })
  }
  await expect(rows.nth(1).getByRole('button', { name: /on the Floor/ })).toHaveCount(0)
  await rows.first().getByRole('button', { name: 'Show web on the Floor' }).click()
  await expect(popover).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().selectedNodeId)).toBe('sys_canvas')
})

test('nested Source Control keeps branch commands and commit drafts scoped to the selected repository', async () => {
  await launch(REPOS)
  const requests: Array<{ pathname: string; repository: string; body?: unknown }> = []
  await page.route(/\/api\/checkouts\/(?:changes|stage|commit|branches|switch)(?:\?|$)/, async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const body = request.method() === 'POST' ? request.postDataJSON() : undefined
    const repository = body?.repository ?? searchParams.get('repository')
    requests.push({ pathname, repository, ...(body ? { body } : {}) })
    const response = pathname.endsWith('/changes') ? {
      branch: repository === 'web' ? 'redesign' : 'main',
      files: [{ path: repository === 'web' ? 'frontend.ts' : 'backend.go', unstaged: 'M' }],
    } : pathname.endsWith('/branches') ? { current: 'redesign', branches: [{ name: 'redesign' }, { name: 'feature' }] }
      : pathname.endsWith('/commit') ? { files: 1, branch: 'main', commit: 'abc' }
      : { files: 1, branch: 'feature' }
    await route.fulfill({ json: response })
  })
  await page.locator('.ambio-branch-chip').click()
  const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await panel.getByRole('button', { name: 'web', exact: true }).click()
  await expect(panel.getByLabel('frontend.ts, Modified')).toBeVisible()
  await panel.getByLabel('Commit message').fill('Frontend draft')
  await panel.getByRole('button', { name: 'Stage all' }).click()
  await expect.poll(() => requests.find(entry => entry.pathname.endsWith('/stage'))?.body).toMatchObject({ repository: 'web', paths: ['frontend.ts'], stage: true })
  await panel.getByRole('button', { name: 'Switch branch…' }).click()
  await panel.getByRole('button', { name: /feature/ }).click()
  await expect.poll(() => requests.find(entry => entry.pathname.endsWith('/switch'))?.body).toMatchObject({ repository: 'web', branch: 'feature' })
  await expect(panel.getByRole('button', { name: 'Repositories', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'services/api', exact: true }).click()
  await expect(panel.getByLabel('backend.go, Modified')).toBeVisible()
  await expect(panel.getByLabel('Commit message')).toHaveValue('')
  await panel.getByLabel('Commit message').fill('Backend commit')
  await panel.getByRole('button', { name: 'Commit 1 file to services/api / main' }).click()
  await expect.poll(() => requests.find(entry => entry.pathname.endsWith('/commit'))?.body).toMatchObject({ repository: 'services/api', message: 'Backend commit' })
  await panel.getByRole('button', { name: 'web', exact: true }).click()
  await expect(panel.getByLabel('Commit message')).toHaveValue('Frontend draft')
  expect(requests.every(entry => entry.repository === 'web' || entry.repository === 'services/api')).toBe(true)
})

test('a long staged and unstaged list scrolls independently of the repository and commit controls', async () => {
  const many = structuredClone(REPOS)
  many.repositories[0].changedFiles = 240
  await launch(many)
  await page.setViewportSize({ width: 1100, height: 670 })
  await page.route(/\/api\/checkouts\/changes\?/, route => route.fulfill({ json: {
    branch: 'redesign', revision: 'many',
    files: Array.from({ length: 240 }, (_, i) => ({ path: `src/file-${i}.ts`, [i < 80 ? 'staged' : 'unstaged']: 'M' })),
  } }))
  await page.locator('.ambio-branch-chip').click()
  const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await panel.getByRole('button', { name: 'web', exact: true }).click()
  const list = panel.getByRole('region', { name: 'Changed files' })
  const message = panel.getByLabel('Commit message')
  const commit = panel.getByRole('button', { name: 'Commit 80 staged files to web / redesign' })
  const branch = panel.getByRole('button', { name: 'Switch branch…' })
  await message.fill('Keep the draft visible')
  await expect(commit).toBeEnabled()
  const controls = [branch, message, commit, panel.getByRole('button', { name: 'services/api', exact: true })]
  const positions = () => Promise.all(controls.map(control => control.boundingBox()))
  // Measured once the menu has finished easing in.
  await panel.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
  const before = await positions()
  expect(before[2]!.y + before[2]!.height).toBeLessThanOrEqual((await list.boundingBox())!.y)
  await expect(list.getByText('file-0.ts', { exact: true })).toBeInViewport()
  await list.hover()
  await page.mouse.wheel(0, 30000)
  await expect(list.getByText('file-239.ts', { exact: true })).toBeInViewport()
  await expect(panel.getByRole('button', { name: 'Stage all', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(list.getByText('file-0.ts', { exact: true })).not.toBeInViewport()
  for (const control of controls) await expect(control).toBeInViewport({ ratio: 1 })
  expect(await positions()).toEqual(before)
  await expect(message).toHaveValue('Keep the draft visible')
  if (SHOTS) await panel.screenshot({ path: join(SHOTS, 'long-file-list.png') })
})

test('a terminal branch switch cannot pair the previous draft with the new file list', async () => {
  await launch(PARALLEL)
  await page.route(/\/api\/checkouts\/changes\?/, route => route.fulfill({ json: {
    branch: 'just-switched', revision: 'new', files: [{ path: 'wrong.ts', unstaged: 'M' }],
  } }))
  await page.keyboard.press('ControlOrMeta+Shift+B')
  const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
  await expect(panel.getByText(/The branch changed/)).toBeVisible()
  await expect(panel.getByText('wrong.ts')).toHaveCount(0)
  await panel.getByLabel('Commit message').fill('Draft for main')
  await expect(panel.getByRole('button', { name: /^Commit all/ })).toBeDisabled()
})

test('changed files are listed, staged and committed from the branch menu', async () => {
  await launch(PARALLEL)
  await page.keyboard.press('ControlOrMeta+Shift+B')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const unstaged = popover.getByRole('list', { name: 'Changes', exact: true })
  await expect(unstaged.getByRole('listitem')).toHaveCount(2)
  const canvas = unstaged.getByRole('listitem').filter({ hasText: 'AmbioCanvas.tsx' })
  await expect(canvas).toContainText('src/renderer/canvas')
  const openFile = canvas.getByRole('button', { name: /AmbioCanvas\.tsx, Modified/ })
  await expect(openFile).toBeVisible()
  await expect(openFile).toHaveAccessibleDescription('System: Canvas Renderer')
  await expect(canvas).not.toContainText('Canvas Renderer')

  // With changes to commit, Commit leads and Push steps back.
  const commit = popover.getByRole('button', { name: 'Commit all 2' })
  await expect(commit).toBeDisabled()
  await expect(popover.getByRole('button', { name: 'Push 1 commit' })).toHaveAttribute('data-secondary', 'true')

  await canvas.hover()
  await canvas.getByRole('button', { name: 'Stage', exact: true }).click()
  const staged = popover.getByRole('list', { name: 'Staged changes' })
  await expect(staged.getByRole('listitem')).toHaveCount(1)
  await expect(unstaged.getByRole('listitem')).toHaveCount(1)

  // Discarding asks first and sends nothing until confirmed.
  const plan = unstaged.getByRole('listitem').filter({ hasText: 'plan.md' })
  await plan.hover()
  await plan.getByRole('button', { name: 'Delete file…' }).click()
  await expect(plan).toContainText('It was never committed')
  await plan.getByRole('button', { name: 'Keep them' }).click()

  const message = popover.getByRole('textbox', { name: 'Commit message' })
  const height = () => message.evaluate(field => field.clientHeight)
  const initialHeight = await height()
  await expect(message).toHaveCSS('resize', 'none')
  await message.fill('Tidy the canvas and organize source files. '.repeat(6))
  expect(await height()).toBeGreaterThan(initialHeight)
  await message.fill('Tidy the canvas\n'.repeat(12))
  const maximumHeight = await height()
  expect(await message.evaluate(field => field.scrollHeight)).toBeGreaterThan(maximumHeight)
  await message.fill('Tidy the canvas\n'.repeat(20))
  expect(await height()).toBe(maximumHeight)
  await message.fill('Tidy the canvas')
  expect(await height()).toBe(initialHeight)
  if (SHOTS) await popover.screenshot({ path: join(SHOTS, 'source-control-commit.png') })
  await message.press('ControlOrMeta+Enter')
  await expect.poll(() => commitRequests).toEqual([{ workspaceId: 'demo', message: 'Tidy the canvas', all: false }])
  await expect(popover).toContainText('Committed 1 file to main as c0ffee1.')
  await expect(staged).toHaveCount(0)
  await expect(message).toHaveValue('')
})

test('Source Control opens the Code workspace or a specific changed file', async () => {
  await launch(PARALLEL)
  const chip = page.locator('.ambio-branch-chip')
  const popover = page.getByRole('dialog', { name: 'Branches and worktrees' })
  const editor = page.locator('.source-preview-dialog')
  await chip.click()
  const header = popover.locator('header')
  await expect(header.getByRole('button', { name: 'Switch branch…' })).toHaveText('main')
  await expect(header).not.toContainText('/code/ambio')
  await expect(header.getByRole('button', { name: 'Reveal folder' })).toBeVisible()
  await header.getByRole('button', { name: 'Open in editor', exact: true }).click()
  await expect(popover).toBeHidden()
  await expect(editor.getByRole('complementary', { name: 'Editor explorer' })).toBeVisible()
  await expect(editor.getByRole('tablist', { name: 'Open files' }).getByRole('tab')).toHaveCount(0)

  await chip.click()
  await popover.getByRole('button', { name: /AmbioCanvas\.tsx, Modified/ }).click()
  await expect(popover).toBeHidden()
  await expect(editor.getByRole('tab', { name: /AmbioCanvas\.tsx/ })).toBeVisible()
})

test('the editor explorer marks changed and ignored files, and the systems and folders holding them', async () => {
  await launch(PARALLEL)
  await page.locator('.ambio-toolbar').getByRole('button', { name: 'Code', exact: true }).click()
  const explorer = page.locator('.source-preview-dialog').getByRole('complementary', { name: 'Editor explorer' })
  const row = (panel: string, label: string) => explorer.getByRole('region', { name: panel })
    .locator('.source-explorer__row').filter({ has: page.getByText(label, { exact: true }) })

  // A system carries the most pressing change inside it, here over an ignored file.
  const system = row('Systems', 'Canvas Renderer')
  await expect(system).toHaveAttribute('data-git', 'modified')
  await expect(system).toHaveAttribute('title', 'Canvas Renderer, Contains modified files')
  await system.click()
  const file = row('Systems', 'AmbioCanvas.tsx')
  await expect(file).toHaveAttribute('data-git', 'modified')
  await expect(file.getByRole('img', { name: 'Modified' })).toHaveText('M')
  await expect(row('Systems', 'graphStore.ts')).toHaveAttribute('data-git', 'ignored')

  await page.locator('.source-preview-dialog').getByRole('button', { name: 'Files', exact: true }).click()
  for (const folder of ['src', 'renderer']) {
    await expect(row('Files', folder)).toHaveAttribute('data-git', 'modified')
    await row('Files', folder).click()
  }
  await expect(row('Files', 'canvas')).toHaveAttribute('data-git', 'modified')
  // A folder is ignored only when everything in it is.
  await expect(row('Files', 'store')).toHaveAttribute('data-git', 'ignored')
  await row('Files', 'canvas').click()
  await expect(row('Files', 'AmbioCanvas.tsx')).toHaveAttribute('data-git', 'modified')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'editor-explorer-git.png') })
})

test('a file is created from a system or beside another file, in the folder that system lives in', async () => {
  await launch(PARALLEL)
  await page.locator('.ambio-toolbar').getByRole('button', { name: 'Code', exact: true }).click()
  const dialog = page.locator('.source-preview-dialog')
  const explorer = dialog.getByRole('complementary', { name: 'Editor explorer' })
  const row = (panel: string, label: string) => explorer.getByRole('region', { name: panel })
    .locator('.source-explorer__row').filter({ has: page.getByText(label, { exact: true }) })
  const name = explorer.getByRole('textbox', { name: 'New file name' })

  // From a system: the name is all that is asked; the folder is where the system's files are.
  await row('Systems', 'Canvas Renderer').click({ button: 'right' })
  await dialog.getByRole('menuitem', { name: 'New File', exact: true }).click()
  await expect(name).toBeFocused()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'editor-explorer-new-file.png') })
  // A file the explorer could not show is refused before anything is asked of archd.
  await name.fill('logo.png')
  await name.press('Enter')
  await expect(explorer.getByRole('alert')).toContainText('would not appear here')
  await name.fill('RetryBanner.tsx')
  await name.press('Enter')
  await expect.poll(() => createRequests).toHaveLength(1)
  expect(createRequests[0]).toMatchObject({ workspaceId: 'demo', systemId: 'sys_canvas', actor: { kind: 'human' } })
  await expect(name).toHaveCount(0)
  await expect(row('Systems', 'RetryBanner.tsx')).toHaveAttribute('aria-current', 'true')

  // Beside a file, in the Files view: the same folder and the same system, nothing to choose.
  await page.locator('.source-preview-dialog').getByRole('button', { name: 'Files', exact: true }).click()
  for (const folder of ['src', 'renderer', 'canvas']) {
    if (await row('Files', folder).getAttribute('aria-expanded') !== 'true') await row('Files', folder).click()
  }
  await row('Files', 'AmbioCanvas.tsx').click({ button: 'right' })
  await dialog.getByRole('menuitem', { name: 'New File Beside This', exact: true }).click()
  await name.fill('hooks/useRetry.ts')
  await name.press('Enter')
  await expect.poll(() => createRequests).toHaveLength(2)
  expect(createRequests[1]).toMatchObject({ relPath: 'src/renderer/canvas/hooks/useRetry.ts', systemId: 'sys_canvas' })
  await expect(row('Files', 'useRetry.ts')).toBeVisible()

  // Escape gives up without creating anything.
  await row('Files', 'canvas').click({ button: 'right' })
  await dialog.getByRole('menuitem', { name: 'New File', exact: true }).click()
  await name.press('Escape')
  await expect(name).toHaveCount(0)
  expect(createRequests).toHaveLength(2)
})
