import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

const layoutWidth = (panel: Locator) => panel.evaluate(element => (element as HTMLElement).offsetWidth)

test('dragging the sidebar stack to the left rail hides and restores the map', async ({}, info) => {
  test.setTimeout(90000)
  const home = mkdtempSync(join(tmpdir(), 'ambio-map-rail-'))
  const root = join(home, 'project with spaces')
  mkdirSync(root); mkdirSync(join(home, '.ambio'))
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true }); mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'settings.json'), JSON.stringify({ theme: 'dark' }))
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Harbor', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  // HOME does not move Electron's profile on macOS: give this run its own.
  const app = await electron.launch({ args: [`--user-data-dir=${join(home, 'profile')}`, '.'], env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  try {
    const page = await appWindow(app)
    await page.emulateMedia({ colorScheme: null })
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForURL(/e2e=1/); await page.setViewportSize({ width: 1440, height: 860 })
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json:
      new URL(route.request().url()).pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : [] }))
    const message = {
      id: 'session', threadId: 'session', workspaceId: 'demo', sheetId: null, selection: '[]', status: 'answered',
      note: 'Where does the app remember which conversation was open?',
      createdAt: Date.now() - 125000, reply: { agent: 'claude-code', createdAt: Date.now() - 112000,
        body: 'The session list keeps the last conversation ID for each project. When the phone reconnects, the app looks up that ID in the latest list.\n\nIf the conversation is gone, it opens the project inbox instead.' },
    }
    const followUp = {
      ...message, id: 'reconnect', note: 'What happens if a reply comes in while the phone is offline?',
      createdAt: Date.now() - 61000, reply: { agent: 'claude-code', createdAt: Date.now() - 49000,
        body: 'The computer keeps the reply. The phone asks for everything it missed when the session reconnects.\n\n**To check it locally**\n\n1. Open a conversation on your phone and switch on airplane mode.\n2. Finish a turn on the computer.\n3. Reconnect the phone and check that the reply appears once.' },
    }
    await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { messages: [followUp, message], nextCursor: '', availableCount: 2 } }))
    await skipAgentGuides(page)
    await page.evaluate(() => localStorage.setItem('ambio:sidebar-width', '550'))
    const workbenchUrl = new URL(page.url()); workbenchUrl.searchParams.delete('home'); await page.goto(workbenchUrl.toString())
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toBeVisible()
    const stack = page.locator('.ambio-workbench-sidebars')
    const rail = page.locator('.ambio-map-rail')
    const map = page.locator('[data-ambio-canvas]').first()
    const agentButton = page.getByRole('button', { name: /^Message agent/ })
    const terminalButton = page.getByRole('button', { name: 'Terminal', exact: true })
    const agent = page.getByRole('complementary', { name: 'Agent inbox' })
    const terminal = page.getByRole('complementary', { name: 'Terminal' })
    const left = async (el: Locator) => Math.round((await el.boundingBox())!.x)
    const drag = async (handle: Locator, target: number) => {
      // A panel that just opened can still be sliding in after its layout
      // width is final: grab the handle once it has stopped moving.
      // Readings 100ms apart: two in the same frame always agree.
      let rect: Awaited<ReturnType<Locator['boundingBox']>> = null
      await expect.poll(async () => {
        const previous = rect
        rect = await handle.boundingBox()
        return !!previous && JSON.stringify(rect) === JSON.stringify(previous)
      }, { intervals: [100] }).toBe(true)
      rect = rect!
      const x = rect.x + rect.width / 2
      await page.mouse.move(x, rect.y + 100)
      await page.mouse.down()
      await page.mouse.move(target, rect.y + 100, { steps: 12 })
      await page.mouse.up()
      await page.mouse.move(510, 32)
    }
    const shot = async (name: string) => {
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
    }
    await agentButton.click()
    await expect.poll(() => left(stack)).toBe(890)
    const handle = agent.getByRole('separator', { name: 'Resize the agent panel' })
    await expect(map).toBeVisible()
    const camera = () => map.evaluate(el => {
      const { width, height } = el.getBoundingClientRect()
      const view = new DOMMatrixReadOnly(getComputedStyle(el.querySelector('.react-flow__viewport')!).transform)
      return [Math.round(width / 2 - view.e), Math.round(height / 2 - view.f), view.a]
    })
    // The two edge controls should stay put through the snap, down to
    // the position of their glyphs and the Infrastructure label.
    await page.getByRole('button', { name: 'Collapse Drawings' }).click()
    const drawings = page.getByRole('button', { name: 'Expand Drawings' })
    const infra = page.getByRole('button', { name: 'Open infrastructure', exact: true })
    await expect.poll(() => left(map)).toBe(0)
    const edges = async () => Promise.all([
      drawings.boundingBox(), drawings.locator('svg').boundingBox(),
      infra.boundingBox(), infra.locator('svg').boundingBox(),
      infra.locator('.ambio-infra-sidebar-tab__label').boundingBox(),
    ])
    const originalEdges = await edges()
    const before = await camera()
    await drag(handle, 10)
    await expect.poll(() => left(stack)).toBe(28)
    await expect(map).toBeHidden()
    await expect(rail).toBeVisible()
    expect(await layoutWidth(rail)).toBe(28)
    expect(await edges()).toEqual(originalEdges)
    await expect(agent).toContainText('The computer keeps the reply')
    await shot('message-agent')
    await rail.getByRole('button', { name: 'Restore map' }).click()
    await expect.poll(() => left(stack)).toBe(890)
    await expect.poll(camera).toEqual(before)
    expect(await edges()).toEqual(originalEdges)
    await handle.press('End')
    await expect(rail).toBeVisible()

    await terminalButton.click()
    await expect(terminal.getByRole('tab').first()).toBeVisible()
    await expect.poll(() => layoutWidth(terminal)).toBe(550)
    await expect.poll(() => left(stack)).toBe(28)
    const session = await terminal.getByRole('tab').first().getAttribute('id')
    await drag(terminal.getByRole('separator'), 965)
    await expect.poll(() => left(terminal)).toBeGreaterThan(950)
    expect(await left(stack)).toBe(28)
    await shot('agent-and-terminal')

    await drag(rail.locator('[role=separator]'), 585)
    await expect(map).toBeVisible()
    await expect.poll(() => left(stack)).toBeGreaterThan(565)
    await expect(rail).toBeHidden()
    expect(await edges()).toEqual(originalEdges)
    await shot('map-restored')

    // Even with the leading panel at minimum width the rail can move right.
    await drag(handle, 4)
    await drag(terminal.getByRole('separator'), 100)
    await expect.poll(() => layoutWidth(agent)).toBe(360)
    await drag(rail.locator('[role=separator]'), 420)
    await expect.poll(() => left(stack)).toBeGreaterThan(410)
    await expect(map).toBeVisible()
    await drag(handle, 4)
    await agentButton.click()
    await expect(agent).toBeHidden()
    await expect.poll(() => left(terminal)).toBe(28)
    await expect(terminal.getByRole('tab').first()).toHaveAttribute('id', session!)
    await rail.getByRole('button', { name: 'Expand Drawings' }).click()
    await expect(map).toBeVisible()
    await expect(page.getByRole('button', { name: 'Collapse Drawings' })).toBeVisible()
    await expect.poll(() => left(terminal)).toBe(890)
    await drag(terminal.getByRole('separator'), 10)
    await rail.getByRole('button', { name: 'Open infrastructure' }).click()
    await expect(page.getByRole('complementary', { name: 'Infrastructure', exact: true })).toBeVisible()
    await expect(map).toBeVisible()
    await drag(terminal.getByRole('separator'), 10)
    await expect(rail).toBeVisible()
    await page.getByRole('button', { name: 'Code', exact: true }).click()
    await expect(rail).toBeHidden()
    await expect.poll(() => left(stack)).toBeGreaterThanOrEqual(320)
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await drag(terminal.getByRole('separator'), 10)
    await expect(rail).toBeVisible()
    await terminalButton.click()
    await expect(terminal).toBeHidden()
    await expect(map).toBeVisible()
    expect(errors).toEqual([])
  } finally { await app.close(); rmSync(home, { recursive: true, force: true }) }
})
