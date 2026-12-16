import { Menu, WebContentsView, type IpcMainEvent, clipboard, shell, session as electronSession, type BrowserWindow, type DownloadItem, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron'
import http from 'node:http'
import net from 'node:net'
import { commandForKey, type MenuPlatform } from '../src/shared/appMenu'
import type { BrowserPages } from './browserPages'
import { LOCAL_PAGE_SCHEME, MAX_BROWSER_TABS, isBrowsableUrl, isLocalPageUrl, sameLocalPage, type BrowserBounds, type BrowserPick, type BrowserDownload, type BrowserEvent, type BrowserTabState, type LocalServer } from '../src/shared/browser'
import { stepZoom, uniqueDownloadPath, type BrowserData } from './browserData'
import { PageDevtools } from './browserDevtools'

const PARTITION = 'persist:ambio-browser'
// Agents start signed out of everything, in a profile of their own, unless the person lets them use theirs.
const AGENT_PARTITION = 'persist:ambio-browser-agent'
// Input an agent sends reaches the page's input events too; this long after it, input is the person's.
const AGENT_INPUT_MS = 400

export type BrowserProfile = 'person' | 'agent'

// Picking runs in its own isolated world, apart from the agent reader's.
const PICK_WORLD = 1078

/**
 * Lets the person point at an element or drag over an area. Resolves with what
 * they picked, or null for Escape or a cancel. Nothing reaches the page's own
 * handlers while picking.
 */
const PICK = `new Promise(resolve => {
  if (window.__ambioPickCancel) window.__ambioPickCancel()
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #39786d;background:rgba(57,120,109,.14);border-radius:3px;display:none;box-sizing:border-box'
  document.documentElement.appendChild(box)
  const cursor = document.documentElement.style.cursor
  document.documentElement.style.cursor = 'crosshair'
  let start = null, area = null
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim()
  const show = rect => { Object.assign(box.style, { display: 'block', left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px' }) }
  const under = (x, y) => { box.style.display = 'none'; const el = document.elementFromPoint(x, y); box.style.display = 'block'; return el }
  const selector = el => {
    const parts = []
    for (let node = el; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break }
      let part = node.tagName.toLowerCase()
      const classes = [...node.classList].filter(name => !/\d{3,}|^css-|^_/.test(name)).slice(0, 2)
      if (classes.length) part += '.' + classes.map(name => CSS.escape(name)).join('.')
      const twins = node.parentElement ? [...node.parentElement.children].filter(child => child.tagName === node.tagName) : []
      if (twins.length > 1) part += ':nth-of-type(' + (twins.indexOf(node) + 1) + ')'
      parts.unshift(part)
    }
    return parts.join(' > ')
  }
  const describe = el => {
    const role = el.getAttribute('role') || el.tagName.toLowerCase()
    const name = clean(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder') || '')
    const text = clean(el.innerText).slice(0, 120)
    return role + (name ? ' "' + name.slice(0, 80) + '"' : '') + ' (' + selector(el) + ')' + (text ? ', text: "' + text + '"' : '')
  }
  const stop = event => { event.preventDefault(); event.stopImmediatePropagation() }
  const finish = value => {
    for (const [type, handler] of handlers) window.removeEventListener(type, handler, true)
    // The click that ends a pick comes after it: the page must not get it either.
    window.addEventListener('click', stop, true)
    setTimeout(() => window.removeEventListener('click', stop, true), 500)
    box.remove(); document.documentElement.style.cursor = cursor
    window.__ambioPickCancel = undefined
    // Two frames, so the highlight is off the page before Ambio takes its picture.
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(value)))
  }
  const handlers = [
    ['mousemove', event => {
      stop(event)
      if (start) {
        const rect = { x: Math.min(start.x, event.clientX), y: Math.min(start.y, event.clientY), width: Math.abs(event.clientX - start.x), height: Math.abs(event.clientY - start.y) }
        if (rect.width > 6 || rect.height > 6) { area = rect; show(rect) }
        return
      }
      const el = under(event.clientX, event.clientY)
      if (el && el !== document.documentElement && el !== document.body) { const r = el.getBoundingClientRect(); show({ x: r.left, y: r.top, width: r.width, height: r.height }) }
    }],
    ['mousedown', event => { stop(event); if (event.button === 0) { start = { x: event.clientX, y: event.clientY }; area = null } }],
    ['mouseup', event => {
      stop(event)
      if (!start) return
      start = null
      if (area) {
        const centre = under(area.x + area.width / 2, area.y + area.height / 2)
        finish({ kind: 'area', rect: area, description: 'an area ' + Math.round(area.width) + ' by ' + Math.round(area.height) + ' pixels' + (centre ? ' around ' + describe(centre) : '') })
        return
      }
      const el = under(event.clientX, event.clientY)
      if (!el) return
      const r = el.getBoundingClientRect()
      finish({ kind: 'element', rect: { x: r.left, y: r.top, width: r.width, height: r.height }, description: describe(el) })
    }],
    // Cancelling pointerdown would also cancel the mouse events picking listens for: the page just never hears them.
    ['click', stop], ['dblclick', stop], ['auxclick', stop], ['contextmenu', stop],
    ['pointerdown', event => event.stopImmediatePropagation()], ['pointerup', event => event.stopImmediatePropagation()],
    ['keydown', event => { if (event.key === 'Escape') { stop(event); finish(null) } }],
  ]
  for (const [type, handler] of handlers) window.addEventListener(type, handler, true)
  window.__ambioPickCancel = () => finish(null)
})`
// Keys a web page needs for itself even though Ambio also binds them:
// editing, zoom, find and the page's own shortcuts such as Ctrl+K.
const PAGE_KEYS = new Set(['a', 'c', 'v', 'x', 'y', 'z', 'k', 'enter', '[', ']'])
// Ports dev servers usually take: Vite, Next, Create React App, Angular, Astro,
// Storybook, Django, Rails, Flask, Phoenix, Hugo, Jupyter, Parcel and friends.
const DEV_PORTS = [1234, 1313, 3000, 3001, 3002, 3003, 4000, 4173, 4200, 4321, 5000, 5001, 5173, 5174, 5175, 5500, 6006,
  7000, 8000, 8001, 8008, 8080, 8081, 8787, 8888, 9000, 9090]

interface Tab {
  view: WebContentsView
  owner: number
  send: (event: BrowserEvent) => void
  report: () => void
  favicon?: string
  error?: string
  /** What the page logged since it last loaded, for agents. */
  console: ConsoleEntry[]
  profile: BrowserProfile
  /** Opened by an agent. */
  agent: boolean
  /** Who drives the tab while an agent works in it: the first click or key of the person's takes it. */
  control?: 'agent' | 'person'
  agentInputUntil: number
  devtools?: PageDevtools
  /** A dialog the page waits on, answered by the person in the panel. */
  dialog?: { event: IpcMainEvent; kind: string; value: string }
  /** How dialogs are answered while an agent drives: dismissed unless the agent asked otherwise. */
  dialogAnswer: { accept: boolean; text?: string }
  /** Dialogs answered for an agent since it last looked. */
  answered: { kind: string; message: string; accepted: boolean }[]
  /** The person chose to keep this page from showing more dialogs, until it loads again. */
  quiet: boolean
  /** The person is picking something to comment on; the page does not see those clicks. */
  picking: boolean
}

export interface ConsoleEntry { level: string; message: string; source: string }

interface Download {
  item: DownloadItem
  path: string
  owner: number
  send: (event: BrowserEvent) => void
  tabId: string
}

/**
 * The pages of the workbench's Browser panel. Each tab is a WebContentsView
 * the renderer positions over its panel; pages have no preload and run in
 * the OS sandbox. Tabs belong to one renderer and close with it.
 */
export class BrowserTabs {
  private tabs = new Map<string, Tab>()
  private pages = new WeakSet<WebContents>()
  private downloads = new Map<string, Download>()
  private configured = new Map<BrowserProfile, Session>()
  private shown?: string

  constructor(
    private window: () => BrowserWindow | null,
    private openExternal: (url: string) => void,
    private data: BrowserData,
    private downloadsFolder: () => string,
    private pagePreload: string,
    private localPages: BrowserPages,
    private ownPorts: () => number[],
  ) {}

  /** One persistent profile for every project, so sign-ins last. Pages get no permissions beyond writing the clipboard. */
  private session(profile: BrowserProfile = 'person'): Session {
    const known = this.configured.get(profile)
    if (known) return known
    const ses = electronSession.fromPartition(profile === 'agent' ? AGENT_PARTITION : PARTITION)
    ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
    ses.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')
    // Some sites refuse browsers that name Electron or the app in their user agent.
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|ambio|Ambio)\/\S+/g, ''))
    ses.on('will-download', (_event, item, contents) => this.download(item, contents))
    // HTML files on this computer, only in the panel's own profiles.
    ses.protocol.handle(LOCAL_PAGE_SCHEME, request => this.localPages.respond(request.url))
    // Electron neither holds a handled scheme to CORS nor passes it an Origin,
    // so a local page's files load only for that page (a web page that learned
    // the address gets nothing). Opening one is gated by will-navigate and loadURL.
    ses.webRequest.onBeforeRequest({ urls: [`${LOCAL_PAGE_SCHEME}://*/*`] }, (details, callback) => {
      if (details.resourceType === 'mainFrame') { callback({}); return }
      let from = ''
      try { from = details.frame?.url || details.webContents?.getURL() || '' } catch { /* frame gone */ }
      // A tab's first page asks before its frame has an address; a web page always has one.
      callback({ cancel: !!from && !sameLocalPage(from, details.url) })
    })
    this.configured.set(profile, ses)
    return ses
  }

  /** Downloads go straight to the Downloads folder under a name that is not taken. */
  private download(item: DownloadItem, contents: WebContents) {
    const entry = [...this.tabs].find(([, tab]) => tab.view.webContents === contents)
    if (!entry) { item.cancel(); return }
    const [tabId, tab] = entry
    const id = crypto.randomUUID()
    const target = uniqueDownloadPath(this.downloadsFolder(), item.getFilename())
    item.setSavePath(target)
    const download: Download = { item, path: target, owner: tab.owner, send: tab.send, tabId }
    this.downloads.set(id, download)
    let last = 0
    const report = (state: BrowserDownload['state'], force = false) => {
      const now = Date.now()
      if (!force && now - last < 250) return
      last = now
      download.send({ id: tabId, type: 'download', download: {
        id, name: target.split(/[\\/]/).at(-1) ?? item.getFilename(), received: item.getReceivedBytes(), total: item.getTotalBytes(), state,
      } })
    }
    item.on('updated', (_event, state) => report(state === 'interrupted' ? 'interrupted' : 'progressing', state === 'interrupted'))
    item.once('done', (_event, state) => report(state, true))
    report('progressing', true)
  }

  showDownload(owner: number, id: string) {
    const download = this.downloads.get(id)
    if (download?.owner === owner) shell.showItemInFolder(download.path)
  }

  cancelDownload(owner: number, id: string) {
    const download = this.downloads.get(id)
    if (download?.owner === owner && download.item.getState() === 'progressing') download.item.cancel()
  }

  /** Whether these contents are a Browser panel page (they may navigate anywhere on the web). */
  owns(contents: WebContents): boolean {
    return this.pages.has(contents)
  }

  async navigate(owner: number, id: string, url: string, send: (event: BrowserEvent) => void): Promise<void> {
    if (!isBrowsableUrl(url) && !isLocalPageUrl(url)) throw new Error('Only web pages can open in the browser.')
    const tab = this.owned(owner, id) ?? this.create(owner, id, send)
    tab.error = undefined
    try {
      await tab.view.webContents.loadURL(url)
    } catch { /* did-fail-load reports it */ }
  }

  private create(owner: number, id: string, send: (event: BrowserEvent) => void, profile: BrowserProfile = 'person', agent = false): Tab {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || this.tabs.has(id)) throw new Error('Invalid browser tab.')
    if (this.tabs.size >= MAX_BROWSER_TABS) throw new Error(`Close a tab before opening another (limit ${MAX_BROWSER_TABS}).`)
    const view = new WebContentsView({
      webPreferences: { session: this.session(profile), preload: this.pagePreload, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: true },
    })
    const contents = view.webContents
    this.pages.add(contents)
    const report = () => { if (!contents.isDestroyed()) send({ id, type: 'state', state: this.state(tab) }) }
    const tab: Tab = { view, owner, send, report, console: [], profile, agent, agentInputUntil: 0, dialogAnswer: { accept: false }, answered: [], quiet: false, picking: false }
    this.tabs.set(id, tab)
    contents.on('did-start-loading', () => { tab.error = undefined; report() })
    contents.on('did-stop-loading', report)
    contents.on('did-navigate', (_event, url) => {
      tab.favicon = undefined
      tab.console = []
      tab.quiet = false
      contents.setZoomFactor(this.data.zoomFor(url))
      this.data.visit(url, contents.getTitle())
      report()
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) this.data.visit(url, contents.getTitle())
      report()
    })
    contents.on('console-message', event => {
      const { level, message, sourceId, lineNumber } = event as unknown as Electron.WebContentsConsoleMessageEventParams
      tab.console.push({ level, message: String(message).slice(0, 2000), source: sourceId ? `${sourceId}:${lineNumber}` : '' })
      if (tab.console.length > 100) tab.console.shift()
    })
    contents.on('page-title-updated', (_event, title) => { this.data.title(contents.getURL(), title); report() })
    contents.on('zoom-changed', (_event, direction) => this.applyZoom(tab, direction))
    contents.on('page-favicon-updated', (_event, favicons) => { tab.favicon = favicons.find(isBrowsableUrl); report() })
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      // -3 is an aborted load: the person navigated again or pressed stop.
      if (!isMainFrame || code === -3) return
      tab.error = description.replace(/^net::/, '') || 'The page could not load.'
      report()
    })
    contents.on('render-process-gone', () => { tab.error = 'The page stopped working. Reload to try again.'; report() })
    // A local page's links may stay in its own folder; nothing else reaches one.
    const allowed = (url: string) => isBrowsableUrl(url) || sameLocalPage(contents.getURL(), url)
    contents.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault() })
    contents.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault() })
    contents.setWindowOpenHandler(({ url }) => {
      if (allowed(url) && url !== 'about:blank') send({ id, type: 'open', url })
      return { action: 'deny' }
    })
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown') this.personActed(tab)
      this.handleKey(event, input, id, tab)
    })
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' || mouse.type === 'mouseWheel') this.personActed(tab)
    })
    contents.on('context-menu', (_event, params) => this.contextMenu(tab, params))
    contents.on('found-in-page', (_event, result) => {
      if (result.finalUpdate) send({ id, type: 'found', active: result.activeMatchOrdinal, matches: result.matches })
    })
    return tab
  }

  private state(tab: Tab): BrowserTabState {
    const contents = tab.view.webContents
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      loading: contents.isLoading(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      favicon: tab.favicon,
      zoom: contents.getZoomFactor(),
      error: tab.error,
      agent: tab.agent,
      control: tab.control,
      emulation: tab.devtools?.label || undefined,
    }
  }

  /** Input that is not an agent's, in a tab an agent is driving, takes the tab for the person. */
  private personActed(tab: Tab) {
    if (tab.control !== 'agent' || tab.picking || Date.now() < tab.agentInputUntil) return
    tab.control = 'person'
    tab.report()
  }

  /**
   * A page's alert, confirm or prompt. While an agent drives the tab it is
   * answered at once as the agent asked (dismissed by default) and reported to
   * it; otherwise the panel shows it to the person and the page waits.
   */
  pageDialog(event: IpcMainEvent, kind: unknown, message: unknown, value: unknown) {
    const entry = [...this.tabs].find(([, tab]) => tab.view.webContents === event.sender)
    const type = kind === 'alert' || kind === 'confirm' || kind === 'prompt' ? kind : ''
    if (!entry || !type || event.senderFrame !== event.sender.mainFrame) { event.returnValue = false; return }
    const [id, tab] = entry
    const text = String(message ?? '')
    if (tab.quiet) { event.returnValue = type === 'prompt' ? null : false; return }
    if (tab.control === 'agent') {
      const { accept } = tab.dialogAnswer
      tab.answered.push({ kind: type, message: text.slice(0, 500), accepted: accept })
      if (tab.answered.length > 10) tab.answered.shift()
      event.returnValue = type === 'alert' ? true : type === 'confirm' ? accept : accept ? tab.dialogAnswer.text ?? String(value ?? '') : null
      return
    }
    if (tab.dialog) { event.returnValue = type === 'prompt' ? null : false; return }
    let origin = ''
    try { origin = new URL(event.sender.getURL()).host } catch { /* none */ }
    tab.dialog = { event, kind: type, value: String(value ?? '') }
    tab.send({ id, type: 'dialog', dialog: { kind: type, message: text, value: String(value ?? ''), origin } })
  }

  answerDialog(owner: number, id: string, ok: boolean, text?: string, block?: boolean) {
    const tab = this.owned(owner, id)
    if (!tab?.dialog) return
    const { event, kind } = tab.dialog
    tab.dialog = undefined
    if (block === true) tab.quiet = true
    event.returnValue = kind === 'alert' ? true : kind === 'confirm' ? ok === true : ok === true ? String(text ?? '') : null
    tab.send({ id, type: 'dialog', dialog: null })
  }

  /** Take control or Hand back, from the panel. */
  setControl(owner: number, id: string, control: 'agent' | 'person') {
    const tab = this.owned(owner, id)
    if (!tab || !tab.control || (control !== 'agent' && control !== 'person')) return
    tab.control = control
    tab.report()
  }

  /** Lets the person pick something on the page to comment on. */
  async pick(owner: number, id: string): Promise<BrowserPick | null> {
    const tab = this.owned(owner, id)
    if (!tab) return null
    tab.view.webContents.focus()
    tab.picking = true
    const picked = await tab.view.webContents.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: PICK }]).catch(() => null) as BrowserPick | null
    // The click that picked arrives a moment after the answer.
    setTimeout(() => { tab.picking = false }, 300)
    if (!picked || !['element', 'area'].includes(picked.kind) || typeof picked.description !== 'string') return null
    const given = picked.rect ?? { x: 0, y: 0, width: 0, height: 0 }
    const rect = { x: +given.x || 0, y: +given.y || 0, width: +given.width || 0, height: +given.height || 0 }
    // Now, before the comment form opens above the page and moves it.
    const image = await this.captureArea(tab, rect).catch(() => '')
    return { kind: picked.kind, description: picked.description.slice(0, 600), rect, ...(image ? { image } : {}) }
  }

  cancelPick(owner: number, id: string) {
    void this.owned(owner, id)?.view.webContents.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: 'window.__ambioPickCancel && window.__ambioPickCancel()' }]).catch(() => {})
  }

  /** A PNG, base64, of what was picked with some of the page around it. */
  private async captureArea(tab: Tab, rect: BrowserPick['rect']): Promise<string> {
    const zoom = tab.view.webContents.getZoomFactor()
    const view = tab.view.getBounds()
    const pad = 24
    const x = Math.max(0, Math.floor(rect.x * zoom - pad)), y = Math.max(0, Math.floor(rect.y * zoom - pad))
    const width = Math.min(view.width - x, Math.ceil(rect.width * zoom + pad * 2)), height = Math.min(view.height - y, Math.ceil(rect.height * zoom + pad * 2))
    if (width < 2 || height < 2) return ''
    const image = await tab.view.webContents.capturePage({ x, y, width, height })
    return image.isEmpty() ? '' : image.toPNG().toString('base64')
  }

  resetEmulation(owner: number, id: string) {
    void this.owned(owner, id)?.devtools?.reset().catch(() => {})
  }

  /** Ambio's own shortcuts still work while a page has focus, plus the usual browser keys. */
  private handleKey(event: Electron.Event, input: Electron.Input, id: string, tab: Tab) {
    if (input.type !== 'keyDown') return
    const platform = process.platform as MenuPlatform
    const primary = platform === 'darwin' ? input.meta : input.control
    const key = input.key.toLowerCase()
    const contents = tab.view.webContents
    const handled = () => { event.preventDefault() }
    if (primary && !input.alt && !input.shift && key === 'l') { handled(); tab.send({ id, type: 'focus-address' }); return }
    if (primary && !input.alt && !input.shift && key === 'f') { handled(); tab.send({ id, type: 'find' }); return }
    if (primary && !input.alt && (key === '=' || key === '+')) { handled(); this.applyZoom(tab, 'in'); return }
    if (primary && !input.alt && key === '-') { handled(); this.applyZoom(tab, 'out'); return }
    if (primary && !input.alt && key === '0') { handled(); this.applyZoom(tab, 'reset'); return }
    if (key === 'f5' || (primary && !input.alt && key === 'r')) { handled(); if (input.shift) contents.reloadIgnoringCache(); else contents.reload(); return }
    if (input.alt && !primary && key === 'arrowleft') { handled(); if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); return }
    if (input.alt && !primary && key === 'arrowright') { handled(); if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); return }
    if (key === 'f12') { handled(); contents.toggleDevTools(); return }
    if ((input.control || input.meta) && !input.alt && PAGE_KEYS.has(key)) return
    const command = commandForKey({
      key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt,
    }, platform)
    if (!command) return
    handled()
    this.window()?.webContents.send('menu:command', command)
  }

  private contextMenu(tab: Tab, params: Electron.ContextMenuParams) {
    const contents = tab.view.webContents
    const items: MenuItemConstructorOptions[] = []
    if (params.linkURL && isBrowsableUrl(params.linkURL)) {
      items.push(
        { label: 'Open link in default browser', click: () => this.openExternal(params.linkURL) },
        { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' },
      )
    }
    if (params.isEditable) {
      items.push({ role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' })
    } else if (params.selectionText) {
      items.push({ role: 'copy' }, { type: 'separator' })
    }
    items.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Inspect', click: () => contents.inspectElement(params.x, params.y) },
    )
    const window = this.window()
    if (window) Menu.buildFromTemplate(items).popup({ window, frame: params.frame ?? undefined })
  }

  private owned(owner: number, id: string): Tab | undefined {
    const tab = this.tabs.get(id)
    return tab?.owner === owner ? tab : undefined
  }

  back(owner: number, id: string) {
    const history = this.owned(owner, id)?.view.webContents.navigationHistory
    if (history?.canGoBack()) history.goBack()
  }
  forward(owner: number, id: string) {
    const history = this.owned(owner, id)?.view.webContents.navigationHistory
    if (history?.canGoForward()) history.goForward()
  }
  reload(owner: number, id: string) { this.owned(owner, id)?.view.webContents.reload() }
  stop(owner: number, id: string) { this.owned(owner, id)?.view.webContents.stop() }
  focus(owner: number, id: string) { this.owned(owner, id)?.view.webContents.focus() }

  private applyZoom(tab: Tab, direction: 'in' | 'out' | 'reset') {
    const contents = tab.view.webContents
    const factor = stepZoom(contents.getZoomFactor(), direction)
    contents.setZoomFactor(factor)
    this.data.setZoom(contents.getURL(), factor)
    tab.report()
  }

  zoom(owner: number, id: string, direction: 'in' | 'out' | 'reset') {
    const tab = this.owned(owner, id)
    if (tab && ['in', 'out', 'reset'].includes(direction)) this.applyZoom(tab, direction)
  }

  suggest(text: string) {
    return this.data.suggest(typeof text === 'string' ? text.slice(0, 500) : '')
  }

  /** Web servers answering on the usual development ports, with their page titles; Ambio's own ports are left out. */
  async localServers(): Promise<LocalServer[]> {
    const own = new Set(this.ownPorts())
    const open = await Promise.all(DEV_PORTS.filter(port => !own.has(port)).map(async port =>
      (await listening('127.0.0.1', port)) || (await listening('::1', port)) ? port : 0))
    const servers = await Promise.all(open.filter(Boolean).map(async port => {
      const url = `http://localhost:${port}/`
      return { url, title: await pageTitle(port) }
    }))
    return servers
  }

  /** Cookies, site storage, cache, history and zoom; downloads stay. */
  async clearData() {
    for (const profile of ['person', 'agent'] as const) {
      const ses = this.session(profile)
      await ses.clearStorageData()
      await ses.clearCache()
      await ses.clearAuthCache()
    }
    // Open pages are not reloaded: a reload would write them straight back into history.
    this.data.clear()
  }

  find(owner: number, id: string, text: string, forward = true, findNext = false) {
    const contents = this.owned(owner, id)?.view.webContents
    if (!contents || typeof text !== 'string') return
    if (!text) { contents.stopFindInPage('keepSelection'); return }
    // Electron's findNext starts a new session when true; ours means "the next match of the same search".
    contents.findInPage(text.slice(0, 1000), { forward: forward !== false, findNext: !findNext })
  }

  openInDefaultBrowser(owner: number, id: string) {
    const url = this.owned(owner, id)?.view.webContents.getURL()
    if (url) this.openExternal(url)
  }

  // ─── For agents (browserAgent.ts) ──────────────────────────────────────────

  /** A new tab in the main window's panel, before the panel has adopted it. */
  createForAgent(id: string, profile: BrowserProfile) {
    const window = this.window()
    if (!window) throw new Error('Ambio has no window open.')
    const contents = window.webContents
    this.create(contents.id, id, event => { if (!contents.isDestroyed()) contents.send('browser:event', event) }, profile, true)
  }

  /** The page of a tab in the main window, for an agent. */
  page(id: string) {
    const tab = this.tabs.get(id)
    if (!tab || tab.owner !== this.window()?.webContents.id || tab.view.webContents.isDestroyed()) return undefined
    const contents = tab.view.webContents
    return {
      contents,
      console: tab.console,
      shown: this.shown === id,
      agent: tab.agent,
      control: tab.control,
      report: tab.report,
      devtools: () => tab.devtools ??= new PageDevtools(contents, tab.report, () => {
        const bounds = this.shown === id ? tab.view.getBounds() : { width: 0, height: 0 }
        return { width: bounds.width, height: bounds.height }
      }),
      /** An agent is about to act: it drives the tab, unless the person has taken it. */
      drive: () => {
        if (tab.control === 'person') throw new Error('The person has taken control of this tab. Wait for them to hand it back (op tabs shows it), or ask them.')
        if (tab.control !== 'agent') { tab.control = 'agent'; tab.report() }
      },
      /** Marks the agent's own input, which must not count as the person taking over. */
      input: () => { tab.agentInputUntil = Date.now() + AGENT_INPUT_MS },
      /** Dialogs answered for the agent since it last asked; reading empties the list. */
      answered: () => tab.answered.splice(0),
      answerDialogsWith: (accept: boolean, text?: string) => { tab.dialogAnswer = { accept, ...(text ? { text } : {}) } },
      /** The person is answering a dialog of this page. */
      waiting: () => !!tab.dialog,
    }
  }

  /** The main window's tabs, the one on screen first. */
  list(): { id: string; url: string; title: string; shown: boolean; agent: boolean; control?: 'agent' | 'person' }[] {
    const owner = this.window()?.webContents.id
    return [...this.tabs].filter(([, tab]) => tab.owner === owner && !tab.view.webContents.isDestroyed())
      .map(([id, tab]) => ({ id, url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle(), shown: this.shown === id, agent: tab.agent, control: tab.control }))
      .sort((a, b) => Number(b.shown) - Number(a.shown))
  }

  /** Bounds arrive in the renderer's CSS pixels; the window may be zoomed. */
  show(owner: number, id: string, bounds: BrowserBounds | null) {
    const window = this.window()
    const tab = this.owned(owner, id)
    if (!window || !tab) return
    if (!bounds) {
      if (this.shown === id) this.hide(window)
      return
    }
    const values = [bounds.x, bounds.y, bounds.width, bounds.height]
    if (!values.every(Number.isFinite) || bounds.width < 1 || bounds.height < 1) {
      if (this.shown === id) this.hide(window)
      return
    }
    if (this.shown !== id) {
      this.hide(window)
      window.contentView.addChildView(tab.view)
      this.shown = id
    }
    const zoom = window.webContents.getZoomFactor()
    const x = Math.round(bounds.x * zoom), y = Math.round(bounds.y * zoom)
    const before = tab.view.getBounds()
    tab.view.setBounds({ x, y, width: Math.round((bounds.x + bounds.width) * zoom) - x, height: Math.round((bounds.y + bounds.height) * zoom) - y })
    const after = tab.view.getBounds()
    if (before.width !== after.width || before.height !== after.height) void tab.devtools?.refit().catch(() => {})
  }

  private hide(window: BrowserWindow) {
    const tab = this.shown ? this.tabs.get(this.shown) : undefined
    this.shown = undefined
    if (tab && !window.isDestroyed()) window.contentView.removeChildView(tab.view)
  }

  async capture(owner: number, id: string): Promise<string> {
    const tab = this.owned(owner, id)
    if (!tab || this.shown !== id) return ''
    const image = await tab.view.webContents.capturePage()
    return image.isEmpty() ? '' : `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`
  }

  close(owner: number, id: string) {
    const tab = this.owned(owner, id)
    if (tab) this.dispose(id, tab)
  }

  /** The renderer reloaded, crashed or closed: its tabs go with it. */
  closeAll() {
    for (const [id, tab] of this.tabs) this.dispose(id, tab)
  }

  private dispose(id: string, tab: Tab) {
    const window = this.window()
    if (this.shown === id && window) this.hide(window)
    this.shown = this.shown === id ? undefined : this.shown
    this.tabs.delete(id)
    if (tab.dialog) { tab.dialog.event.returnValue = false; tab.dialog = undefined }
    tab.devtools?.detach()
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
  }
}

function listening(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port })
    const finish = (open: boolean) => { socket.destroy(); resolve(open) }
    socket.setTimeout(300, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/** The page's <title>, or an empty string when the server does not answer with HTML in time. */
function pageTitle(port: number): Promise<string> {
  return new Promise(resolve => {
    const request = http.get({ host: 'localhost', port, path: '/', timeout: 1500, headers: { accept: 'text/html' } }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        body += chunk
        if (body.length > 64 * 1024) response.destroy()
      })
      response.on('close', () => {
        const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? ''
        resolve(title.replace(/\s+/g, ' ').trim().slice(0, 120))
      })
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(''))
  })
}
