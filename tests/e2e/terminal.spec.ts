import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { existsSync, readFileSync, realpathSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { closeDrawer, openDrawer } from './drawers'

const layoutWidth = (panel: Locator) => panel.evaluate(element => (element as HTMLElement).offsetWidth)

test('terminal runs a real interactive PTY alongside Message Agent', async ({}, info) => {
  test.setTimeout(90000)
  const home = mkdtempSync(join(tmpdir(), 'ambio-terminal-'))
  const root = join(home, 'project with spaces')
  mkdirSync(root); mkdirSync(join(home, '.ambio'))
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true }); mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'settings.json'), JSON.stringify({ theme: 'light' }))
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Terminal fixture', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const executablePath = process.env.AMBIO_TERMINAL_EXECUTABLE
  // HOME does not move Electron's profile on macOS: give this run its own.
  const profile = `--user-data-dir=${join(home, 'profile')}`
  const app = await electron.launch({ ...(executablePath ? { executablePath, args: [profile] } : { args: [profile, '.'] }), env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  try {
    const page = await appWindow(app)
    await page.emulateMedia({ colorScheme: null })
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForURL(/e2e=1/); await page.setViewportSize({ width: 1600, height: 900 })
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json:
      new URL(route.request().url()).pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : [] }))
    await skipAgentGuides(page)
    await page.evaluate(() => localStorage.setItem('ambio:sidebar-width', '550'))
    const workbenchUrl = new URL(page.url()); workbenchUrl.searchParams.delete('home'); await page.goto(workbenchUrl.toString())
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeVisible()
    await page.keyboard.press('Control+Backquote')
    const panel = page.getByRole('complementary', { name: 'Terminal', exact: true })
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('tab')).toHaveCount(1, { timeout: 15000 })
    await expect(panel.locator('footer')).toHaveCount(0)
    if (process.platform === 'win32') {
      await panel.getByLabel('Shell options', { exact: true }).click()
      await panel.getByRole('combobox', { name: 'Shell profile' }).click()
      await page.getByRole('option', { name: 'Command Prompt', exact: true }).click()
      await panel.getByRole('button', { name: 'New terminal', exact: true }).click()
      await panel.getByRole('button', { name: 'Close terminal 1', exact: true }).click()
    }
    const screen = panel.locator('.ambio-terminal__screen:not([hidden])')
    const input = screen.locator('textarea')
    const runChild = async (file: string) => {
      await input.focus()
      await page.keyboard.type(`node -e "const fs = require('node:fs'); fs.writeFileSync('${file}.tmp', String(process.pid)); fs.renameSync('${file}.tmp', '${file}'); setInterval(() => {}, 1000)"`)
      await page.keyboard.press('Enter')
      await expect.poll(() => existsSync(join(root, file))).toBe(true)
      return Number(readFileSync(join(root, file), 'utf8'))
    }
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    await input.focus()
    await page.keyboard.type(`node -e "console.log('AMBIO_' + 'PTY_OK', process.cwd(), process.stdout.isTTY, process.stdin.isTTY)"`)
    await page.keyboard.press('Enter')
    await expect(screen).toContainText('AMBIO_PTY_OK', { timeout: 15000 })
    await expect(screen).toContainText(realpathSync(root))
    await expect(screen).toContainText('true true')
    await app.evaluate(({ clipboard }) => clipboard.writeText(`node -e "console.log('PASTE_' + 'OK')"`))
    await input.focus(); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v'); await page.keyboard.press('Enter')
    await expect(screen).toContainText('PASTE_OK')
    await page.keyboard.type(`node -e "const fs = require('node:fs'); const timer = setInterval(() => { if (fs.existsSync('release-output')) { clearInterval(timer); process.stdout.write('HIDDEN_' + 'OUTPUT\\n', () => fs.writeFileSync('output-written', '')); } }, 20)"`)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+Backquote'); await expect(panel).toBeHidden()
    writeFileSync(join(root, 'release-output'), '')
    await expect.poll(() => existsSync(join(root, 'output-written'))).toBe(true)
    await page.keyboard.press('Control+Backquote'); await expect(panel).toBeVisible()
    await expect(screen).toContainText('HIDDEN_OUTPUT')
    await expect(screen.locator('.scrollbar.vertical')).toHaveCSS('display', 'none')
    await expect(screen.locator('.xterm-viewport')).toHaveCSS('background-color', 'rgb(32, 43, 40)')
    await input.focus()
    await page.keyboard.type(`node --no-warnings -e "console.log('SCROLLBACK_' + 'TOP'); for (let i = 0; i < 100; i++) console.log(i); console.log('SCROLLBACK_' + 'BOTTOM')"`)
    await page.keyboard.press('Enter')
    await expect(screen).toContainText('SCROLLBACK_BOTTOM')
    const scrollable = screen.locator('.xterm-scrollable-element')
    await scrollable.hover({ position: { x: 12, y: 60 } })
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -120)
    await expect(screen).toContainText('SCROLLBACK_TOP')
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 120)
    await expect(screen).toContainText('SCROLLBACK_BOTTOM')
    const before = await layoutWidth(panel)
    expect(before).toBe(550)
    const handle = panel.getByRole('separator', { name: 'Terminal width' })
    await handle.focus(); await handle.press('ArrowLeft')
    await expect.poll(() => layoutWidth(panel)).toBeGreaterThan(before)
    await input.focus()
    await page.keyboard.type(`node -e "console.log('SIZE_' + 'OK', process.stdout.columns, process.stdout.rows)"`); await page.keyboard.press('Enter')
    await expect(screen).toContainText('SIZE_OK')
    const signalChild = await runChild('signal-child.pid')
    await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
    await expect(screen.locator('.xterm-viewport')).toHaveCSS('background-color', 'rgb(24, 24, 24)')
    await expect(screen).toContainText('SCROLLBACK_BOTTOM')
    expect(alive(signalChild)).toBe(true)
    await page.keyboard.press('Control+c')
    await expect.poll(() => alive(signalChild)).toBe(false)
    // cmd asks whether to terminate a batch job only for batch wrappers; node is a native executable.
    await page.keyboard.type(`node -e "console.log('SIGNAL_' + 'OK')"`); await page.keyboard.press('Enter')
    await expect(screen).toContainText('SIGNAL_OK')
    const stack = page.locator('.ambio-workbench-sidebars')
    const workbench = page.locator('.ambio-project-workbench')
    const settled = () => expect.poll(() => workbench.evaluate(element =>
      element.getAnimations().filter(animation => animation instanceof CSSTransition).length,
    )).toBe(0)
    const messageAgent = page.getByRole('button', { name: /^Message agent/ })
    const terminalButton = page.getByRole('button', { name: 'Terminal', exact: true })
    const agent = page.getByRole('complementary', { name: 'Agent inbox' })
    const hideTerminal = panel.getByRole('button', { name: 'Hide terminal' })
    const hideAgent = agent.getByRole('button', { name: 'Close agent inbox' })
    const expectOrder = async (left: Locator, right: Locator) => {
      await settled()
      const leftBounds = (await left.boundingBox())!
      const rightBounds = (await right.boundingBox())!
      const stackBounds = (await stack.boundingBox())!
      expect(leftBounds.x).toBeCloseTo(stackBounds.x, 0)
      expect(leftBounds.x + leftBounds.width).toBeCloseTo(rightBounds.x, 0)
      expect(rightBounds.x + rightBounds.width).toBeCloseTo(stackBounds.x + stackBounds.width, 0)
      expect(leftBounds.x).toBeCloseTo(await page.locator('[data-ambio-canvas]').first().evaluate(element => element.getBoundingClientRect().right), 0)
    }
    await settled()
    const terminalWidth = await layoutWidth(panel)
    const session = await panel.getByRole('tab').getAttribute('id')
    await messageAgent.click()
    await expectOrder(panel, agent)
    expect(await layoutWidth(panel)).toBe(terminalWidth)
    const expectHeaderHeight = async (height: number) => {
      await expect(agent.locator('header').first()).toHaveCSS('height', `${height}px`)
      await expect(panel.locator('header')).toHaveCSS('height', `${height}px`)
    }
    await expectHeaderHeight(34)
    await expect(page.getByRole('button', { name: 'Swap sidebars' })).toHaveCount(0)
    const glyph = (button: Locator) => button.locator('svg').evaluate(svg => svg.outerHTML)
    expect(await glyph(panel.getByRole('button', { name: 'New terminal', exact: true })))
      .toBe(await glyph((await openDrawer(page, 'Sessions')).getByRole('button', { name: 'New conversation', exact: true })))
    expect(await glyph(hideTerminal)).toBe(await glyph(hideAgent))
    await closeDrawer(page)
    // The panels slide back into the drawer's room; the handle moves with them.
    await settled()
    const composer = agent.getByRole('textbox', { name: 'Instruction for your agent' })
    await composer.fill('Draft stays beside the shell')
    const previousAgentWidth = await layoutWidth(agent)
    expect(previousAgentWidth).toBe(550)
    const agentHandle = (await agent.getByRole('separator', { name: 'Resize the agent panel' }).boundingBox())!
    await page.mouse.move(agentHandle.x + agentHandle.width / 2, agentHandle.y + 100)
    await page.mouse.down(); await page.mouse.move(agentHandle.x - 80, agentHandle.y + 100); await page.mouse.up()
    await expect.poll(() => layoutWidth(agent)).toBeGreaterThan(previousAgentWidth + 75)
    const agentWidth = await layoutWidth(agent)
    expect(await layoutWidth(panel)).toBe(terminalWidth)
    await handle.press('ArrowRight')
    await expect.poll(() => layoutWidth(panel)).toBe(terminalWidth - 32)
    expect(await layoutWidth(agent)).toBe(agentWidth)
    const dragTerminal = async (distance: number) => {
      const bounds = (await handle.boundingBox())!
      const x = bounds.x + bounds.width / 2
      const y = bounds.y + 100
      await page.mouse.move(x, y)
      await page.mouse.down(); await page.mouse.move(x + distance, y); await page.mouse.up()
    }
    await expect(handle).toHaveAttribute('aria-valuemin', '180')
    await dragTerminal(terminalWidth - 32)
    await expect.poll(() => layoutWidth(panel)).toBe(180)
    expect(await layoutWidth(agent)).toBe(agentWidth)
    await dragTerminal(180 - (terminalWidth - 32))
    await expect.poll(() => layoutWidth(panel)).toBe(terminalWidth - 32)
    await input.focus()
    await page.keyboard.press('Escape')
    await expect(agent).toBeVisible()
    // The shell received that Escape; in bash it is a Meta prefix that would
    // swallow the next key typed. Cancel it before going on.
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+Backquote')
    await expect(panel).toBeHidden()
    await expect(agent).toBeVisible()
    await settled()
    expect(await layoutWidth(agent)).toBe(agentWidth)
    await terminalButton.click()
    await expectOrder(agent, panel)
    await expect(composer).toHaveValue('Draft stays beside the shell')
    await expect(panel.getByRole('tab')).toHaveAttribute('id', session!)
    await expect(screen).toContainText('SIGNAL_OK')
    await page.screenshot({ path: info.outputPath('stacked-sidebars.png') })
    await page.setViewportSize({ width: 900, height: 600 })
    await expect.poll(() => layoutWidth(stack)).toBe(640)
    await expectOrder(agent, panel)
    await expectHeaderHeight(34)
    expect(await layoutWidth(panel)).toBe(180)
    await expect.poll(() => screen.locator('.xterm-screen').evaluate(grid => {
      const host = grid.closest('.ambio-terminal__host')!.getBoundingClientRect()
      const bounds = grid.getBoundingClientRect()
      return bounds.right <= host.right + 1 && bounds.bottom <= host.bottom + 1
    })).toBe(true)
    await expect(hideAgent).toBeInViewport()
    await expect(hideTerminal).toBeInViewport()
    await expect(panel.getByLabel('Shell options', { exact: true })).toBeInViewport()
    await page.screenshot({ path: info.outputPath('stacked-sidebars-narrow.png') })
    await page.setViewportSize({ width: 1600, height: 900 })
    await expect.poll(() => layoutWidth(agent)).toBe(agentWidth)
    await expect.poll(() => layoutWidth(panel)).toBe(terminalWidth - 32)
    await hideAgent.click()
    await expect(agent).toBeHidden()
    await expect(panel.getByRole('tab')).toHaveAttribute('id', session!)
    // Closing a sidebar hands focus back once it has slid away; type after that.
    await settled()
    await input.focus(); await expect(input).toBeFocused()
    await page.keyboard.type('exit 0'); await page.keyboard.press('Enter')
    await expect(panel.getByRole('tab')).toContainText('exited 0')
    await panel.getByRole('button', { name: 'Close terminal 1', exact: true }).click()
    await expect(panel.getByRole('tab')).toHaveCount(0)
    await panel.getByRole('button', { name: 'New terminal', exact: true }).click()
    await expect(panel.getByRole('tab')).toHaveCount(1)
    // A foreground child must terminate with its tab and with renderer reload.
    const tabChild = await runChild('tab-child.pid')
    await panel.getByRole('button', { name: 'Close terminal 1', exact: true }).click()
    await expect.poll(() => alive(tabChild)).toBe(false)
    await panel.getByRole('button', { name: 'New terminal', exact: true }).click()
    const reloadChild = await runChild('reload-child.pid')
    await page.reload()
    await expect.poll(() => alive(reloadChild)).toBe(false)
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeVisible()
    await page.keyboard.press('Control+Backquote')
    await expect(panel.getByRole('tab')).toHaveCount(1)
    expect(await layoutWidth(panel)).toBe(terminalWidth - 32)
    expect(errors).toEqual([])
    const refused = await page.evaluate(async () => {
      try { await window.ambio.terminal.start({ id: 'bad', workspaceId: 'unregistered', profileId: '', cols: 80, rows: 24 }); return false } catch { return true }
    })
    expect(refused).toBe(true)
    // Seek within each transition before the closing contents are hidden.
    const motion = async (trigger: Locator, sidebar: 'agent' | 'terminal') => {
      const result = await trigger.evaluate(async (button, sidebar) => {
        const workbench = button.closest('.ambio-project-workbench')!
        const stack = workbench.querySelector('.ambio-workbench-sidebars')!
        const slot = stack.querySelector<HTMLElement>(`[data-sidebar="${sidebar}"]`)!
        // The transition exists once style is recalculated, which can come after
        // the style change itself: look straight after the click, then each frame.
        const transition = await new Promise<Animation>((resolve, reject) => {
          const deadline = performance.now() + 2000
          const look = () => {
            const animation = workbench.getAnimations().find(item => item instanceof CSSTransition &&
              item.transitionProperty === `--workbench-${sidebar}-visible-width`)
            if (animation) { animation.pause(); resolve(animation); return }
            if (performance.now() > deadline) { reject(new Error('Sidebar did not animate')); return }
            requestAnimationFrame(look)
          }
          ;(button as HTMLElement).click()
          look()
        })
        const frames = []
        for (const fraction of [.25, .5, .75]) {
          transition.currentTime = Number(transition.effect!.getComputedTiming().duration) * fraction
          const bounds = slot.getBoundingClientRect()
          const edge = stack.getBoundingClientRect().left
          const canvas = document.querySelector<HTMLElement>('[data-ambio-canvas]')!
          const exposed = document.elementFromPoint(edge - 8, bounds.top + 100)
          frames.push({ width: bounds.width, edgeDifference: edge - canvas.getBoundingClientRect().right,
            liveCanvas: Boolean(exposed?.closest('[data-ambio-canvas]')),
            slotAtEdge: Math.abs(bounds.left - edge) < 1,
            rightEdge: bounds.right })
        }
        const inert = slot.inert
        transition.finish()
        return { frames, inert }
      }, sidebar)
      await settled()
      return result
    }
    const closingRight = await motion(hideTerminal, 'terminal')
    await expect(page.locator('.ambio-workbench-sidebar:visible')).toHaveCount(0)
    const openingAgent = await motion(messageAgent, 'agent')
    expect(await layoutWidth(agent)).toBe(agentWidth)
    const openingRight = await motion(terminalButton, 'terminal')
    await expectOrder(agent, panel)
    const closingLeft = await motion(hideAgent, 'agent')
    await expect(agent).toBeHidden()
    await expect(panel).toBeVisible()
    const terminalLeft = (await panel.boundingBox())!.x
    for (const [result, fullWidth, inert, atEdge] of [
      [closingRight, terminalWidth - 32, true, true],
      [openingAgent, agentWidth, false, true],
      [openingRight, terminalWidth - 32, false, false],
      [closingLeft, agentWidth, true, true],
    ] as const) {
      for (const frame of result.frames) {
        expect(frame.width).toBeGreaterThan(0)
        expect(frame.width).toBeLessThan(fullWidth)
        expect(Math.abs(frame.edgeDifference)).toBeLessThan(1)
        expect(frame.liveCanvas).toBe(true)
        expect(frame.slotAtEdge).toBe(atEdge)
      }
      expect(result.inert).toBe(inert)
    }
    for (const frame of closingLeft.frames) expect(frame.rightEdge).toBeCloseTo(terminalLeft, 0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await hideTerminal.click()
    await expect(panel).toBeHidden()
    await page.keyboard.press('Control+Backquote'); await expect(panel).toBeVisible()
    expect(await workbench.evaluate(element => element.getAnimations().length)).toBe(0)

    const savedWidths = () => page.evaluate(() => [
      localStorage.getItem('ambio:workbench-agent-width'),
      localStorage.getItem('ambio:workbench-terminal-width'),
    ])
    const grid = screen.locator('.xterm-screen')
    const dragDividerTo = async (divider: Locator, sidebar: Locator, positions: [number, number, boolean?][]) => {
      const grip = (await divider.boundingBox())!
      const grabX = grip.x + grip.width / 2
      const y = grip.y + 100
      const offset = grabX - (await sidebar.boundingBox())!.x
      const saved = await savedWidths()
      const columnsWidth = await layoutWidth(grid)
      const transcript = sidebar.locator('.ambio-inbox__history')
      const transcriptWidth = await transcript.count() ? await layoutWidth(transcript) : null
      const reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
      await page.mouse.move(grabX, y)
      await page.mouse.down()
      for (const [left, expected, snapped] of positions) {
        await page.mouse.move(left + offset, y)
        await expect.poll(async () => (await sidebar.boundingBox())!.x).toBe(expected)
        expect(await savedWidths()).toEqual(saved)
        expect(await layoutWidth(grid)).toBe(columnsWidth)
        if (transcriptWidth !== null) expect(await layoutWidth(transcript)).toBe(transcriptWidth)
        if (snapped) {
          await expect(divider).toHaveAttribute('data-snapped', '')
          expect(await divider.evaluate(element => getComputedStyle(element, '::after').animationName))
            .toBe(reducedMotion ? 'none' : 'ambio-sidebar-snap')
        } else {
          await expect(divider).not.toHaveAttribute('data-snapped', '')
        }
      }
      await expect(page.locator('.ambio-sidebar-snap-guides')).toHaveCount(0)
      await page.mouse.up()
      await expect(workbench).not.toHaveAttribute('data-sidebar-resizing', /./)
      await expect(divider).not.toHaveAttribute('data-snapped', '')
    }
    const midpoint = 800
    const twoThirds = Math.round(1600 * 2 / 3)
    const terminalRestingLeft = (await panel.boundingBox())!.x
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await dragDividerTo(handle, panel, [
      [midpoint + 12, midpoint, true],
      [midpoint + 24, midpoint, true],
      [midpoint + 25, midpoint + 25],
      [terminalRestingLeft, terminalRestingLeft],
    ])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await messageAgent.click()
    await expectOrder(panel, agent)
    const agentDivider = agent.getByRole('separator', { name: 'Resize the agent panel' })
    await dragDividerTo(agentDivider, agent, [[twoThirds + 8, twoThirds, true]])
    await expect.poll(() => layoutWidth(agent.locator('.ambio-inbox__history'))).toBe(1600 - twoThirds - 1)
    expect(await layoutWidth(panel)).toBe(terminalWidth - 32)
    const wideGrid = await layoutWidth(grid)
    await dragDividerTo(handle, panel, [[midpoint - 8, midpoint, true], [twoThirds - 8, twoThirds - 180]])
    expect((await agent.boundingBox())!.x).toBe(twoThirds)
    expect(await layoutWidth(panel)).toBe(180)
    await expect(handle).toHaveAttribute('aria-valuenow', '180')
    await expect.poll(savedWidths).toEqual([String(1600 - twoThirds), '180'])
    await expect.poll(() => layoutWidth(grid)).toBeLessThan(wideGrid)
    await hideAgent.click()
    await expect(agent).toBeHidden()
    await dragDividerTo(handle, panel, [[terminalRestingLeft, terminalRestingLeft]])

    // Crowded tabs scroll in one row, keeping the active tab and its close button visible.
    const newTerminal = panel.getByRole('button', { name: 'New terminal', exact: true })
    for (let i = 0; i < 6; i++) await newTerminal.click()
    const tabs = panel.getByRole('tablist', { name: 'Terminal sessions' })
    await expect(tabs.getByRole('tab')).toHaveCount(7)
    const last = tabs.getByRole('tab').last()
    await expect(last).toHaveAttribute('aria-selected', 'true')
    const closeLast = tabs.getByRole('button', { name: 'Close terminal 7' })
    await expect(closeLast).toBeInViewport({ ratio: .98 })
    await page.setViewportSize({ width: 460, height: 900 })
    await expect.poll(() => layoutWidth(panel)).toBeLessThanOrEqual(391)
    await expect(closeLast).toBeInViewport({ ratio: .98 })
    const overflow = await tabs.evaluate(strip => ({
      horizontal: strip.scrollWidth > strip.clientWidth,
      vertical: strip.scrollHeight > strip.clientHeight,
    }))
    expect(overflow).toEqual({ horizontal: true, vertical: false })
    const first = tabs.getByRole('tab').first()
    await last.focus()
    await last.press('Home')
    await expect(first).toBeFocused()
    await expect(first).toBeInViewport({ ratio: .98 })
    await first.press('End')
    await expect(last).toBeFocused()
    await expect(last).toBeInViewport({ ratio: .98 })
    await expect(newTerminal).toBeInViewport({ ratio: .98 })
    await panel.locator('header').screenshot({ path: info.outputPath('terminal-tabs-overflow.png') })

    await panel.getByRole('button', { name: 'Hide terminal' }).click()
    await expect(panel).toBeHidden()
  } finally { await app.close(); rmSync(home, { recursive: true, force: true }) }
})
