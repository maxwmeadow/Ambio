import { Menu, WebContentsView, clipboard, shell, session as electronSession, type BrowserWindow, type DownloadItem, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron'
import http from 'node:http'
import net from 'node:net'
import { commandForKey, type MenuPlatform } from '../src/shared/appMenu'
import { MAX_BROWSER_TABS, isBrowsableUrl, type BrowserBounds, type BrowserDownload, type BrowserEvent, type BrowserTabState, type LocalServer } from '../src/shared/browser'
import { stepZoom, uniqueDownloadPath, type BrowserData } from './browserData'

const PARTITION = 'persist:ambio-browser'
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
  private configured?: Session
  private shown?: string

  constructor(
    private window: () => BrowserWindow | null,
    private openExternal: (url: string) => void,
    private data: BrowserData,
    private downloadsFolder: () => string,
    private ownPorts: () => number[],
  ) {}

  /** One persistent profile for every project, so sign-ins last. Pages get no permissions beyond writing the clipboard. */
  private session(): Session {
    if (this.configured) return this.configured
    const ses = electronSession.fromPartition(PARTITION)
    ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
    ses.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')
    // Some sites refuse browsers that name Electron or the app in their user agent.
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|ambio|Ambio)\/\S+/g, ''))
    ses.on('will-download', (_event, item, contents) => this.download(item, contents))
    this.configured = ses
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
    if (!isBrowsableUrl(url)) throw new Error('Only web pages can open in the browser.')
    const tab = this.owned(owner, id) ?? this.create(owner, id, send)
    tab.error = undefined
    try {
      await tab.view.webContents.loadURL(url)
    } catch { /* did-fail-load reports it */ }
  }

  private create(owner: number, id: string, send: (event: BrowserEvent) => void): Tab {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || this.tabs.has(id)) throw new Error('Invalid browser tab.')
    if (this.tabs.size >= MAX_BROWSER_TABS) throw new Error(`Close a tab before opening another (limit ${MAX_BROWSER_TABS}).`)
    const view = new WebContentsView({
      webPreferences: { session: this.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: true },
    })
    const contents = view.webContents
    this.pages.add(contents)
    const report = () => { if (!contents.isDestroyed()) send({ id, type: 'state', state: this.state(tab) }) }
    const tab: Tab = { view, owner, send, report, console: [] }
    this.tabs.set(id, tab)
    contents.on('did-start-loading', () => { tab.error = undefined; report() })
    contents.on('did-stop-loading', report)
    contents.on('did-navigate', (_event, url) => {
      tab.favicon = undefined
      tab.console = []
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
    contents.on('will-navigate', (event, url) => { if (!isBrowsableUrl(url)) event.preventDefault() })
    contents.on('will-redirect', (event, url) => { if (!isBrowsableUrl(url)) event.preventDefault() })
    contents.setWindowOpenHandler(({ url }) => {
      if (isBrowsableUrl(url) && url !== 'about:blank') send({ id, type: 'open', url })
      return { action: 'deny' }
    })
    contents.on('before-input-event', (event, input) => this.handleKey(event, input, id, tab))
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
    }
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
    const ses = this.session()
    await ses.clearStorageData()
    await ses.clearCache()
    await ses.clearAuthCache()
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
  createForAgent(id: string) {
    const window = this.window()
    if (!window) throw new Error('Ambio has no window open.')
    const contents = window.webContents
    this.create(contents.id, id, event => { if (!contents.isDestroyed()) contents.send('browser:event', event) })
  }

  /** The page of a tab in the main window, with what it logged. */
  page(id: string): { contents: WebContents; console: ConsoleEntry[]; shown: boolean; report: () => void } | undefined {
    const tab = this.tabs.get(id)
    if (!tab || tab.owner !== this.window()?.webContents.id || tab.view.webContents.isDestroyed()) return undefined
    return { contents: tab.view.webContents, console: tab.console, shown: this.shown === id, report: tab.report }
  }

  /** The main window's tabs, the one on screen first. */
  list(): { id: string; url: string; title: string; shown: boolean }[] {
    const owner = this.window()?.webContents.id
    return [...this.tabs].filter(([, tab]) => tab.owner === owner && !tab.view.webContents.isDestroyed())
      .map(([id, tab]) => ({ id, url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle(), shown: this.shown === id }))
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
    tab.view.setBounds({ x, y, width: Math.round((bounds.x + bounds.width) * zoom) - x, height: Math.round((bounds.y + bounds.height) * zoom) - y })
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
