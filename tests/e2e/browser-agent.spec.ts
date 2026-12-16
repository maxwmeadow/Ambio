import { _electron as electron, expect, test } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { browserCall } from '../../mcp/browserTool'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

const home = `<title>Agent home</title><h1>Sign up</h1>
<label>Name <input id="name"></label> <button id="greet" onclick="document.getElementById('out').textContent = 'Hello, ' + document.getElementById('name').value">Greet</button>
<p id="out"></p>
<form action="/result"><input name="q" aria-label="Search"></form>
<script>console.log('hello from page'); console.error('boom')</script>`

test('an agent drives the Browser panel through the browser tool', async ({}, info) => {
  test.setTimeout(90000)
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    const body = url.pathname === '/' ? home : url.pathname === '/result' ? `<title>Results</title><h1>Results for ${url.searchParams.get('q')}</h1>` : ''
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body || 'missing')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const folder = mkdtempSync(join(tmpdir(), 'ambio-browser-agent-'))
  const root = join(folder, 'project')
  mkdirSync(root); mkdirSync(join(folder, '.ambio'))
  mkdirSync(join(folder, 'AppData', 'Roaming'), { recursive: true }); mkdirSync(join(folder, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(folder, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Harbor', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, HOME: folder, USERPROFILE: folder, APPDATA: join(folder, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(folder, 'AppData', 'Local'), AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  const discovery = join(folder, '.ambio', 'browser-endpoint.json')
  const call = async (caller: string, args: Record<string, unknown>) => {
    const result = await browserCall(args, caller, discovery)
    const text = result.content.find(item => item.type === 'text')?.text ?? ''
    if (result.isError) throw new Error(text)
    return { text, result }
  }
  const refOf = (text: string, pattern: RegExp) => Number(text.split('\n').find(line => pattern.test(line))?.match(/^\[(\d+)\]/)?.[1])
  try {
    const page = await appWindow(app)
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForURL(/e2e=1/); await page.setViewportSize({ width: 1600, height: 900 })
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json:
      new URL(route.request().url()).pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : [] }))
    await skipAgentGuides(page)
    const workbenchUrl = new URL(page.url()); workbenchUrl.searchParams.delete('home'); await page.goto(workbenchUrl.toString())
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toBeVisible()
    await expect.poll(() => existsSync(discovery)).toBe(true)

    expect((await call('agent-a', { op: 'tabs' })).text).toBe('No tabs are open in the Browser panel.')
    await expect(call('agent-a', { op: 'read' })).rejects.toThrow('No page is open')

    // open shows the page in the panel, in the agent's own tab, and reads it.
    const opened = (await call('agent-a', { op: 'open', url: `127.0.0.1:${port}` })).text
    expect(opened).toContain('Page: Agent home')
    expect(opened).toContain('# Sign up')
    const browser = page.getByRole('complementary', { name: 'Browser' })
    await expect(browser).toBeVisible()
    const tabs = browser.getByRole('tab')
    await expect(tabs).toHaveCount(1)
    await expect(tabs.first()).toContainText('Agent home')
    await expect(tabs.first().getByRole('img', { name: 'Opened by an agent' })).toBeVisible()

    const consoleText = (await call('agent-a', { op: 'console' })).text
    expect(consoleText).toContain('info: hello from page')
    expect(consoleText).toContain('error: boom')

    // type and click arrive as real input and read the page again.
    const typed = (await call('agent-a', { op: 'type', ref: refOf(opened, /textbox "Name"/), text: 'Max' })).text
    expect(typed).toMatch(/textbox "Name" = "Max"/)
    const clicked = (await call('agent-a', { op: 'click', ref: refOf(typed, /button "Greet"/) })).text
    expect(clicked).toContain('Hello, Max')
    const searched = (await call('agent-a', { op: 'type', ref: refOf(clicked, /textbox "Search"/), text: 'maps', submit: true })).text
    expect(searched).toContain(`URL: http://127.0.0.1:${port}/result?q=maps`)
    expect(searched).toContain('# Results for maps')
    await expect(tabs.first()).toContainText('Results')
    await expect(call('agent-a', { op: 'click', ref: 40 })).rejects.toThrow('Nothing has ref 40')

    // A screenshot is saved for the agent to show with ![caption](path).
    const shot = await call('agent-a', { op: 'screenshot' })
    const path = /^Saved (.+\.png)$/m.exec(shot.text)?.[1] ?? ''
    expect(path.startsWith(join(folder, '.ambio', 'browser-screenshots'))).toBe(true)
    expect(readFileSync(path).subarray(1, 4).toString()).toBe('PNG')
    expect(shot.result.content.some(item => item.type === 'image')).toBe(true)
    await browser.screenshot({ path: info.outputPath('agent-tab.png') })

    // Another agent gets a tab of its own; tabs tells each which is theirs.
    expect((await call('agent-b', { op: 'open', url: `http://127.0.0.1:${port}/result?q=b` })).text).toContain('Results for b')
    await expect(tabs).toHaveCount(2)
    const listed = (await call('agent-a', { op: 'tabs' })).text.split('\n')
    expect(listed).toHaveLength(2)
    expect(listed.find(line => line.includes('(yours)'))).toContain('/result?q=maps')
    expect(listed.find(line => line.includes('(on screen)'))).toContain('/result?q=b')

    // Only web pages.
    await expect(call('agent-a', { op: 'open', url: 'file:///C:/Windows/win.ini' })).rejects.toThrow('Only http and https')

    // When the person closes the agent's tab, the agent's next open makes a new one.
    await tabs.first().locator('..').getByRole('button', { name: /^Close / }).click()
    await expect(tabs).toHaveCount(1)
    expect((await call('agent-a', { op: 'open', url: `127.0.0.1:${port}` })).text).toContain('Agent home')
    await expect(tabs).toHaveCount(2)

    // Closing the only tab closes the panel.
    for (const name of ['Close Agent home', 'Close Results']) await browser.getByRole('button', { name, exact: true }).click()
    await expect(browser).toBeHidden()
    expect((await call('agent-a', { op: 'tabs' })).text).toBe('No tabs are open in the Browser panel.')
    expect(errors).toEqual([])
  } finally {
    await app.close(); server.close(); rmSync(folder, { recursive: true, force: true })
  }
  expect(existsSync(discovery)).toBe(false)
})
