import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TOUR_STOPS } from '../../src/shared/tutorial'

// The first time anyone opens Ambio: no projects, no agent, a real archd.
// Ambio installs Harbor, the tutorial project, and offers the tour. Every
// stop must show real content from Harbor, let the person use the spotlit
// part, hold everything else, and finishing must leave for the launcher.
test('a first launch opens Harbor and walks the tour through real, usable parts of Ambio', async () => {
  test.setTimeout(240_000)
  const home = mkdtempSync(join(tmpdir(), 'ambio-tutorial-home-'))
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  mkdirSync(appData, { recursive: true })
  mkdirSync(localAppData, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, AMBIO_E2E: _e2e, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: join(home, '.config') },
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1400, height: 900 })

    // ── The welcome ──────────────────────────────────────────────────────
    // Straight from the startup splash into Harbor: the launcher never shows,
    // and the splash says what it is setting up while it does.
    const welcome = page.getByRole('dialog', { name: 'Welcome to Ambio' })
    const launcher = page.getByText('Open Codebase', { exact: true })
    const settingUp = page.getByText('Getting your first look ready', { exact: true })
    let sawLauncher = false
    let sawSettingUp = false
    const deadline = Date.now() + 90_000
    while (!(await welcome.isVisible().catch(() => false)) && Date.now() < deadline) {
      if (await launcher.isVisible().catch(() => false)) sawLauncher = true
      if (await settingUp.first().isVisible().catch(() => false)) sawSettingUp = true
      await page.waitForTimeout(50)
    }
    await expect(welcome).toBeVisible()
    expect(sawLauncher, 'the launcher flashed before Harbor opened').toBe(false)
    expect(sawSettingUp, 'the splash never said it was setting up Harbor').toBe(true)
    await expect(page.getByLabel('Current project')).toContainText('Harbor')
    await page.screenshot({ path: 'test-results/tutorial-welcome.png' })
    await welcome.getByRole('button', { name: 'Take the tour' }).click()

    const tour = page.getByRole('dialog', { name: 'Getting started' })
    const title = tour.getByRole('heading')
    const next = () => tour.getByRole('button', { name: 'Next' }).click()
    const at = async (id: string) => {
      await expect(title).toHaveText(TOUR_STOPS.find(stop => stop.id === id)!.title)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `test-results/tutorial-${id}.png` })
    }

    // ── 1 The Floor: the map is live, the rest is held ───────────────────
    await at('floor')
    await expect(page.getByText('Commerce', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    const canvas = page.locator('[data-tutorial-target="canvas"]')
    const box = (await canvas.boundingBox())!
    const viewport = () => page.locator('.react-flow__viewport').getAttribute('style')
    const before = await viewport()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4)
    await page.mouse.wheel(0, -400)
    await expect.poll(viewport).not.toBe(before)
    // Review Changes on the toolbar is outside the spotlight: nothing happens.
    await page.getByRole('button', { name: 'Review Changes' }).click({ force: true })
    await expect(page.getByRole('complementary', { name: 'Reviewing changes' })).toHaveCount(0)
    await expect(title).toHaveText(TOUR_STOPS[0].title)

    // ── 2 From map to source: open a file, and come back ─────────────────
    await next()
    await at('zoom')
    const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
    await depth.focus()
    await depth.press('End')
    const pricing = page.locator('[data-tutorial-target="canvas"]').getByText('pricing.ts', { exact: true })
    await expect(pricing).toBeVisible()
    // Forced: the tour measures its spotlight every frame, which Playwright's
    // stability wait mistakes for movement. A click that hit the veil instead
    // would open nothing, and the next line would fail.
    await pricing.dblclick({ force: true })
    const editor = page.getByRole('dialog', { name: /pricing\.ts/ })
    await expect(editor).toBeVisible()
    await expect(tour).toHaveCount(0)
    await page.screenshot({ path: 'test-results/tutorial-zoom-editor.png' })
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()
    await at('zoom')
    await depth.focus()
    await depth.press('Home')

    // ── 3 Finding things: search works and the tour steps aside ──────────
    await next()
    await at('find')
    await page.locator('[data-tutorial-target="search"]').click()
    const search = page.getByRole('dialog', { name: 'Search the map' })
    await expect(search).toBeVisible()
    await expect(tour).toHaveCount(0)
    await search.getByRole('combobox').or(search.locator('input')).first().fill('placeOrder')
    await expect(search).toContainText('placeOrder')
    // Opening a result shows it in the editor with the tour out of the way,
    // and the same stop comes back when the editor closes.
    // The function itself, found once symbol search answers (conversations that
    // mention it come first).
    const fn = search.getByRole('option').filter({ hasText: 'orderService' }).filter({ hasNotText: 'AGENT' }).first()
    await expect(fn).toBeVisible()
    await fn.click()
    const result = page.locator('[data-tutorial-target="code-editor"]')
    await expect(result).toBeVisible()
    await expect(result).toContainText('placeOrder')
    await expect(tour).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(result).toBeHidden()
    await at('find')

    // ── The stops that open the real thing ───────────────────────────────
    await next(); await at('meaning')
    await next(); await at('sheets')
    await expect(page.getByRole('complementary', { name: 'Drawings' })).toContainText('Gift cards')
    await next(); await at('draw')
    await expect(page.getByLabel('Sheet stencils')).toBeVisible()
    await expect(page.getByText('Gift Cards', { exact: true }).first()).toBeVisible()
    await next(); await at('agent')
    await expect(page.locator('[data-tutorial-target="agent-conversation"]')).toContainText('A checkout goes through four systems')
    await next(); await at('proposals')
    await expect(page.getByRole('region', { name: 'Agent proposals to review' })).toContainText('Refunds')
    await next(); await at('compare')
    await expect(page.getByRole('region', { name: 'Sheet comparison' }).or(page.locator('[data-tutorial-target="agent-conversation"]')).first()).toContainText(/Loyalty|match/i)
    await next(); await at('changes')
    await expect(page.getByRole('complementary', { name: 'Reviewing changes' })).toContainText('Loyalty')
    await next(); await at('infrastructure')
    await expect(page.getByRole('complementary', { name: 'Infrastructure' })).toContainText('PostgreSQL')
    await next(); await at('branches')
    await next(); await at('investigations')
    await expect(page.getByRole('dialog', { name: 'Saved investigations' })).toContainText('Checkout total off by a cent')
    await next(); await at('tools')
    await expect(page.locator('[data-tutorial-target="code-editor"]')).toBeVisible()
    await next(); await at('notes')
    await next(); await at('help')

    // ── Done: off to the launcher to open your own code ──────────────────
    await tour.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByLabel('Current project')).toHaveCount(0, { timeout: 15_000 })
    await page.screenshot({ path: 'test-results/tutorial-done.png' })
  } finally {
    await app?.close().catch(() => {})
    rmSync(home, { recursive: true, force: true })
  }
})
