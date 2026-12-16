import fs from 'node:fs'
import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { addressToUrl, isBrowsableUrl } from '../src/shared/browser'
import type { BrowserTabs } from './browserTabs'

// Agents drive the Browser panel through the `browser` MCP tool, which calls
// this loopback endpoint. Pages are read in an isolated world, so a page's own
// scripts never see the reader, and clicks and typing arrive as real input.

const WORLD = 1077
const CHUNK = 6000
const SETTLE_MS = 10_000

export interface BrowserAgentResult {
  text: string
  /** A PNG, base64, when the op took a screenshot. */
  image?: string
  path?: string
}

export interface BrowserAgentOptions {
  tabs: BrowserTabs
  /** Asks the workbench to show the tab in its panel; resolves false when no project is open. */
  reveal: (id: string, agent: boolean) => Promise<boolean>
  screenshots: string
  discoveryFile?: string
}

/** The page as lines of text, each control numbered so an agent can name it. */
const READ = `(() => {
  const refs = []; window.__ambioRefs = refs
  const lines = []; let size = 0, cut = false, text = ''
  const LIMIT = 400000
  const CONTROL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true]'
  const clean = value => String(value ?? '').replace(/\\s+/g, ' ').trim()
  const push = line => { if (cut) return; if (size + line.length > LIMIT) { cut = true; return } lines.push(line); size += line.length + 1 }
  const flush = () => { const value = clean(text); if (value) push(value); text = '' }
  const shown = el => { const style = getComputedStyle(el); if (style.display === 'none' || style.visibility === 'hidden') return false; const box = el.getBoundingClientRect(); return box.width > 0 || box.height > 0 || style.display === 'contents' }
  const roleOf = el => el.getAttribute('role') || ({ A: 'link', BUTTON: 'button', SELECT: 'select', TEXTAREA: 'textbox', SUMMARY: 'button' })[el.tagName]
    || (el.tagName === 'INPUT' ? ({ checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', range: 'slider', file: 'file' })[el.type] || 'textbox' : 'control')
  const nameOf = el => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('title')
    || el.getAttribute('placeholder') || (el.tagName === 'INPUT' ? '' : el.innerText) || el.getAttribute('alt') || (el.querySelector('img[alt]') || {}).alt || '').slice(0, 100)
  const walk = node => {
    if (cut) return
    if (node.nodeType === 3) { text += node.data; return }
    if (node.nodeType !== 1) return
    const el = node, tag = el.tagName.toUpperCase()
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME'].includes(tag) || !shown(el)) return
    if (el.matches(CONTROL)) {
      flush(); refs.push(el)
      const role = roleOf(el)
      let line = '[' + refs.length + '] ' + role + ' "' + nameOf(el) + '"'
      if (role === 'textbox' || role === 'combobox' || tag === 'SELECT') line += ' = "' + clean(el.isContentEditable ? el.innerText : el.value).slice(0, 100) + '"'
      if (el.checked) line += ' (checked)'
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' (disabled)'
      if (role === 'link') { const href = el.getAttribute('href') || ''; if (href && !/^javascript:/i.test(href)) line += ' -> ' + href.slice(0, 160) }
      push(line); return
    }
    const block = /^(H[1-6]|P|DIV|LI|TR|TD|TH|SECTION|ARTICLE|HEADER|FOOTER|NAV|MAIN|ASIDE|UL|OL|TABLE|FORM|BR|PRE|BLOCKQUOTE|LABEL|DT|DD|FIGCAPTION|DIALOG)$/.test(tag)
    if (block) flush()
    if (/^H[1-6]$/.test(tag) && !el.querySelector(CONTROL)) { const value = clean(el.innerText); if (value) push('#'.repeat(+tag[1]) + ' ' + value); return }
    for (const child of (el.shadowRoot || el).childNodes) walk(child)
    if (block) flush()
  }
  if (document.body) walk(document.body)
  flush()
  return { text: lines.join('\\n'), cut }
})()`

const target = (ref: number) => `(() => {
  const el = (window.__ambioRefs || [])[${ref - 1}]
  if (!el || !el.isConnected) return null
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const box = el.getBoundingClientRect()
  const x = box.left + box.width / 2, y = box.top + box.height / 2
  const hit = document.elementFromPoint(x, y)
  return { x, y, clear: !!hit && (hit === el || el.contains(hit)) }
})()`

const KEYS: Record<string, string> = {
  arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', esc: 'Escape', return: 'Enter',
  ctrl: 'Control', control: 'Control', cmd: 'Meta', meta: 'Meta', alt: 'Alt', shift: 'Shift', ' ': 'Space', space: 'Space',
}

export class BrowserAgent {
  private server?: http.Server
  private token = randomBytes(24).toString('hex')
  /** Each caller's own tab: one agent's work does not land in another's page. */
  private own = new Map<string, string>()
  private readonly options: BrowserAgentOptions

  constructor(options: BrowserAgentOptions) { this.options = options }

  async start(): Promise<string> {
    this.server = http.createServer((request, response) => { void this.handle(request, response) })
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', () => resolve()))
    const url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
    if (this.options.discoveryFile) {
      fs.mkdirSync(join(this.options.discoveryFile, '..'), { recursive: true })
      fs.writeFileSync(this.options.discoveryFile, JSON.stringify({ url, token: this.token }), { mode: 0o600 })
    }
    return url
  }

  stop() {
    this.server?.close()
    if (this.options.discoveryFile) fs.rmSync(this.options.discoveryFile, { force: true })
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)) }
    try {
      if (request.method !== 'POST' || request.url !== '/browser') return reply(404, { error: 'Not found.' })
      const given = Buffer.from(String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, ''))
      const known = Buffer.from(this.token)
      if (given.length !== known.length || !timingSafeEqual(given, known)) return reply(401, { error: 'Not allowed.' })
      let raw = ''
      for await (const chunk of request) { raw += chunk; if (raw.length > 64 * 1024) return reply(413, { error: 'Too large.' }) }
      const body = JSON.parse(raw || '{}')
      reply(200, await this.run(String(body.op ?? ''), body.args ?? {}, typeof body.caller === 'string' ? body.caller.slice(0, 200) : ''))
    } catch (error) {
      reply(400, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  async run(op: string, args: Record<string, unknown>, caller: string): Promise<BrowserAgentResult> {
    if (op === 'tabs') return { text: this.tabsText(caller) }
    if (op === 'open') return this.open(args, caller)
    const id = this.target(args, caller)
    const page = this.options.tabs.page(id)!
    if (op === 'read') return { text: await this.read(page.contents, Number(args.from) || 0) }
    if (op === 'console') return { text: consoleText(page.console) }
    if (op === 'screenshot') return this.screenshot(id)
    if (op === 'click' || op === 'type' || op === 'key') {
      await this.options.reveal(id, this.own.get(caller) === id)
      if (op === 'click') await this.click(page.contents, ref(args.ref))
      else if (op === 'type') await this.type(page.contents, ref(args.ref), String(args.text ?? ''), args.submit === true)
      else await press(page.contents, String(args.text ?? ''))
      await settle(page.contents)
      return { text: await this.read(page.contents, 0) }
    }
    throw new Error('Unknown op. Use tabs, open, read, click, type, key, screenshot or console.')
  }

  private tabsText(caller: string) {
    const tabs = this.options.tabs.list()
    if (!tabs.length) return 'No tabs are open in the Browser panel.'
    const mine = this.own.get(caller)
    return tabs.map(tab => `${tab.id.slice(0, 8)}  ${tab.title || 'Untitled'}  ${tab.url}${tab.shown ? '  (on screen)' : ''}${tab.id === mine ? '  (yours)' : ''}`).join('\n')
  }

  /** The tab an op acts on: the one named, else the caller's own, else the one on screen. */
  private target(args: Record<string, unknown>, caller: string): string {
    const tabs = this.options.tabs.list()
    if (typeof args.tab === 'string' && args.tab) {
      const found = tabs.filter(tab => tab.id.startsWith(args.tab as string))
      if (found.length !== 1) throw new Error(`No single tab matches "${args.tab}". op tabs lists them.`)
      return found[0].id
    }
    const mine = this.own.get(caller)
    if (mine && tabs.some(tab => tab.id === mine)) return mine
    const shown = tabs.find(tab => tab.shown)
    if (shown) return shown.id
    throw new Error('No page is open. Use op open with a url.')
  }

  private async open(args: Record<string, unknown>, caller: string): Promise<BrowserAgentResult> {
    const address = String(args.url ?? '').trim()
    if (!address) throw new Error('open needs a url.')
    // Another scheme (file:, data:, javascript:) is refused, not searched for.
    const scheme = /^([a-z][\w+.-]*):(?!\d)/i.exec(address)?.[1].toLowerCase()
    const url = scheme && scheme !== 'http' && scheme !== 'https' ? null : addressToUrl(address)
    if (!url || !isBrowsableUrl(url) || url === 'about:blank') throw new Error('Only http and https pages open in the browser.')
    let id = typeof args.tab === 'string' && args.tab ? this.target(args, caller) : this.own.get(caller)
    if (id && !this.options.tabs.page(id)) id = undefined
    if (!id) {
      id = crypto.randomUUID()
      this.options.tabs.createForAgent(id)
      this.own.set(caller, id)
    }
    if (!await this.options.reveal(id, this.own.get(caller) === id)) {
      if (this.own.get(caller) === id && !this.options.tabs.list().some(tab => tab.id === id)) this.own.delete(caller)
      throw new Error('Open a project in Ambio to use its browser.')
    }
    const page = this.options.tabs.page(id)
    if (!page) throw new Error('The tab was closed.')
    try { await page.contents.loadURL(url) } catch { /* reported below */ }
    await settle(page.contents)
    return { text: await this.read(page.contents, 0) }
  }

  private async read(contents: WebContents, from: number): Promise<string> {
    const result = await withTimeout(contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: READ }]), 10_000, 'The page did not answer.') as { text: string; cut: boolean }
    const start = Math.max(0, Math.min(Math.floor(from), result.text.length))
    const part = result.text.slice(start, start + CHUNK)
    const end = start + part.length
    const more = end < result.text.length || result.cut
    const failed = contents.isLoading() ? '\n(Still loading.)' : ''
    return `Page: ${contents.getTitle() || 'Untitled'}\nURL: ${contents.getURL()}${failed}\n\n${part || '(No text on the page.)'}${more ? `\n\n[The page goes on: op read with from: ${end}.]` : ''}`
  }

  private async click(contents: WebContents, ref: number) {
    const spot = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: target(ref) }]) as { x: number; y: number; clear: boolean } | null
    if (!spot) throw new Error(`Nothing has ref ${ref} now. Read the page again.`)
    if (!spot.clear) {
      // Covered by something else at its centre, or the page is not on screen: click it directly.
      await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(window.__ambioRefs[${ref - 1}]).click()` }])
      return
    }
    const zoom = contents.getZoomFactor()
    const x = Math.round(spot.x * zoom), y = Math.round(spot.y * zoom)
    contents.sendInputEvent({ type: 'mouseMove', x, y })
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  }

  private async type(contents: WebContents, ref: number, text: string, submit: boolean) {
    const ready = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(() => {
      const el = (window.__ambioRefs || [])[${ref - 1}]
      if (!el || !el.isConnected) return false
      el.scrollIntoView({ block: 'center' }); el.focus()
      if (typeof el.select === 'function') el.select()
      else if (el.isContentEditable) document.getSelection().selectAllChildren(el)
      return document.activeElement === el || el.contains(document.activeElement)
    })()` }])
    if (!ready) throw new Error(`Nothing that takes text has ref ${ref} now. Read the page again.`)
    contents.focus()
    if (text) contents.insertText(text)
    else contents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
    if (submit) await press(contents, 'Enter')
  }

  private async screenshot(id: string): Promise<BrowserAgentResult> {
    await this.options.reveal(id, [...this.own.values()].includes(id))
    for (let waited = 0; !this.options.tabs.page(id)?.shown && waited < 3000; waited += 100) await delay(100)
    const page = this.options.tabs.page(id)
    if (!page?.shown) throw new Error('The Browser panel is not on screen, so the page cannot be pictured. Ask the person to show it.')
    await delay(150)
    let image = await withTimeout(page.contents.capturePage(), 5000, 'The page could not be pictured.')
    if (image.isEmpty()) throw new Error('The page could not be pictured.')
    if (image.getSize().width > 1280) image = image.resize({ width: 1280 })
    const png = image.toPNG()
    fs.mkdirSync(this.options.screenshots, { recursive: true })
    const path = join(this.options.screenshots, `browser-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
    fs.writeFileSync(path, png)
    prune(this.options.screenshots, 40)
    return { text: `Saved ${path}\nPage: ${page.contents.getTitle() || 'Untitled'}\nURL: ${page.contents.getURL()}`, image: png.toString('base64'), path }
  }
}

function ref(value: unknown): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) throw new Error('Give ref, the number in [ ] from op read.')
  return number
}

/** A key, or a chord like Control+A, as real key events. */
async function press(contents: WebContents, chord: string) {
  const parts = chord.split('+').map(part => part.trim()).filter(Boolean)
  if (!parts.length) throw new Error('key needs text, such as Enter, Escape, Tab or PageDown.')
  const names = parts.map(part => KEYS[part.toLowerCase()] ?? (part.length === 1 ? part : part[0].toUpperCase() + part.slice(1)))
  const key = names.at(-1)!
  const modifiers = names.slice(0, -1).map(name => name.toLowerCase()) as Electron.InputEvent['modifiers']
  contents.focus()
  contents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
  if (key === 'Enter') contents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
  else if (key.length === 1 && !modifiers?.some(name => name === 'control' || name === 'meta' || name === 'alt')) contents.sendInputEvent({ type: 'char', keyCode: key, modifiers })
  contents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
}

/** Lets a click or key start a navigation, then waits for it to finish. */
async function settle(contents: WebContents) {
  await delay(200)
  if (contents.isLoading()) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, SETTLE_MS)
      contents.once('did-stop-loading', () => { clearTimeout(timer); resolve() })
    })
  }
  await delay(150)
}

function consoleText(entries: { level: string; message: string; source: string }[]) {
  if (!entries.length) return 'The page has logged nothing since it loaded.'
  return entries.map(entry => `${entry.level}: ${entry.message}${entry.source ? `  (${entry.source})` : ''}`).join('\n').slice(-CHUNK)
}

function prune(folder: string, keep: number) {
  try {
    const files = fs.readdirSync(folder).filter(name => /^browser-.*\.png$/.test(name)).sort()
    for (const name of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(join(folder, name), { force: true })
  } catch { /* best effort */ }
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}
