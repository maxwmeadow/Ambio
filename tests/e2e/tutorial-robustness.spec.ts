import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_SEARCH_LABEL } from '../../src/shared/appMenu'
import { TOUR_STOPS } from '../../src/shared/tutorial'
import { appWindow } from './appWindow'
import { withoutRealAgents } from './isolatedHome'
import { drawerButton } from './drawers'

// People will try to break the tour. Each check here does something a person
// would do that is not "press Next", and expects the tour to stay whole.
test('the tour survives being poked at: links, windows, fast paging, menus and a changed Harbor', async ({}, testInfo) => {
  test.setTimeout(300_000)
  const home = mkdtempSync(join(tmpdir(), 'ambio-tutorial-break-'))
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  mkdirSync(appData, { recursive: true })
  mkdirSync(localAppData, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, AMBIO_E2E: _e2e, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: join(home, '.config'), ...withoutRealAgents(home) },
    })
    const page = await appWindow(app)
    await page.setViewportSize({ width: 1400, height: 900 })
    const welcome = page.getByRole('dialog', { name: 'Welcome to Ambio' })
    await expect(welcome).toBeVisible({ timeout: 90_000 })
    await expect(page.locator('.ambio-firstrun-curtain')).toHaveCount(0, { timeout: 15_000 })
    await welcome.getByRole('button', { name: 'Take the tour' }).click()

    const tour = page.getByRole('dialog', { name: 'Getting started' })
    const title = tour.getByRole('heading')
    const titleOf = (id: string) => TOUR_STOPS.find(stop => stop.id === id)!.title
    const goTo = async (id: string) => {
      await tour.getByRole('button', { name: new RegExp(`^\\d+ of ${TOUR_STOPS.length}$`) }).click()
      await tour.getByRole('list', { name: 'Tour contents' }).getByRole('button', { name: titleOf(id), exact: true }).click()
      await expect(title).toHaveText(titleOf(id))
    }
    const whole = async (id: string) => {
      await expect(title).toHaveText(titleOf(id))
      await expect(tour).toHaveCount(1)
      await expect(page.locator('.ambio-tour__veil:not([data-leaving])')).toHaveCount(1)
      await expect(page.locator('[data-leaving]')).toHaveCount(0)
    }
    await whole('floor')

    // Camera practice holds the map’s editing menu.
    const canvas = (await page.locator('[data-tutorial-target="canvas"]').boundingBox())!
    await page.mouse.click(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.15, { button: 'right' })
    const menu = page.locator('.ambio-context-menu')
    await expect(menu).toHaveCount(0)
    await whole('floor')

    // Simulate a preview rebuilt while the tour is still using the previous terminal bundle.
    await goTo('tools')
    await app.evaluate(({ session }) => {
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['file:///*'] }, ({ url }, reply) => {
        reply({ cancel: /\/TerminalPanel-[^/]+\.js$/.test(url) })
      })
    })
    try {
      await page.getByRole('button', { name: 'Terminal', exact: true }).click()
      const terminal = page.getByRole('complementary', { name: 'Terminal', exact: true })
      await expect(terminal.getByRole('alert')).toContainText('Terminal could not open')
      await expect(page.locator('[data-tutorial-target="code-editor"]')).toContainText('priceLines')
      await whole('tools')
      await expect(tour.getByRole('button', { name: 'Exit tour' })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('terminal-load-failure.png') })
      await terminal.getByRole('button', { name: 'Hide terminal' }).click()
      await whole('tools')
    } finally {
      await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null))
    }

    // Leave the drawer closed: later lessons still open the list they need.
    await goTo('infrastructure')
    await drawerButton(page, 'Infrastructure').click()
    await expect(drawerButton(page, 'Infrastructure')).toHaveAttribute('aria-expanded', 'false')

    // The saved build opens in the real conversation panel.
    await goTo('compare')
    const sidebar = page.locator('.ambio-workbench-sidebar[data-sidebar="agent"]')
    const conversation = page.locator('[data-tutorial-target="agent-conversation"]')
    await expect(conversation).toContainText('Loyalty')
    await expect(sidebar.locator('.ambio-inbox__attachment')).toHaveCount(0)

    await goTo('agent')
    const practice = page.locator('[data-tutorial-target="practice-agent"]')
    await expect(tour.getByRole('button', { name: 'Next' })).toBeDisabled()
    await practice.getByRole('button', { name: 'Send' }).click()
    await expect(tour.getByRole('button', { name: 'Next' })).toBeEnabled({ timeout: 20_000 })

    // ── 7 to 8: the card never appears at 7's place, and never moves once shown.
    const positions: Array<{ title: string; x: number; y: number }> = []
    const sample = async () => {
      const position = await page.evaluate(() => {
        const card = document.querySelector('.ambio-tour')
        const text = card?.querySelector('h2')?.textContent
        if (!card || !text) return null
        const box = card.getBoundingClientRect()
        return { title: text, x: Math.round(box.x), y: Math.round(box.y) }
      })
      if (position) positions.push(position)
    }
    const sevenAt = (await tour.boundingBox())!
    await tour.getByRole('button', { name: 'Next' }).click()
    const until = Date.now() + 3000
    while (Date.now() < until) { await sample(); await page.waitForTimeout(16) }
    const eight = positions.filter(item => item.title === titleOf('proposals'))
    expect(eight.length, 'stop 8 never appeared').toBeGreaterThan(0)
    const settled = eight.at(-1)!
    expect(eight.every(item => Math.abs(item.x - settled.x) <= 1 && Math.abs(item.y - settled.y) <= 1), 'stop 8 moved after it appeared').toBe(true)
    expect(Math.abs(settled.x - sevenAt.x) > 2 || Math.abs(settled.y - sevenAt.y) > 2).toBe(true)
    await whole('proposals')

    // ── 8: Refunds is in view, and the card covers neither it nor To review.
    const refunds = page.locator('.react-flow__node').filter({ hasText: 'Refunds' }).first()
    await expect(refunds).toBeVisible()
    const [refundsBox, cardBox, reviewBox] = await Promise.all([
      refunds.boundingBox(), tour.boundingBox(), page.getByRole('region', { name: 'Agent proposals to review' }).boundingBox(),
    ])
    const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
      a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
    expect(refundsBox!.x >= canvas.x && refundsBox!.x + refundsBox!.width <= canvas.x + canvas.width + 1, 'Refunds is not framed on the map').toBe(true)
    expect(apart(cardBox!, refundsBox!), 'the card covers Refunds').toBe(true)
    expect(apart(cardBox!, reviewBox!), 'the card covers To review').toBe(true)
    await page.screenshot({ path: 'test-results/break-proposals.png' })

    await page.getByRole('region', { name: 'Agent proposals to review' }).getByRole('button', { name: /^Approve/ }).first().click()
    const next = tour.getByRole('button', { name: 'Next' })
    await expect(next).toBeEnabled()

    // ── Paging fast in both directions lands on the right stop with nothing left over.
    for (let i = 0; i < 5; i++) await next.click({ timeout: 2000 }).catch(() => {})
    for (let i = 0; i < 5; i++) await tour.getByRole('button', { name: 'Back' }).click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(1500)
    const landed = await title.textContent()
    const at = TOUR_STOPS.findIndex(stop => stop.title === landed)
    expect(at).toBeGreaterThanOrEqual(0)
    await whole(TOUR_STOPS[at].id)
    await page.screenshot({ path: 'test-results/break-fast-paging.png' })
    // Whatever stop it is, the agent stop afterwards is still clean.
    await goTo('agent')
    await expect(sidebar.locator('.ambio-inbox__attachment')).toHaveCount(0)
    await expect(page.locator('.ambio-sheet-rail [aria-current="page"]').filter({ hasText: /Gift cards|Loyalty points|Refunds/ })).toHaveCount(0)

    // Returning to a completed exercise keeps its success and allows Next.
    await goTo('compare')
    await goTo('proposals')
    await expect(tour).toContainText('Refunds is approved')
    await whole('proposals')
    await page.screenshot({ path: 'test-results/break-changed.png' })

    // Search keeps its instructions and exit control visible.
    await goTo('find')
    await page.getByRole('button', { name: PROJECT_SEARCH_LABEL, exact: true }).click()
    const search = page.getByRole('dialog', { name: PROJECT_SEARCH_LABEL })
    await expect(search).toBeVisible()
    await expect(tour).toContainText('Type placeOrder in the search box.')
    await tour.getByRole('button', { name: 'Exit tour' }).click()
    await expect(search).toHaveCount(0)
    const launcher = page.locator('.ambio-launcher')
    await expect(launcher).toBeVisible()
    await page.getByRole('dialog', { name: 'An early preview' }).getByRole('button', { name: 'Got it' }).click()

    // The tour can also be exited while the next example is still loading.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ambio:command', { detail: 'help.tour' })))
    await expect(title).toHaveText(titleOf('find'))
    let releaseInbox!: () => void
    const holdInbox = new Promise<void>(resolve => { releaseInbox = resolve })
    const inboxRoute = /\/api\/canvas\/history\?/
    await page.route(inboxRoute, async route => { await holdInbox; await route.continue().catch(() => {}) })
    try {
      await tour.getByRole('button', { name: new RegExp(`^\\d+ of ${TOUR_STOPS.length}$`) }).click()
      await tour.getByRole('list', { name: 'Tour contents' }).getByRole('button', { name: titleOf('compare') }).click()
      await expect(tour).toHaveAttribute('aria-busy', 'true')
      await expect(page.locator('.ambio-tour__veil')).toHaveCount(1)
      const exit = page.getByRole('button', { name: 'Exit tour' })
      await page.keyboard.press('Tab')
      await expect(exit).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(launcher).toBeVisible()
    } finally {
      releaseInbox()
      await page.unroute(inboxRoute)
    }

    // Simulate a slow first install. Skipping returns to the launcher before
    // the install replies, and a late reply never opens the tour.
    const installed = await page.evaluate(() => window.ambio.openTutorial())
    await page.evaluate(() => localStorage.removeItem('ambio:tour'))
    await app.evaluate(({ ipcMain }, result) => {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      Object.assign(globalThis, { releaseTutorialInstall: release })
      ipcMain.removeHandler('project:list-recent')
      ipcMain.handle('project:list-recent', () => [])
      ipcMain.removeHandler('tutorial:open')
      ipcMain.handle('tutorial:open', async () => { await gate; return result })
    }, installed)
    await page.reload()
    await page.getByRole('button', { name: 'Skip tour', exact: true }).click()
    await expect(launcher).toBeVisible()
    await app.evaluate(() => (globalThis as typeof globalThis & { releaseTutorialInstall: () => void }).releaseTutorialInstall())
    await expect(launcher).toBeVisible()
  } finally {
    await app?.close().catch(() => {})
    rmSync(home, { recursive: true, force: true })
  }
})
