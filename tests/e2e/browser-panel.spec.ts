import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

const pages: Record<string, string> = {
  '/': '<title>First page</title><h1>First</h1><a id="next" href="/second">Next</a> <a id="popup" href="/second" target="_blank">Popup</a>',
  '/second': '<title>Second page</title><h1>Second</h1>',
}
const files: Record<string, string> = { '/notes.txt': 'downloaded from the panel' }

test('the Browser panel loads a local server beside Message Agent and Terminal', async ({}, info) => {
  test.setTimeout(90000)
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname
    if (files[path]) {
      response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="notes.txt"' }).end(files[path])
      return
    }
    const body = pages[path]
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? 'missing')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const home = mkdtempSync(join(tmpdir(), 'ambio-browser-'))
  const root = join(home, 'project')
  mkdirSync(root); mkdirSync(join(home, '.ambio'))
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true }); mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Harbor', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  try {
    const page = await appWindow(app)
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForURL(/e2e=1/); await page.setViewportSize({ width: 1600, height: 900 })
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json:
      new URL(route.request().url()).pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : [] }))
    await skipAgentGuides(page)
    const workbenchUrl = new URL(page.url()); workbenchUrl.searchParams.delete('home'); await page.goto(workbenchUrl.toString())

    const browserButton = page.getByRole('button', { name: 'Browser', exact: true })
    await expect(browserButton).toBeVisible()
    const browser = page.getByRole('complementary', { name: 'Browser' })
    const address = browser.getByRole('combobox', { name: 'Address' })
    const downloadsFolder = join(home, 'Downloads')
    mkdirSync(downloadsFolder)
    await app.evaluate(({ app }, folder) => app.setPath('downloads', folder), downloadsFolder)
    const tabs = browser.getByRole('tab')
    const width = (panel: Locator) => panel.evaluate(element => (element as HTMLElement).offsetWidth)
    const left = async (el: Locator) => Math.round((await el.boundingBox())!.x)
    // The page is a native view, outside Playwright's reach: drive it from main.
    const inPage = (script: string) => app.evaluate(({ webContents }, [script, port]) => {
      const contents = webContents.getAllWebContents().find(item => item.getURL().includes(`:${port}`))
      // Return before the click navigates; the activation still counts as a person's click.
      return contents?.executeJavaScript(`setTimeout(() => { ${script} }); 0`, true)
    }, [script, port] as const)
    const pageShot = async (name: string) => {
      // Only the attached tab paints; a hidden one never answers capturePage.
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1)
        return view && 'webContents' in view ? (await (view as Electron.WebContentsView).webContents.capturePage()).toPNG().toString('base64') : ''
      })
      if (png) writeFileSync(info.outputPath(name + '.png'), Buffer.from(png, 'base64'))
    }

    await browserButton.click()
    await expect(browser).toBeVisible()
    await expect(browser).toContainText('Type an address')
    await expect(browser.getByRole('region', { name: 'Running on this computer' })).toBeVisible()
    await expect(browser.getByRole('region', { name: 'Running on this computer' })).not.toContainText('Looking for local servers')
    await browser.screenshot({ path: info.outputPath('start-page.png') })
    await address.fill(String(port))
    await address.press('Enter')
    await expect(tabs.first()).toContainText('First page')
    await expect(address).toHaveValue(`http://localhost:${port}/`)
    await expect(browser.getByRole('button', { name: 'Back' })).toBeDisabled()

    await inPage(`document.getElementById('next').click()`)
    await expect(tabs.first()).toContainText('Second page')
    await browser.getByRole('button', { name: 'Back' }).click()
    await expect(tabs.first()).toContainText('First page')
    await expect(browser.getByRole('button', { name: 'Forward' })).toBeEnabled()

    // A page's new window becomes a tab.
    await inPage(`document.getElementById('popup').click()`)
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toContainText('Second page')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await tabs.first().click()
    await pageShot('browser-page')

    // Three panels share the stack; the page box stays inside the browser panel.
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const agent = page.getByRole('complementary', { name: 'Agent inbox' })
    const terminal = page.getByRole('complementary', { name: 'Terminal' })
    await expect(agent).toBeVisible(); await expect(terminal).toBeVisible()
    await expect.poll(async () => (await left(browser)) < (await left(terminal)) && (await left(terminal)) < (await left(agent))).toBe(true)
    const stackWidth = await width(page.locator('.ambio-workbench-sidebars'))
    expect(stackWidth).toBeLessThanOrEqual(1600 - 260)
    expect(await width(browser)).toBeGreaterThanOrEqual(320)
    await page.screenshot({ path: info.outputPath('three-panels.png'), animations: 'disabled' })
    // The native page sits exactly over the panel's page box.
    const pageBounds = () => app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      const bounds = window.contentView.children.at(-1)?.getBounds()
      const zoom = window.webContents.getZoomFactor()
      return bounds && [bounds.x, bounds.y, bounds.width, bounds.height].map(value => Math.round(value / zoom))
    })
    const slot = async () => {
      const box = (await browser.locator('.ambio-browser__page').boundingBox())!
      return [box.x, box.y, box.width, box.height].map(Math.round)
    }
    await expect.poll(async () => JSON.stringify(await pageBounds()) === JSON.stringify(await slot())).toBe(true)
    // A menu over the page swaps in its picture, and the page comes back after.
    await page.keyboard.press('Control+Shift+P')
    await expect.poll(async () => (await pageBounds()) === undefined || (await browser.locator('.ambio-browser__snapshot').count()) > 0).toBe(true)
    await page.keyboard.press('Escape')
    await expect.poll(async () => JSON.stringify(await pageBounds()) === JSON.stringify(await slot())).toBe(true)

    // Hidden pages stay alive; reopening shows the same tabs.
    await browserButton.click()
    await expect(browser).toBeHidden()
    await browserButton.click()
    await expect(tabs).toHaveCount(2)
    await expect(tabs.first()).toContainText('First page')

    // Find in page.
    await address.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
    const findBox = browser.getByRole('textbox', { name: 'Find in page' })
    await expect(findBox).toBeFocused()
    await findBox.fill('Next')
    await expect(browser.locator('.ambio-browser__find-count')).toHaveText('1 of 1')
    await findBox.fill('nothing like this')
    await expect(browser.locator('.ambio-browser__find-count')).toHaveText('0 of 0')
    await findBox.press('Escape')
    await expect(findBox).toBeHidden()

    // Zoom keys inside the page, remembered for the site; the badge resets it.
    const key = (keyCode: string) => app.evaluate(({ BrowserWindow }, keyCode) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1) as Electron.WebContentsView
      view.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] })
    }, keyCode)
    await key('='); await key('=')
    const zoomBadge = browser.getByRole('button', { name: /^Zoom 125%/ })
    await expect(zoomBadge).toBeVisible()
    await key('-')
    await expect(browser.getByRole('button', { name: /^Zoom 110%/ })).toBeVisible()
    await browser.getByRole('button', { name: /^Zoom 110%/ }).click()
    await expect(browser.getByRole('button', { name: /^Zoom / })).toHaveCount(0)

    // History suggests pages while typing.
    await address.click()
    await address.fill('Second')
    const suggestion = browser.getByRole('option', { name: /Second page/ })
    await expect(suggestion).toBeVisible()
    await address.press('ArrowDown')
    await expect(suggestion).toHaveAttribute('aria-selected', 'true')
    await browser.screenshot({ path: info.outputPath('suggestions.png') })
    await address.press('Enter')
    await expect(tabs.first()).toContainText('Second page')
    await expect(browser.getByRole('listbox')).toHaveCount(0)
    await browser.getByRole('button', { name: 'Back' }).click()
    await expect(tabs.first()).toContainText('First page')

    // Downloads go straight to the Downloads folder without replacing a file.
    const downloads = browser.getByRole('list', { name: 'Downloads' })
    await inPage(`location.href = '/notes.txt'`)
    await expect(downloads.getByRole('listitem').filter({ hasText: 'notes.txt' })).toContainText('Show in folder')
    await inPage(`location.href = '/notes.txt'`)
    await expect(downloads.getByRole('listitem').filter({ hasText: 'notes (1).txt' })).toContainText('Show in folder')
    expect(readFileSync(join(downloadsFolder, 'notes.txt'), 'utf8')).toBe('downloaded from the panel')
    expect(existsSync(join(downloadsFolder, 'notes (1).txt'))).toBe(true)
    await browser.screenshot({ path: info.outputPath('downloads.png') })
    await downloads.getByRole('button', { name: 'Dismiss notes.txt' }).click()
    await expect(downloads.getByRole('listitem')).toHaveCount(1)

    // Local links opened in Ambio come to the panel; other sites go to the default browser.
    await app.evaluate(({ shell }) => {
      const opened: string[] = (globalThis as { opened?: string[] }).opened = []
      shell.openExternal = async (url: string) => { opened.push(url) }
    })
    await page.evaluate(url => { window.open(url) }, `http://localhost:${port}/second`)
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await page.evaluate(() => { window.open('https://example.com/') })
    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(['https://example.com/'])
    await expect(tabs).toHaveCount(2)

    // Ctrl+click an address the terminal prints.
    const screen = terminal.locator('.ambio-terminal__screen:not([hidden])')
    await expect(terminal.getByRole('tab')).toHaveCount(1, { timeout: 15000 })
    await screen.locator('textarea').focus()
    await page.keyboard.type(`node -e "console.log('Local:   http://' + '127.0.0.1:${port}/')"`)
    await page.keyboard.press('Enter')
    const printed = `http://127.0.0.1:${port}/`
    await expect(screen.locator('.xterm-rows')).toContainText(`Local:   ${printed}`, { timeout: 15000 })
    const point = await screen.locator('.xterm-rows').evaluate((rows, printed) => {
      const walker = document.createTreeWalker(rows, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(`Local:   ${printed}`)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at + 12); range.setEnd(node, at + 14)
        const box = range.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      return null
    }, printed)
    expect(point).not.toBeNull()
    await page.mouse.move(point!.x, point!.y)
    await page.mouse.click(point!.x, point!.y)
    await expect(tabs).toHaveCount(2)
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(modifier)
    await page.mouse.click(point!.x, point!.y)
    await page.keyboard.up(modifier)
    await expect(tabs).toHaveCount(3)
    await expect(tabs.nth(2)).toContainText('First page')
    await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true')

    // Clearing browsing data asks first, then forgets history.
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
    expect(await page.evaluate(() => window.ambio.browser.clearData())).toBe(true)
    expect(await page.evaluate(() => window.ambio.browser.suggest('Second'))).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await app.close(); server.close(); rmSync(home, { recursive: true, force: true })
  }
})
