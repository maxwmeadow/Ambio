import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_SEARCH_LABEL } from '../../src/shared/appMenu'
import { TOUR_STOPS, TUTORIAL_ASK, TUTORIAL_PROJECT_ID, TUTORIAL_QUESTION } from '../../src/shared/tutorial'
import { appWindow } from './appWindow'
import { withoutRealAgents } from './isolatedHome'
import { drawerButton } from './drawers'

// The first time anyone opens Ambio: no projects, no agent, a real archd.
// Ambio installs Harbor, the tutorial project, and offers the tour. Every
// stop must show real content from Harbor, let the person use the spotlit
// part, hold everything else, and finishing must leave for the launcher.
test('a first launch opens Harbor and walks the tour through real, usable parts of Ambio', async ({}, testInfo) => {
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
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: join(home, '.config'), ...withoutRealAgents(home) },
    })
    const page = await appWindow(app)
    const compact = process.env.AMBIO_TUTORIAL_COMPACT === '1'
    await page.setViewportSize(compact ? { width: 1024, height: 720 } : { width: 1400, height: 900 })
    const capture = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
    const captureWindow = async (name: string) => {
      await expect(page.locator('.ambio-tour__veil')).toHaveCount(0)
      return capture(name)
    }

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
    await expect(page.getByRole('button', { name: 'Switch project, Harbor' })).toContainText('Harbor')
    await capture('00-welcome')
    await welcome.getByRole('button', { name: 'Take the tour' }).click()

    const tour = page.getByRole('dialog', { name: 'Getting started' })
    const title = tour.getByRole('heading')
    const next = () => tour.getByRole('button', { name: 'Next' }).click()
    const at = async (id: string, ready?: () => Promise<void>) => {
      const index = TOUR_STOPS.findIndex(stop => stop.id === id)
      await expect(title).toHaveText(TOUR_STOPS[index].title)
      await ready?.()
      await page.waitForTimeout(600)
      await capture(`${String(index + 1).padStart(2, '0')}-${id}`)
    }

    // ── 1 The Floor: the map is live, the rest is held ───────────────────
    await at('floor')
    await expect(page.getByText('Commerce', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    const canvas = page.locator('[data-tutorial-target="canvas"]')
    const box = (await canvas.boundingBox())!
    const viewport = () => page.locator('.react-flow__viewport').getAttribute('style')
    const beforePan = await viewport()
    const panPoint = await canvas.locator('.react-flow__pane').evaluate(pane => {
      const rect = pane.getBoundingClientRect()
      for (const column of [.55, .7, .85]) {
        for (const row of [.25, .45, .65]) {
          const x = rect.x + rect.width * column
          const y = rect.y + rect.height * row
          if (document.elementFromPoint(x, y) === pane) return { x, y }
        }
      }
      throw new Error('The practice map has no open space to pan')
    })
    await page.mouse.move(panPoint.x, panPoint.y)
    await page.mouse.down()
    await page.mouse.move(panPoint.x - 43, panPoint.y + 24, { steps: 6 })
    await page.mouse.up()
    await expect.poll(viewport).not.toBe(beforePan)
    const canvasFocus = canvas.locator('[data-ambio-canvas]')
    await expect(canvasFocus).toBeFocused()
    for (const key of ['w', 'ArrowRight']) {
      const beforeKey = await viewport()
      await page.keyboard.down(key)
      try {
        await expect.poll(viewport).not.toBe(beforeKey)
      } finally {
        await page.keyboard.up(key)
      }
    }
    const before = await viewport()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4)
    await page.mouse.wheel(0, -400)
    await expect.poll(viewport).not.toBe(before)
    // Review Changes on the toolbar is outside the spotlight: nothing happens.
    await page.getByRole('button', { name: 'Review Changes' }).click({ force: true })
    await expect(page.getByRole('complementary', { name: 'Review Changes' })).toHaveCount(0)
    const infrastructure = drawerButton(page, 'Infrastructure')
    const unsorted = page.getByRole('button', { name: 'Unsorted files' })
    const documents = page.getByRole('button', { name: 'Project documents' })
    const session = drawerButton(page, 'Sessions')
    for (const control of [infrastructure, unsorted, documents, session]) await control.click({ force: true })
    for (const control of [infrastructure, unsorted, documents, session]) await expect(control).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.ambio-workbench-sidebar[data-sidebar="agent"]:not([hidden])')).toHaveCount(0)
    await expect(session).toBeVisible()
    await expect(title).toHaveText(TOUR_STOPS[0].title)
    await expect(page.locator('.ambio-tour__veil:not([data-leaving])')).toBeVisible()
    const beforeFit = await viewport()
    await page.getByRole('button', { name: 'Fit view' }).click()
    await expect.poll(viewport).not.toBe(beforeFit)
    await expect.poll(async () => {
      const frame = await viewport()
      await page.waitForTimeout(100)
      return frame === await viewport()
    }).toBe(true)

    await page.mouse.move(panPoint.x, panPoint.y)
    await page.keyboard.down('d')
    await page.waitForTimeout(130)
    await page.keyboard.up('d')
    const camera = await viewport()
    const veil = await page.locator('.ambio-tour__veil').elementHandle()
    const card = await tour.elementHandle()
    await next()
    await at('zoom')
    await tour.getByRole('button', { name: 'Back' }).click()
    await expect(title).toHaveText('The Floor')
    expect(await viewport()).toBe(camera)
    expect(await veil!.evaluate(node => node.isConnected)).toBe(true)
    expect(await card!.evaluate(node => node.isConnected)).toBe(true)
    expect(await page.locator('.ambio-tour__veil').count()).toBe(1)
    await next()
    await at('zoom')
    const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
    await depth.focus()
    await depth.press('End')
    const pricing = page.locator('.react-flow__node-file').filter({ hasText: 'pricing.ts' }).first()
    const other = page.locator('.react-flow__node-file').filter({ hasText: 'orderTypes.ts' }).first()
    await expect(pricing).toBeVisible()
    await other.dblclick({ force: true })
    const result = page.locator('[data-tutorial-target="code-editor"]')
    await expect(result).toBeHidden()
    await pricing.dblclick()
    await expect(result).toContainText('priceLines')
    await expect(tour).toContainText('You’re viewing pricing.ts.')
    await expect(tour).toContainText('Click the highlighted Map button')
    await expect(page.locator('.ambio-tour__veil:not([data-leaving])')).toBeVisible()
    await capture('02a-pricing-source')
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await expect(result).toBeHidden()
    await expect(title).toHaveText('From map to source')

    // Search opens the current Code workspace.
    await next()
    await at('find')
    await page.locator('[data-tutorial-target="search"]').click()
    const search = page.getByRole('dialog', { name: PROJECT_SEARCH_LABEL })
    await expect(search).toBeVisible()
    await expect(tour).toContainText('Type placeOrder in the search box.')
    await expect(tour.getByRole('button', { name: 'Exit tour' })).toBeVisible()
    const query = search.locator('input')
    await query.fill('Commerce')
    await expect(search.getByRole('status')).toContainText('Search for placeOrder')
    const wrong = search.getByRole('option', { name: /Commerce/ }).first()
    await expect(wrong).toBeDisabled()
    await wrong.click({ force: true })
    await query.press('Enter')
    await expect(search).toBeVisible()
    await query.fill('place')
    const fn = search.getByRole('option').filter({ hasText: 'orderService' }).filter({ hasNotText: 'AGENT' }).first()
    await expect(fn).toBeEnabled()
    await expect(search.getByRole('option').filter({ hasText: 'How does checkout work' }).first()).toBeDisabled()
    const [searchBox, guideBox] = await Promise.all([search.boundingBox(), tour.boundingBox()])
    expect(Math.abs(searchBox!.x + searchBox!.width / 2 - (compact ? 512 : 700))).toBeLessThan(2)
    expect(guideBox!.x + guideBox!.width <= searchBox!.x || guideBox!.y + guideBox!.height <= searchBox!.y).toBe(true)
    await capture('03a-search-results')
    await fn.click()
    await expect(result).toBeVisible()
    await expect(result).toContainText('placeOrder')
    await expect(tour).toContainText('Search opened orderService.ts at placeOrder.')
    await expect(tour).toContainText('Click the highlighted Map button')
    await capture('03b-source-from-search')
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await expect(result).toBeHidden()
    await expect(title).toHaveText('Finding things')

    // ── The stops that open the real thing ───────────────────────────────
    await next(); await at('meaning', async () => {
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    })
    const nextButton = tour.getByRole('button', { name: 'Next' })
    await expect(nextButton).toBeDisabled()
    await page.keyboard.press('ArrowRight')
    await expect(title).toHaveText('Changing the map')
    const file = page.locator('.react-flow__node-file[data-tutorial-target="practice-file"]')
    const destination = page.locator('.react-flow__node-system[data-tutorial-target="practice-destination"]')
    await expect(file).toBeVisible()
    await expect(destination).toBeVisible()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await expect(search).toHaveCount(0)
    await expect(file).toHaveClass(/\bdraggable\b/)
    await expect(file).toContainText('receipts.ts')
    const from = (await file.boundingBox())!
    const to = (await destination.boundingBox())!
    const grab = async () => {
      await expect.poll(() => file.evaluate(node => {
        const rect = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      })).toBe(true)
      const origin = (await file.boundingBox())!
      await page.mouse.move(origin.x + origin.width / 2, origin.y + origin.height / 2)
      await page.mouse.down()
    }
    await grab()
    await page.mouse.move(from.x + from.width / 2, 50, { steps: 8 })
    await page.mouse.up()
    await expect(tour).toContainText('Drop receipts.ts inside Notifications to finish the move.')
    await expect(nextButton).toBeDisabled()
    await expect.poll(async () => {
      const position = await file.boundingBox()
      return position && [Math.round(position.x), Math.round(position.y)]
    }).toEqual([Math.round(from.x), Math.round(from.y)])
    await grab()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 })
    await expect(file).toHaveClass(/\bdragging\b/)
    await expect(unsorted).not.toHaveAttribute('data-receiving', 'true')
    await expect.poll(async () => (await file.boundingBox())?.x).not.toBe(from.x)
    await capture('04a-native-drag')
    await page.mouse.up()
    await expect(tour).toContainText('receipts.ts is now in Notifications')
    await expect(nextButton).toBeEnabled()
    await expect.poll(async () => {
      const [fileBox, destinationBox] = await Promise.all([file.boundingBox(), destination.boundingBox()])
      if (!fileBox || !destinationBox) return false
      const x = fileBox.x + fileBox.width / 2
      const y = fileBox.y + fileBox.height / 2
      return x >= destinationBox.x && x <= destinationBox.x + destinationBox.width
        && y >= destinationBox.y && y <= destinationBox.y + destinationBox.height
    }).toBe(true)
    await expect(page.locator('.ambio-tour__veil[data-leaving]')).toHaveCount(0)
    await capture('04b-file-moved')
    await next(); await at('infrastructure')
    await expect(page.getByRole('complementary', { name: 'Infrastructure' })).toContainText('PostgreSQL')
    await next(); await at('notes', async () => {
      await expect(page.locator('.react-flow__node').filter({ hasText: 'Start here.' })).toBeInViewport()
    })
    await next(); await at('sheets')
    // The file moved two lessons ago is not left selected.
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Drawings' })).toContainText('Gift cards')
    await next(); await at('draw', async () => {
      await expect(page.getByLabel('Sheet stencils')).toBeVisible()
      await expect(page.getByText('Gift Cards', { exact: true }).first()).toBeInViewport()
    })
    await next(); await at('agent')
    const practice = page.locator('[data-tutorial-target="practice-agent"]')
    await expect(practice.getByRole('textbox', { name: 'Instruction for your agent' })).toHaveValue(TUTORIAL_QUESTION)
    await expect(practice.getByRole('button', { name: /Client and model: Tutorial/ })).toBeDisabled()
    await expect(practice.getByRole('button', { name: 'Attach context' })).toBeDisabled()
    await expect(nextButton).toBeDisabled()
    const deliveries: string[] = []
    page.on('request', request => { if (request.url().includes('/api/canvas/send')) deliveries.push(request.url()) })
    const countNativeChatCalls = await app.evaluateHandle(({ ipcMain }) => {
      const counter = { calls: 0 }
      for (const channel of ['chat:create', 'chat:send']) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => { counter.calls++; throw new Error('Unexpected native chat request in the tutorial') })
      }
      return counter
    })
    await practice.getByRole('button', { name: 'Send' }).click()
    const cursor = page.locator('.ambio-agent-cursor').filter({ has: page.locator('.ambio-agent-cursor__tag', { hasText: 'Tutorial' }) })
    await expect(cursor).toHaveAttribute('data-verb', 'thinking')
    await capture('07a-agent-thinking')
    await expect(cursor).toHaveAttribute('data-verb', 'reading')
    await capture('07b-agent-reading')
    // It asks on the map and carries on; the person answers when they like.
    const asked = page.getByRole('group', { name: `Question on ${TUTORIAL_ASK.system}` })
    await asked.getByRole('button', { name: new RegExp(TUTORIAL_ASK.question.replace('?', '\\?')) }).click()
    await page.waitForTimeout(500)
    await capture('09b-question-open')
    await expect(cursor).toHaveAttribute('data-verb', 'editing', { timeout: 15_000 })
    const logo = cursor.locator('img.ambio-agent-cursor__logo')
    await expect(logo).toBeVisible()
    await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await capture('07c-agent-editing')
    await expect(practice).toContainText('before summing the order.', { timeout: 20_000 })
    await expect(nextButton).toBeEnabled()
    await expect(practice).toContainText('I kept the comment short.')
    await asked.getByRole('button', { name: new RegExp(`^${TUTORIAL_ASK.options[0].label}`) }).click()
    await expect(practice).toContainText('You asked for the reason')
    await expect(asked).toHaveCount(0, { timeout: 10_000 })
    await capture('07d-agent-reply')
    expect(deliveries).toEqual([])
    expect(await countNativeChatCalls.evaluate(counter => counter.calls)).toBe(0)
    await next(); await at('proposals')
    // Framed at the width the map has once the conversation has slid away.
    const [mapBox, refundsBox] = await Promise.all([canvas.boundingBox(), page.locator('.react-flow__node').filter({ hasText: 'Refunds' }).first().boundingBox()])
    expect(refundsBox!.width, 'the proposal is lost in an empty sheet').toBeGreaterThan(mapBox!.width * 0.3)
    const proposal = page.getByRole('region', { name: 'Agent proposals to review' })
    await expect(proposal).toContainText('Refunds')
    await expect(nextButton).toBeDisabled()
    await proposal.getByRole('button', { name: /^Approve/ }).first().click()
    await expect(tour).toContainText('Refunds is approved')
    await expect(nextButton).toBeEnabled()
    await next(); await at('compare')
    const loyalty = canvas.locator('.react-flow__node-system').filter({ has: page.getByText('Loyalty', { exact: true }) })
    await expect(loyalty).toHaveCount(1)
    await expect.poll(() => loyalty.evaluate(node => {
      const rect = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })).toBe(true)
    await page.locator('[data-tutorial-target="agent-conversation"] .ambio-turn__fold > summary').click()
    await page.getByRole('button', { name: 'Turn details' }).click()
    await expect(page.getByRole('region', { name: 'Turn details' })).toContainText('Sheet sent to agent')
    const comparison = page.getByRole('region', { name: 'Sheet comparison' })
    await expect(comparison).toContainText('Structure matches the live canvas')
    await comparison.scrollIntoViewIfNeeded()
    await capture('09a-loyalty-turn-details')
    await next(); await at('sessions')
    const sessions = page.getByRole('complementary', { name: 'Sessions' })
    await sessions.getByRole('button', { name: /^How does checkout work/ }).click()
    await expect(page.getByLabel('Messages')).toContainText('A checkout goes through four systems')
    await expect(tour).toHaveCount(0)
    await captureWindow('12a-session')
    await page.getByRole('button', { name: 'Close agent inbox' }).click()
    await expect(title).toHaveText('Sessions')
    await next(); await at('memory')
    const memory = page.getByRole('complementary', { name: 'Memory' })
    await memory.getByRole('button', { name: /AGENTS\.md/ }).click()
    await expect(result).toContainText('Money is whole cents everywhere')
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await expect(title).toHaveText('What your agents know')
    await next(); await at('changes')
    await expect(memory).toHaveCount(0)
    const review = page.getByRole('complementary', { name: 'Review Changes' })
    await review.getByRole('button', { name: /Add loyalty points/ }).click()
    await expect(page.getByRole('region', { name: /Changes to/ })).toBeVisible()
    const diff = page.getByLabel('Added src/loyalty/points.ts', { exact: true })
    await expect(diff.locator('.cm-content')).toContainText('pointsFor')
    await expect(tour).toHaveCount(0)
    await captureWindow('10a-commit-diff')
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await expect(title).toHaveText('Review Changes')
    await next(); await at('branches')
    const branch = page.locator('[data-tutorial-target="branch-chip"]')
    await expect(branch).toBeVisible()
    await branch.click()
    const sourceControl = page.getByRole('dialog', { name: 'Branches and worktrees' })
    await expect(sourceControl).toBeVisible()
    await expect(sourceControl).toContainText('main')
    await captureWindow('12a-source-control')
    await page.keyboard.press('Escape')
    await expect(title).toHaveText('Branches and worktrees')
    const branchesCard = (await tour.boundingBox())!
    const mapBeforeInvestigations = await viewport()
    const mapGuide = await tour.elementHandle()
    const investigations = page.getByRole('dialog', { name: 'Saved investigations' })
    const terminal = page.getByRole('complementary', { name: 'Terminal', exact: true })
    await next(); await at('investigations')
    expect((await tour.boundingBox())!.x).toBe(branchesCard.x)
    expect((await tour.boundingBox())!.y).toBe(branchesCard.y)
    await expect(terminal).toBeHidden()
    await tour.getByRole('button', { name: 'Back' }).click()
    await expect(title).toHaveText('Branches and worktrees')
    await expect(investigations).toHaveCount(0)
    expect(await mapGuide!.evaluate(node => node.isConnected)).toBe(true)
    expect(await viewport()).toBe(mapBeforeInvestigations)
    await next()
    await expect(title).toHaveText('Investigations')
    await investigations.getByRole('button', { name: /^Checkout total off by a cent/ }).click()
    const exitReplay = page.getByRole('button', { name: 'Exit replay' })
    await expect(exitReplay).toBeVisible()
    await expect(tour).toHaveCount(0)
    const story = page.getByRole('region', { name: 'Investigation steps' })
    await expect(story.getByRole('button', { name: /^Investigation step \d+ of/ })).toBeVisible()
    await captureWindow('13a-investigation-replay')
    await story.getByRole('button', { name: /^Investigation step \d+ of/ }).click()
    await story.getByRole('list', { name: 'All investigation steps' }).getByRole('button', { name: /The experiment finished/ }).last().click()
    await expect(story).toContainText('priceLines')
    await captureWindow('13c-investigation-run')
    await exitReplay.click()
    await expect(title).toHaveText('Investigations')
    await next(); await at('tools', async () => {
      await expect(page.locator('[data-tutorial-target="code-editor"]')).toContainText('priceLines')
    })
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await expect(terminal.getByRole('tab')).toHaveCount(1, { timeout: 15_000 })
    const screen = terminal.locator('.ambio-terminal__screen:not([hidden])')
    await screen.locator('textarea').focus()
    await page.keyboard.type('echo HARBOR_"TERMINAL"_READY')
    await page.keyboard.press('Enter')
    await expect(screen).toContainText('HARBOR_TERMINAL_READY', { timeout: 15_000 })
    await expect(title).toHaveText('Code, terminal and browser')
    await expect(tour.getByRole('button', { name: 'Exit tour' })).toBeVisible()
    await capture('14a-terminal')
    await tour.getByRole('button', { name: 'Back' }).click()
    await expect(title).toHaveText('Investigations')
    await expect(investigations).toBeVisible()
    await expect(page.locator('.ambio-terminal')).toHaveCount(0)
    await expect(page.locator('.ambio-workbench-sidebars')).toHaveCSS('width', '0px')
    await capture('13b-return-from-terminal')
    await next()
    await expect(title).toHaveText('Code, terminal and browser')
    await expect(terminal).toBeHidden()
    await next(); await at('help')
    await expect(tour.getByRole('list', { name: 'What you did in Harbor' }).getByRole('listitem')).toHaveCount(3)

    // ── Done: off to the launcher to open your own code ──────────────────
    await tour.getByRole('button', { name: 'Open my code' }).click()
    await expect(page.getByRole('button', { name: 'Switch project, Harbor' })).toHaveCount(0, { timeout: 15_000 })
    if (compact) await launcher.scrollIntoViewIfNeeded()
    await expect(launcher).toBeVisible()
    // The first arrival on the launcher says this is a pre-1.0 preview, once.
    const preview = page.getByRole('dialog', { name: 'An early preview' })
    await expect(preview).toBeVisible()
    await expect(preview.getByRole('link', { name: 'open an issue on GitHub' })).toHaveAttribute('href', /github\.com\/maxwmeadow\/Ambio\/issues/)
    await expect(preview.getByRole('link', { name: 'contributing guide' })).toHaveAttribute('href', /CONTRIBUTING\.md/)
    await expect(preview.getByRole('button', { name: 'Got it' })).toBeFocused()
    await expect(preview).toHaveCSS('opacity', '1')
    await capture('17-preview-notice')
    await preview.getByRole('button', { name: 'Got it' }).click()
    await expect(preview).toHaveCount(0)
    const listProjects = () => page.evaluate(() => window.ambio.listRecentProjects())
    expect(await listProjects()).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: TUTORIAL_PROJECT_ID })]))
    // Older builds persisted Harbor as an ordinary visible recent entry.
    await page.evaluate(id => window.ambio.setProjectHidden(id, false), TUTORIAL_PROJECT_ID)
    expect(await listProjects()).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: TUTORIAL_PROJECT_ID })]))
    expect(await page.evaluate(id => window.ambio.getRecentProject(id), TUTORIAL_PROJECT_ID)).toBeNull()
    await expect(page.locator('.ambio-launcher').getByText('Harbor', { exact: true })).toHaveCount(0)
    await capture('17-done')
    // Reset is a true reinstall, including completed practice and edited sample data.
    if (process.platform !== 'darwin') {
      const help = page.getByRole('menuitem', { name: 'Help', exact: true })
      await help.click()
      await page.getByRole('menuitem', { name: 'Getting Started', exact: true }).click()
      await expect(title).toHaveText('The Floor', { timeout: 30_000 })
      await tour.getByRole('button', { name: 'Exit tour' }).click()
      await expect(launcher).toBeVisible()
      await expect(preview).toHaveCount(0)
      await help.click()
      await page.getByRole('menuitem', { name: 'Start Tutorial Over' }).click()
      await expect(title).toHaveText('The Floor', { timeout: 30_000 })
      await tour.getByRole('button', { name: `1 of ${TOUR_STOPS.length}` }).click()
      await tour.getByRole('button', { name: 'Changing the map' }).click()
      await expect(file).toBeVisible()
      await expect(nextButton).toBeDisabled()
      await tour.getByRole('button', { name: 'Exit tour' }).click()
      await expect(launcher).toBeVisible()
    }
  } finally {
    await app?.close().catch(() => {})
    rmSync(home, { recursive: true, force: true })
  }
})
