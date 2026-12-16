import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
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
<select id="size" aria-label="Size"><option>Small</option><option>Large</option></select>
<div id="menu" onmouseenter="document.getElementById('tip').hidden = false"><button>Menu</button></div><p id="tip" hidden>Menu opened</p>
<button onclick="setTimeout(() => { document.getElementById('out').textContent = 'Arrived late' }, 600)">Later</button>
<button id="ask" onclick="document.getElementById('out').textContent = confirm('Really?') ? 'Confirmed' : 'Declined'">Ask</button>
<input type="file" aria-label="Attachment" onchange="document.getElementById('out').textContent = 'Got ' + this.files[0].name">
<iframe src="/frame" title="Inner" style="height:60px"></iframe>
<form action="/result"><input name="q" aria-label="Search"></form>
<script>console.log('hello from page'); console.error('boom'); fetch('/missing.json')</script>
<div style="height:3000px"></div><p>Bottom of page</p>`

test('an agent drives the Browser panel through the browser tool', async ({}, info) => {
  test.setTimeout(150000)
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    if (url.pathname === '/set-cookie') { response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'who=person; Path=/' }).end('<title>Cookie set</title><p>Set</p>'); return }
    const body = url.pathname === '/' ? home
      : url.pathname === '/frame' ? `<p>Inside the frame</p><button onclick="parent.document.getElementById('out').textContent = 'Frame clicked'">Frame button</button>`
        : url.pathname === '/cookie' ? `<title>Cookie</title><p>Cookie: ${request.headers.cookie || 'none'}</p>`
          : url.pathname === '/result' ? `<title>Results</title><h1>Results for ${url.searchParams.get('q')}</h1>` : ''
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body || 'missing')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const origin = `http://127.0.0.1:${port}`
  const folder = mkdtempSync(join(tmpdir(), 'ambio-browser-agent-'))
  const root = join(folder, 'project')
  mkdirSync(root); mkdirSync(join(folder, '.ambio'))
  mkdirSync(join(folder, 'AppData', 'Roaming'), { recursive: true }); mkdirSync(join(folder, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(folder, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Harbor', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const upload = join(folder, 'notes.txt'); writeFileSync(upload, 'for the form')
  const settings = (agentBrowser: string) => writeFileSync(join(folder, '.ambio', 'settings.json'), JSON.stringify({ agentBrowser }))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const app: ElectronApplication = await electron.launch({ args: ['.'], env: { ...env, HOME: folder, USERPROFILE: folder, APPDATA: join(folder, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(folder, 'AppData', 'Local'), AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  const discovery = join(folder, '.ambio', 'browser-endpoint.json')
  const call = async (caller: string, args: Record<string, unknown>) => {
    const result = await browserCall(args, caller, discovery)
    const text = result.content.find(item => item.type === 'text')?.text ?? ''
    if (result.isError) throw new Error(text)
    return { text, result }
  }
  const a = async (args: Record<string, unknown>) => (await call('agent-a', args)).text
  const refOf = (text: string, pattern: RegExp) => Number(text.split('\n').find(line => pattern.test(line))?.match(/^\[(\d+)\]/)?.[1])
  // The person's own answers to Ambio's questions, and a record of them.
  const answer = (allow: boolean) => app.evaluate(({ dialog }, allow) => {
    const asked = ((globalThis as any).asked ??= []) as string[]
    dialog.showMessageBox = (async (...args: any[]) => { asked.push(args.at(-1).message); return { response: allow ? 0 : 1, checkboxChecked: false } }) as typeof dialog.showMessageBox
  }, allow)
  const asked = () => app.evaluate(() => (globalThis as any).asked as string[] ?? [])
  // A person's click in a page: real input from outside any agent call.
  const personClick = (url: string, selector: string) => app.evaluate(async ({ webContents }, [url, selector]) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL() === url)!
    const box = await contents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    contents.sendInputEvent({ type: 'mouseMove', x: box.x, y: box.y })
    contents.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    contents.sendInputEvent({ type: 'mouseUp', x: box.x, y: box.y, button: 'left', clickCount: 1 })
  }, [url, selector] as const)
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
    const browser = page.getByRole('complementary', { name: 'Browser' })
    const tabs = browser.getByRole('tab')

    expect(await a({ op: 'tabs' })).toBe('No tabs are open in the Browser panel.')
    await expect(a({ op: 'read' })).rejects.toThrow('No page is open')
    await expect(a({ op: 'fly' })).rejects.toThrow('Unknown op')

    // The person signs in somewhere in their own tab first.
    await page.getByRole('button', { name: 'Browser', exact: true }).click()
    const address = browser.getByRole('combobox', { name: 'Address' })
    await address.fill(`${origin}/set-cookie`); await address.press('Enter')
    await expect(tabs.first()).toContainText('Cookie set')

    // open shows the page in the agent's own tab, in a profile of its own.
    const opened = await a({ op: 'open', url: `127.0.0.1:${port}` })
    expect(opened).toContain('Page: Agent home')
    expect(opened).toContain('# Sign up')
    expect(opened).toContain('[frame Inner]')
    expect(opened).toContain('Inside the frame')
    expect(opened).toMatch(/select "Size" = "Small" options: Small \| Large/)
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toContainText('Agent home')
    await expect(tabs.nth(1).getByRole('img', { name: 'Opened by an agent' })).toBeVisible()
    await expect(browser.getByRole('status')).toContainText('An agent is using this tab.')
    expect(await a({ op: 'read' })).toMatch(/logged 1 error .*1 request failed/s)
    expect(await a({ op: 'open', url: `${origin}/cookie` })).toContain('Cookie: none')
    const home2 = await a({ op: 'open', url: origin })
    expect(home2).toContain('Agent home')

    expect(await a({ op: 'console' })).toMatch(/info: hello from page[\s\S]*error: boom/)
    expect(await a({ op: 'network' })).toMatch(/GET 404 fetch .*\/missing\.json/)

    // Actions arrive as real input and read the page again.
    const typed = await a({ op: 'type', ref: refOf(home2, /textbox "Name"/), text: 'Max' })
    expect(typed).toMatch(/textbox "Name" = "Max"/)
    expect(await a({ op: 'click', ref: refOf(typed, /button "Greet"/) })).toContain('Hello, Max')
    expect(await a({ op: 'select', ref: refOf(typed, /select "Size"/), text: 'large' })).toMatch(/select "Size" = "Large"/)
    await expect(a({ op: 'select', ref: refOf(typed, /select "Size"/), text: 'huge' })).rejects.toThrow('no option "huge"')
    expect(await a({ op: 'hover', ref: refOf(typed, /button "Menu"/) })).toContain('Menu opened')
    expect(await a({ op: 'click', ref: refOf(typed, /button "Frame button"/) })).toContain('Frame clicked')
    await a({ op: 'click', ref: refOf(typed, /button "Later"/) })
    expect(await a({ op: 'wait', text: 'arrived late' })).toContain('Arrived late')
    expect(await a({ op: 'scroll', text: 'bottom' })).toMatch(/^Scrolled to [1-9]\d+ of \d+ pixels\.$/)
    expect(await a({ op: 'scroll', text: 'top' })).toMatch(/^Scrolled to 0 of/)
    expect(await a({ op: 'evaluate', text: 'document.title + " " + (1 + 1)' })).toBe('Agent home 2')
    expect(await a({ op: 'evaluate', text: 'nope()' })).toMatch(/^Error: ReferenceError: nope is not defined/)

    // Dialogs never wait for an agent: dismissed unless it says otherwise, and reported.
    const asking = await a({ op: 'click', ref: refOf(typed, /button "Ask"/) })
    expect(asking).toContain('The page showed a confirm dialog, "Really?"; it was dismissed.')
    expect(asking).toContain('Declined')
    expect(await a({ op: 'dialog', text: 'accept' })).toContain('will now be accepted')
    expect(await a({ op: 'click', ref: refOf(typed, /button "Ask"/) })).toMatch(/it was accepted[\s\S]*Confirmed/)

    // Uploads leave the computer, so the person approves each one.
    await answer(false)
    await expect(a({ op: 'upload', ref: refOf(typed, /file "Attachment"/), files: [upload] })).rejects.toThrow('did not allow the upload')
    await answer(true)
    expect(await a({ op: 'upload', ref: refOf(typed, /file "Attachment"/), files: [upload] })).toContain('Got notes.txt')
    expect((await asked()).filter(message => message.startsWith('Let an agent upload notes.txt to 127.0.0.1:'))).toHaveLength(2)

    // A phone in dark mode, scaled to fit the panel, until the person resets it.
    const pageDark = await a({ op: 'evaluate', text: 'String(matchMedia("(prefers-color-scheme: dark)").matches)' })
    expect(await a({ op: 'emulate', text: 'phone dark' })).toContain('Phone 390×844, Dark')
    expect(await a({ op: 'evaluate', text: 'screen.width + " " + matchMedia("(prefers-color-scheme: dark)").matches' })).toBe('390 true')
    const badge = browser.getByRole('button', { name: /^Shown as Phone 390×844, Dark/ })
    await expect(badge).toHaveText('Phone, Dark')
    await expect(badge).toBeVisible()
    const shot = await call('agent-a', { op: 'screenshot' })
    const path = /^Saved (.+\.png)$/m.exec(shot.text)?.[1] ?? ''
    expect(path.startsWith(join(folder, '.ambio', 'browser-screenshots'))).toBe(true)
    expect(readFileSync(path).subarray(1, 4).toString()).toBe('PNG')
    expect(shot.result.content.some(item => item.type === 'image')).toBe(true)
    writeFileSync(info.outputPath('agent-phone.png'), readFileSync(path))
    await browser.screenshot({ path: info.outputPath('agent-tab.png') })
    await badge.click()
    await expect(badge).toBeHidden()
    // Shown as itself again: the colour scheme it had before, and the panel's own size.
    expect(await a({ op: 'evaluate', text: 'String(matchMedia("(prefers-color-scheme: dark)").matches)' })).toBe(pageDark)
    expect(await a({ op: 'evaluate', text: 'String(screen.width)' })).not.toBe('390')

    // The person's click takes the tab; the agent waits until it is handed back.
    await personClick(`${origin}/`, '#name')
    await expect(browser.getByRole('status')).toContainText('You have control')
    await expect(a({ op: 'click', ref: 1 })).rejects.toThrow('The person has taken control of this tab')
    expect(await a({ op: 'read' })).toContain('The person has control of this tab.')
    expect(await a({ op: 'tabs' })).toContain('(the person has control)')
    await browser.getByRole('button', { name: 'Hand back' }).click()
    await expect(browser.getByRole('status')).toContainText('An agent is using this tab.')
    await browser.getByRole('button', { name: 'Take control' }).click()
    await expect(a({ op: 'key', text: 'Tab' })).rejects.toThrow('taken control')
    await browser.getByRole('button', { name: 'Hand back' }).click()

    // The person comments on the page; it reaches Message Agent with a picture.
    await browser.getByRole('button', { name: 'Comment on the page' }).click()
    await expect(browser.getByRole('group', { name: 'Comment on the page' })).toContainText('Click something on the page')
    await page.waitForTimeout(300)
    await personClick(`${origin}/`, '#greet')
    const commentBox = browser.getByRole('textbox', { name: 'Comment' })
    await expect(commentBox).toBeVisible()
    await expect(browser.getByRole('group', { name: 'Comment on the page' })).toContainText('Element: button')
    await expect(browser.getByRole('group', { name: 'Comment on the page' })).toContainText('#greet')
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(item => item.getURL() === url)!
      .executeJavaScript(`document.getElementById('out').textContent`), `${origin}/`)).not.toContain('Hello')
    await browser.screenshot({ path: info.outputPath('comment.png') })
    await commentBox.fill('Make this button green')
    await browser.getByRole('button', { name: 'Add to message' }).click()
    const composer = page.getByRole('textbox', { name: 'Instruction for your agent' })
    await expect(composer).toHaveValue(/in the Browser panel, button .*#greet[\s\S]*Make this button green/)
    await expect(page.locator('.ambio-inbox__compose .ambio-inbox__chip', { hasText: 'browser-comment' })).toHaveCount(1)
    await expect(browser.getByRole('group', { name: 'Comment on the page' })).toContainText('Click something on the page')
    await browser.getByRole('button', { name: 'Done' }).click()
    await expect(browser.getByRole('group', { name: 'Comment on the page' })).toBeHidden()

    // A page's dialog in the person's tab waits for them in the panel.
    await tabs.first().click()
    await address.fill(`${origin}/?mine`); await address.press('Enter')
    await expect(tabs.first()).toContainText('Agent home')
    await personClick(`${origin}/?mine`, '#ask')
    const pageDialog = browser.getByRole('alertdialog')
    await expect(pageDialog).toContainText('Really?')
    await expect(pageDialog).toContainText(`127.0.0.1:${port} says`)
    await browser.screenshot({ path: info.outputPath('page-dialog.png') })
    await pageDialog.getByRole('button', { name: 'OK' }).click()
    await expect(pageDialog).toBeHidden()
    await expect.poll(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(item => item.getURL() === url)!
      .executeJavaScript(`document.getElementById('out').textContent`), `${origin}/?mine`)).toBe('Confirmed')

    // The person's own tab needs their say-so, once, and then carries their sign-in.
    const personTab = (await a({ op: 'tabs' })).split('\n').find(line => line.includes("(the person's)"))!.slice(0, 8)
    await answer(false)
    await expect(a({ op: 'read', tab: personTab })).rejects.toThrow('did not let you use that tab')
    await answer(true)
    expect(await a({ op: 'open', tab: personTab, url: `${origin}/cookie` })).toContain('Cookie: who=person')
    expect(await a({ op: 'tabs' })).toMatch(/Cookie .*\(the person's\)/)
    expect(await a({ op: 'read', tab: personTab })).toContain('Cookie: who=person')
    expect((await asked()).filter(message => message.startsWith('Let an agent use your tab'))).toHaveLength(2)

    // Another agent gets a tab of its own; tabs tells each which is theirs.
    expect((await call('agent-b', { op: 'open', url: `${origin}/result?q=b` })).text).toContain('Results for b')
    await expect(tabs).toHaveCount(3)
    const listed = (await a({ op: 'tabs' })).split('\n')
    expect(listed.find(line => line.includes('(yours)'))).toContain(`${origin}/`)
    expect(listed.find(line => line.includes('(on screen)'))).toContain('/result?q=b')

    // With the person's sign-ins allowed, a new agent tab carries them.
    settings('shared')
    expect((await call('agent-c', { op: 'open', url: `${origin}/cookie` })).text).toContain('Cookie: who=person')
    settings('off')
    await expect(a({ op: 'read' })).rejects.toThrow('turned off agent use of the browser')
    settings('own')

    // An HTML file on this computer opens through its folder's own address: its
    // scripts and data load, nothing above that folder does, and web pages cannot read it.
    const chart = join(folder, 'chart'); mkdirSync(chart)
    writeFileSync(join(chart, 'chart.html'), `<title>Agent chart</title><h1 id="h">Loading</h1><script src="draw.js"></script>`)
    writeFileSync(join(chart, 'draw.js'), `fetch('data.json').then(r => r.json()).then(d => { document.getElementById('h').textContent = 'Sales ' + d.total })`)
    writeFileSync(join(chart, 'data.json'), '{"total":42}')
    writeFileSync(join(folder, 'outside.txt'), 'private')
    const shown = await a({ op: 'open', url: join(chart, 'chart.html') })
    expect(shown).toMatch(/URL: ambio-page:\/\/[0-9a-f]+\/chart\.html/)
    expect(await a({ op: 'wait', text: 'Sales 42' })).toContain('# Sales 42')
    expect(await a({ op: 'evaluate', text: 'fetch("../outside.txt").then(r => r.status)' })).toBe('404')
    const pageUrl = /URL: (\S+)/.exec(shown)![1]
    await a({ op: 'open', url: origin })
    expect(await a({ op: 'evaluate', text: `fetch(${JSON.stringify(pageUrl)}).then(r => r.text()).then(t => t.includes('Agent chart') ? 'read' : 'refused', () => 'refused')` })).toBe('refused')
    await expect(a({ op: 'open', url: join(folder, 'outside.txt') })).rejects.toThrow('Only http and https pages, and .html files')

    // The person opens one from a reply's button: the same page, in the panel.
    await page.evaluate(file => window.ambio.browser.openPage(file), join(chart, 'chart.html'))
    await expect(tabs.filter({ hasText: 'Agent chart' })).toBeVisible()
    await expect(page.evaluate(file => window.ambio.browser.openPage(file), join(chart, 'gone.html'))).rejects.toThrow('gone.html is not on this computer.')

    // Only web pages; a form still submits with Enter.
    await expect(a({ op: 'open', url: 'file:///C:/Windows/win.ini' })).rejects.toThrow('Only http and https')
    const back = await a({ op: 'open', url: origin })
    const searched = await a({ op: 'type', ref: refOf(back, /textbox "Search"/), text: 'maps', submit: true })
    expect(searched).toContain(`URL: ${origin}/result?q=maps`)
    expect(searched).toContain('# Results for maps')

    // Closing every tab closes the panel.
    for (let count = await tabs.count(); count > 0; count--) await browser.getByRole('button', { name: /^Close / }).first().click()
    await expect(browser).toBeHidden()
    expect(await a({ op: 'tabs' })).toBe('No tabs are open in the Browser panel.')
    expect(errors).toEqual([])
  } finally {
    await app.close(); server.close(); rmSync(folder, { recursive: true, force: true })
  }
  expect(existsSync(discovery)).toBe(false)
})
