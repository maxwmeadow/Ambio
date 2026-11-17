import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TOUR_STOPS } from '../../src/shared/tutorial'

// People will try to break the tour. Each check here does something a person
// would do that is not "press Next", and expects the tour to stay whole.
test('the tour survives being poked at: links, windows, fast paging, menus and a changed Harbor', async () => {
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
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: join(home, '.config') },
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1400, height: 900 })
    const welcome = page.getByRole('dialog', { name: 'Welcome to Ambio' })
    await expect(welcome).toBeVisible({ timeout: 90_000 })
    await expect(page.locator('.ambio-firstrun-curtain')).toHaveCount(0, { timeout: 15_000 })
    await welcome.getByRole('button', { name: 'Take the tour' }).click()

    const tour = page.getByRole('dialog', { name: 'Getting started' })
    const title = tour.getByRole('heading')
    const titleOf = (id: string) => TOUR_STOPS.find(stop => stop.id === id)!.title
    const indexOf = (id: string) => TOUR_STOPS.findIndex(stop => stop.id === id)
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

    // ── A right-click on the map opens its menu, lit; Escape closes the menu, not the tour.
    const canvas = (await page.locator('[data-tutorial-target="canvas"]').boundingBox())!
    await page.mouse.click(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.15, { button: 'right' })
    const menu = page.locator('.ambio-context-menu')
    if (await menu.count()) {
      await expect(menu).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
    await whole('floor')

    // ── The agent stop: the question as asked, with no sheet attached.
    await goTo('agent')
    const sidebar = page.locator('.ambio-workbench-sidebar')
    const conversation = page.locator('[data-tutorial-target="agent-conversation"]')
    await expect(conversation).toContainText('A checkout goes through four systems')
    await expect(sidebar.locator('.ambio-inbox__attachment')).toHaveCount(0)
    await expect(sidebar.getByRole('button', { name: /^Build\b/ })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/break-agent.png' })

    // ── A symbol in the answer opens the editor; the tour waits, then comes back.
    await conversation.getByText('Cart', { exact: true }).first().click()
    const editor = page.locator('[data-tutorial-target="code-editor"]')
    await expect(editor).toBeVisible()
    await expect(tour).toHaveCount(0)
    await expect(page.locator('.ambio-tour__veil')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/break-agent-editor.png' })
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()
    await whole('agent')

    // ── 7 to 8: the card never appears at 7's place, and never moves once shown.
    const positions: Array<{ title: string; x: number; y: number }> = []
    const sample = async () => {
      const text = await title.textContent().catch(() => null)
      const box = await tour.boundingBox().catch(() => null)
      if (text && box) positions.push({ title: text, x: Math.round(box.x), y: Math.round(box.y) })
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

    // ── Paging fast in both directions lands on the right stop with nothing left over.
    const next = tour.getByRole('button', { name: 'Next' })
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

    // ── A changed Harbor: approve Refunds, come back, and the stop says so.
    await goTo('proposals')
    await page.getByRole('region', { name: 'Agent proposals to review' }).getByRole('button', { name: /^Approve/ }).first().click()
    await goTo('compare')
    await goTo('proposals')
    await expect(tour).toContainText('Start Tutorial Over')
    await whole('proposals')
    await page.screenshot({ path: 'test-results/break-changed.png' })

    // ── Escape from the card closes the tour and leaves Harbor.
    await tour.focus()
    await page.keyboard.press('Escape')
    await expect(tour).toHaveCount(0)
    await expect(page.getByLabel('Current project')).toHaveCount(0, { timeout: 15_000 })
    void indexOf
  } finally {
    await app?.close().catch(() => {})
    rmSync(home, { recursive: true, force: true })
  }
})

export type { Page }
