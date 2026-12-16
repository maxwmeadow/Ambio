import fs from 'node:fs'
import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { nativeImage, type WebContents } from 'electron'
import { fileURLToPath } from 'node:url'
import { addressToUrl, isBrowsableUrl, isLocalPagePath, isLocalPageUrl, type AgentBrowserAccess } from '../src/shared/browser'
import { networkText } from './browserDevtools'
import type { BrowserTabs } from './browserTabs'

// Agents drive the Browser panel through the `browser` MCP tool, which calls
// this loopback endpoint. Pages are read in an isolated world, so a page's own
// scripts never see the reader, and clicks and typing arrive as real input.

const WORLD = 1077
const CHUNK = 6000
const SETTLE_MS = 10_000
const OPS = ['open', 'read', 'click', 'type', 'select', 'hover', 'scroll', 'key', 'wait', 'upload', 'dialog', 'evaluate', 'emulate', 'screenshot', 'console', 'network', 'tabs']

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
  /** The person's setting: agents in a profile of their own, in the person's, or not at all. */
  access: () => AgentBrowserAccess
  /** Asks the person; resolves true when they allow it. */
  confirm: (message: string, detail: string, allow: string) => Promise<boolean>
  screenshots: string
  discoveryFile?: string
  /** The panel address of an HTML file on this computer (BrowserPages.address). */
  pageAddress: (file: string) => string
}

/** The page as lines of text, each control numbered so an agent can name it. Same-site frames are read too. */
const READ = `(() => {
  const refs = []; window.__ambioRefs = refs
  const lines = []; let size = 0, cut = false, text = ''
  const LIMIT = 400000
  const CONTROL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true]'
  const clean = value => String(value ?? '').replace(/\\s+/g, ' ').trim()
  const push = line => { if (cut) return; if (size + line.length > LIMIT) { cut = true; return } lines.push(line); size += line.length + 1 }
  const flush = () => { const value = clean(text); if (value) push(value); text = '' }
  const shown = el => { const style = el.ownerDocument.defaultView.getComputedStyle(el); if (style.display === 'none' || style.visibility === 'hidden') return false; const box = el.getBoundingClientRect(); return box.width > 0 || box.height > 0 || style.display === 'contents' }
  const roleOf = el => el.getAttribute('role') || ({ A: 'link', BUTTON: 'button', SELECT: 'select', TEXTAREA: 'textbox', SUMMARY: 'button' })[el.tagName]
    || (el.tagName === 'INPUT' ? ({ checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', range: 'slider', file: 'file' })[el.type] || 'textbox' : 'control')
  const nameOf = el => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('title')
    || el.getAttribute('placeholder') || (el.tagName === 'INPUT' || el.tagName === 'SELECT' ? '' : el.innerText) || el.getAttribute('alt') || (el.querySelector('img[alt]') || {}).alt || '').slice(0, 100)
  const walk = node => {
    if (cut) return
    if (node.nodeType === 3) { text += node.data; return }
    if (node.nodeType !== 1) return
    const el = node, tag = el.tagName.toUpperCase()
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG'].includes(tag) || !shown(el)) return
    if (tag === 'IFRAME' || tag === 'FRAME') {
      flush()
      let inner = null
      try { inner = el.contentDocument && el.contentDocument.body } catch {}
      if (inner) { push('[frame ' + (el.getAttribute('title') || el.getAttribute('src') || '') + ']'); walk(inner); flush(); push('[end of frame]') }
      else push('[frame from another site, not readable: ' + (el.getAttribute('src') || '').slice(0, 160) + ']')
      return
    }
    if (el.matches(CONTROL)) {
      flush(); refs.push(el)
      const role = roleOf(el)
      let line = '[' + refs.length + '] ' + role + ' "' + nameOf(el) + '"'
      if (role === 'textbox' || role === 'combobox' || tag === 'SELECT') line += ' = "' + clean(el.isContentEditable ? el.innerText : tag === 'SELECT' ? (el.selectedOptions[0] || {}).text : el.value).slice(0, 100) + '"'
      if (tag === 'SELECT') line += ' options: ' + [...el.options].slice(0, 30).map(option => clean(option.text)).join(' | ')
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

const element = (ref: number) => `(window.__ambioRefs || [])[${ref - 1}]`

/** Where to point at a control, in the top page's CSS pixels; clear when nothing covers it there. */
const target = (ref: number) => `(() => {
  const el = ${element(ref)}
  if (!el || !el.isConnected) return null
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const box = el.getBoundingClientRect()
  let x = box.left + box.width / 2, y = box.top + box.height / 2
  let view = el.ownerDocument.defaultView
  while (view && view !== window && view.frameElement) { const frame = view.frameElement.getBoundingClientRect(); x += frame.left + view.frameElement.clientLeft; y += frame.top + view.frameElement.clientTop; view = view.parent }
  if (el.ownerDocument !== document) return { x, y, clear: false }
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  return { x, y, clear: !!hit && (hit === el || el.contains(hit)) }
})()`

const KEYS: Record<string, string> = {
  arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', esc: 'Escape', return: 'Enter',
  ctrl: 'Control', control: 'Control', cmd: 'Meta', meta: 'Meta', alt: 'Alt', shift: 'Shift', ' ': 'Space', space: 'Space',
}

type Page = NonNullable<ReturnType<BrowserTabs['page']>>

export class BrowserAgent {
  private server?: http.Server
  private token = randomBytes(24).toString('hex')
  /** Each caller's own tab: one agent's work does not land in another's page. */
  private own = new Map<string, string>()
  /** The person's tabs they let agents use, until the tab closes. */
  private allowed = new Set<string>()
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
    if (!OPS.includes(op)) throw new Error(`Unknown op. Use ${OPS.join(', ')}.`)
    if (this.options.access() === 'off') throw new Error('The person turned off agent use of the browser in Ambio\'s Settings, Privacy & Data.')
    if (op === 'tabs') return { text: this.tabsText(caller) }
    if (op === 'open') return this.open(args, caller)
    const id = this.target(args, caller)
    const page = await this.permitted(id)
    const tools = page.devtools()
    if (op === 'console') return { text: consoleText(page.console) }
    if (op === 'network') { await tools.ready(); return { text: networkText(tools.network, CHUNK) } }
    if (op === 'dialog') {
      // Dialogs never wait for an agent: they are answered as it says, from now on in this tab.
      const [answer, ...rest] = String(args.text ?? '').trim().split(/\s+/)
      if (answer?.toLowerCase() !== 'accept' && answer?.toLowerCase() !== 'dismiss') throw new Error('dialog needs text: accept or dismiss (accept can be followed by the answer to a prompt).')
      const accept = answer.toLowerCase() === 'accept'
      page.answerDialogsWith(accept, accept ? rest.join(' ') : undefined)
      return { text: `Dialogs in this tab will now be ${accept ? 'accepted' : 'dismissed'}${accept && rest.length ? `, answering prompts with "${rest.join(' ')}"` : ''}. Repeat the action that opened one.` }
    }
    if (page.waiting()) throw new Error('The page is waiting for the person to answer one of its dialogs.')
    await tools.ready()
    if (op === 'read') return { text: await this.read(page, Number(args.from) || 0) }
    if (op === 'screenshot') return this.screenshot(id, page)
    page.drive()
    await this.options.reveal(id, page.agent)
    switch (op) {
      case 'click': await this.click(page, ref(args.ref)); break
      case 'hover': await this.hover(page, ref(args.ref)); break
      case 'type': await this.type(page, ref(args.ref), String(args.text ?? ''), args.submit === true); break
      case 'select': await this.select(page, ref(args.ref), String(args.text ?? '')); break
      case 'key': page.input(); await press(page.contents, String(args.text ?? '')); break
      case 'upload': await this.upload(page, ref(args.ref), args.files); break
      case 'scroll': return { text: await this.scroll(page, args) }
      case 'wait': return { text: await this.wait(page, String(args.text ?? '')) }
      case 'evaluate': {
        const expression = String(args.text ?? '')
        if (!expression.trim()) throw new Error('evaluate needs text: a JavaScript expression.')
        const value = await tools.evaluate(expression)
        return { text: value.length > CHUNK ? `${value.slice(0, CHUNK)}\n[Cut at ${CHUNK} characters.]` : value }
      }
      case 'emulate': {
        await tools.emulate(String(args.text ?? ''))
        return { text: `The page now shows as ${tools.label || 'itself'}. Take a screenshot to see it; emulate desktop system shows it as itself again.` }
      }
    }
    await settle(page.contents)
    return { text: await this.read(page, 0) }
  }

  private tabsText(caller: string) {
    const tabs = this.options.tabs.list()
    if (!tabs.length) return 'No tabs are open in the Browser panel.'
    const mine = this.own.get(caller)
    return tabs.map(tab => `${tab.id.slice(0, 8)}  ${tab.title || 'Untitled'}  ${tab.url}${tab.shown ? '  (on screen)' : ''}${tab.id === mine ? '  (yours)' : tab.agent ? '  (an agent\'s)' : '  (the person\'s)'}${tab.control === 'person' ? '  (the person has control)' : ''}`).join('\n')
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

  /** The person's own tabs carry their sign-ins: an agent uses one only when they say so, once per tab. */
  private async permitted(id: string): Promise<Page> {
    const page = this.options.tabs.page(id)
    if (!page) throw new Error('The tab was closed.')
    if (page.agent || this.allowed.has(id)) return page
    const allowed = await this.options.confirm(`Let an agent use your tab "${page.contents.getTitle() || page.contents.getURL()}"?`,
      'It can read the page and act in it, signed in as you, until you close the tab.', 'Allow')
    if (!allowed) throw new Error('The person did not let you use that tab. Open your own with op open.')
    this.allowed.add(id)
    page.contents.once('destroyed', () => this.allowed.delete(id))
    return page
  }

  private async open(args: Record<string, unknown>, caller: string): Promise<BrowserAgentResult> {
    const address = String(args.url ?? '').trim()
    if (!address) throw new Error('open needs a url.')
    // An HTML file on this computer opens through its folder's page address;
    // any other scheme (file:, data:, javascript:) is refused, not searched for.
    let file = /^file:/i.test(address) ? (() => { try { return fileURLToPath(address) } catch { return '' } })() : address
    if (!/^([a-z]:[\\/]|[\\/])/i.test(file)) file = ''
    const scheme = /^([a-z][\w+.-]*):(?!\d)/i.exec(address)?.[1].toLowerCase()
    const url = file && isLocalPagePath(file) ? this.options.pageAddress(file)
      : isLocalPageUrl(address) ? address
      : scheme && scheme !== 'http' && scheme !== 'https' || file ? null : addressToUrl(address)
    if (!url || !isBrowsableUrl(url) && !isLocalPageUrl(url) || url === 'about:blank') throw new Error('Only http and https pages, and .html files given by their full path, open in the browser.')
    let id = typeof args.tab === 'string' && args.tab ? this.target(args, caller) : this.own.get(caller)
    if (id && !this.options.tabs.page(id)) id = undefined
    if (!id) {
      id = crypto.randomUUID()
      this.options.tabs.createForAgent(id, this.options.access() === 'shared' ? 'person' : 'agent')
      this.own.set(caller, id)
    }
    const page = await this.permitted(id)
    page.drive()
    if (!await this.options.reveal(id, page.agent)) {
      if (this.own.get(caller) === id && !this.options.tabs.list().some(tab => tab.id === id)) this.own.delete(caller)
      throw new Error('Open a project in Ambio to use its browser.')
    }
    await page.devtools().ready()
    try { await page.contents.loadURL(url) } catch { /* reported below */ }
    await settle(page.contents)
    return { text: await this.read(page, 0) }
  }

  private script<T>(page: Page, code: string): Promise<T> {
    return withTimeout(page.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]), 10_000, 'The page did not answer. It may be busy or showing a dialog.') as Promise<T>
  }

  private async read(page: Page, from: number): Promise<string> {
    const contents = page.contents
    const result = await this.script<{ text: string; cut: boolean }>(page, READ)
    const start = Math.max(0, Math.min(Math.floor(from), result.text.length))
    const part = result.text.slice(start, start + CHUNK)
    const end = start + part.length
    const more = end < result.text.length || result.cut
    const notes = [contents.isLoading() ? 'Still loading.' : '']
    const errors = page.console.filter(entry => entry.level === 'error').length
    if (errors) notes.push(`The page logged ${errors} error${errors === 1 ? '' : 's'} (op console).`)
    const failed = page.devtools().network.filter(entry => (entry.failed && entry.failed !== 'cancelled') || (entry.status ?? 0) >= 400).length
    if (failed) notes.push(`${failed} request${failed === 1 ? '' : 's'} failed (op network).`)
    if (page.control === 'person') notes.push('The person has control of this tab.')
    for (const dialog of page.answered()) {
      notes.push(`The page showed a ${dialog.kind} dialog, "${dialog.message}"; it was ${dialog.kind === 'alert' ? 'closed' : dialog.accepted ? 'accepted' : 'dismissed'}.${dialog.kind !== 'alert' && !dialog.accepted ? ' To accept, use op dialog with text accept and repeat the action.' : ''}`)
    }
    const note = notes.filter(Boolean).join('\n')
    return `Page: ${contents.getTitle() || 'Untitled'}\nURL: ${contents.getURL()}${note ? `\n${note}` : ''}\n\n${part || '(No text on the page.)'}${more ? `\n\n[The page goes on: op read with from: ${end}.]` : ''}`
  }

  private async point(page: Page, ref: number) {
    const spot = await this.script<{ x: number; y: number; clear: boolean } | null>(page, target(ref))
    if (!spot) throw new Error(`Nothing has ref ${ref} now. Read the page again.`)
    const zoom = page.contents.getZoomFactor()
    return { ...spot, x: Math.round(spot.x * zoom), y: Math.round(spot.y * zoom) }
  }

  private async click(page: Page, ref: number) {
    const spot = await this.point(page, ref)
    if (!spot.clear || !page.shown || page.devtools().label) {
      // Covered at its centre, in a frame, emulated or not on screen: click it directly.
      await this.script(page, `(${element(ref)}).click()`)
      return
    }
    page.input()
    page.contents.sendInputEvent({ type: 'mouseMove', x: spot.x, y: spot.y })
    page.contents.sendInputEvent({ type: 'mouseDown', x: spot.x, y: spot.y, button: 'left', clickCount: 1 })
    page.contents.sendInputEvent({ type: 'mouseUp', x: spot.x, y: spot.y, button: 'left', clickCount: 1 })
  }

  private async hover(page: Page, ref: number) {
    const spot = await this.point(page, ref)
    page.input()
    page.contents.sendInputEvent({ type: 'mouseMove', x: spot.x, y: spot.y })
    if (!spot.clear || !page.shown) await this.script(page, `(() => { const el = ${element(ref)}; for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) el.dispatchEvent(new MouseEvent(type, { bubbles: type.endsWith('over') })) })()`)
  }

  private async type(page: Page, ref: number, text: string, submit: boolean) {
    const ready = await this.script<boolean>(page, `(() => {
      const el = ${element(ref)}
      if (!el || !el.isConnected) return false
      el.scrollIntoView({ block: 'center' }); el.focus()
      if (typeof el.select === 'function') el.select()
      else if (el.isContentEditable) el.ownerDocument.getSelection().selectAllChildren(el)
      const active = el.ownerDocument.activeElement
      return active === el || el.contains(active)
    })()`)
    if (!ready) throw new Error(`Nothing that takes text has ref ${ref} now. Read the page again.`)
    page.input()
    page.contents.focus()
    if (text) page.contents.insertText(text)
    else page.contents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
    if (submit) await press(page.contents, 'Enter')
  }

  private async select(page: Page, ref: number, choice: string) {
    if (!choice) throw new Error('select needs text: the option to choose.')
    const result = await this.script<string>(page, `(() => {
      const el = ${element(ref)}
      if (!el || !el.isConnected) return 'gone'
      if (el.tagName !== 'SELECT') return 'not a select'
      const want = ${JSON.stringify(choice.toLowerCase().trim())}
      const option = [...el.options].find(item => item.text.trim().toLowerCase() === want || item.value.toLowerCase() === want)
        || [...el.options].find(item => item.text.trim().toLowerCase().includes(want))
      if (!option) return 'no option'
      el.focus(); el.value = option.value
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
      return 'ok'
    })()`)
    if (result === 'gone') throw new Error(`Nothing has ref ${ref} now. Read the page again.`)
    if (result === 'not a select') throw new Error(`Ref ${ref} is not a list to select from. For a custom list, click it, then click the option.`)
    if (result === 'no option') throw new Error(`Ref ${ref} has no option "${choice}". op read lists its options.`)
  }

  private async scroll(page: Page, args: Record<string, unknown>): Promise<string> {
    const where = args.ref !== undefined ? `(() => { const el = ${element(ref(args.ref))}; if (!el) return false; el.scrollIntoView({ block: 'center' }); return true })()`
      : `(() => { const way = ${JSON.stringify(String(args.text ?? 'down').toLowerCase())}; const page = document.scrollingElement || document.documentElement
          if (way === 'top') scrollTo(0, 0); else if (way === 'bottom') scrollTo(0, page.scrollHeight); else scrollBy(0, (way === 'up' ? -0.8 : 0.8) * innerHeight); return true })()`
    if (!await this.script<boolean>(page, where)) throw new Error('Nothing has that ref now. Read the page again.')
    await delay(250)
    const at = await this.script<{ y: number; height: number; view: number }>(page, `(() => { const page = document.scrollingElement || document.documentElement; return { y: Math.round(scrollY), height: page.scrollHeight, view: innerHeight } })()`)
    return `Scrolled to ${at.y} of ${Math.max(0, at.height - at.view)} pixels.`
  }

  private async wait(page: Page, text: string): Promise<string> {
    if (!text) throw new Error('wait needs text: what should appear on the page.')
    const code = `(document.body && document.body.innerText || '').toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`
    for (let waited = 0; waited < SETTLE_MS; waited += 250) {
      if (!page.contents.isLoading() && await this.script<boolean>(page, code).catch(() => false)) return this.read(page, 0)
      await delay(250)
    }
    return `"${text}" did not appear within ${SETTLE_MS / 1000} seconds.\n\n${await this.read(page, 0)}`
  }

  /** Uploading sends files off this computer: the person approves each upload. */
  private async upload(page: Page, ref: number, value: unknown) {
    const files = (Array.isArray(value) ? value : [value]).filter((file): file is string => typeof file === 'string' && !!file)
    if (!files.length) throw new Error('upload needs files: absolute paths.')
    for (const file of files) if (!isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`Not a file: ${file}`)
    const marker = randomBytes(8).toString('hex')
    const found = await this.script<boolean>(page, `(() => { const el = ${element(ref)}; if (!el || el.tagName !== 'INPUT' || el.type !== 'file' || el.ownerDocument !== document) return false; el.setAttribute('data-ambio-upload', '${marker}'); return true })()`)
    if (!found) throw new Error(`Ref ${ref} is not a file field on the page itself.`)
    let host = page.contents.getURL()
    try { host = new URL(host).host } catch { /* keep the address */ }
    try {
      const allowed = await this.options.confirm(`Let an agent upload ${files.length === 1 ? basename(files[0]) : `${files.length} files`} to ${host}?`,
        files.join('\n'), 'Upload')
      if (!allowed) throw new Error('The person did not allow the upload.')
      await page.devtools().upload(marker, files)
    } finally {
      await this.script(page, `document.querySelector('[data-ambio-upload="${marker}"]')?.removeAttribute('data-ambio-upload')`).catch(() => {})
    }
  }

  private async screenshot(id: string, page: Page): Promise<BrowserAgentResult> {
    await this.options.reveal(id, page.agent)
    for (let waited = 0; !this.options.tabs.page(id)?.shown && waited < 3000; waited += 100) await delay(100)
    await delay(150)
    // The protocol pictures the page as it is emulated; capturePage only what the panel shows.
    let png = await withTimeout(page.devtools().screenshot(), 5000, 'timeout').catch(() => null)
    if (!png) {
      if (!this.options.tabs.page(id)?.shown) throw new Error('The Browser panel is not on screen, so the page cannot be pictured. Ask the person to show it.')
      const image = await withTimeout(page.contents.capturePage(), 5000, 'The page could not be pictured.')
      if (image.isEmpty()) throw new Error('The page could not be pictured.')
      png = image.toPNG()
    }
    let image = nativeImage.createFromBuffer(png)
    if (image.getSize().width > 1280) image = image.resize({ width: 1280 })
    png = image.toPNG()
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
