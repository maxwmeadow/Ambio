export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserSuggestion {
  url: string
  title: string
}

export interface BrowserDownload {
  id: string
  name: string
  received: number
  /** Zero when the server did not say. */
  total: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
}

export interface LocalServer {
  url: string
  title: string
}

export interface BrowserTabState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  favicon?: string
  /** Page zoom, 1 for 100%. */
  zoom: number
  /** Why the last load failed, in words; cleared by the next navigation. */
  error?: string
  /** Opened by an agent through the browser tool. */
  agent?: boolean
  /** Who drives the tab while an agent works in it. */
  control?: 'agent' | 'person'
  /** What an agent made the page look like (a phone, dark mode), when it did. */
  emulation?: string
}

/** What the person picked on a page to comment on, in the page's CSS pixels. */
/** alert, confirm or prompt from a page, waiting for the person. */
export interface BrowserDialog { kind: 'alert' | 'confirm' | 'prompt'; message: string; value: string; origin: string }

export interface BrowserPick {
  kind: 'element' | 'area'
  /** How an agent finds it again: role and name, a selector, its text. */
  description: string
  rect: { x: number; y: number; width: number; height: number }
  /** A PNG (base64) of that part of the page with some room around it, taken as it was picked. */
  image?: string
}

/** Who may drive the Browser panel's pages through the browser tool, and as whom. */
export type AgentBrowserAccess = 'own' | 'shared' | 'off'

export type BrowserEvent =
  | { id: string; type: 'state'; state: BrowserTabState }
  /** A page asked for a new window; the pane opens it as a tab. */
  | { id: string; type: 'open'; url: string }
  /** Ctrl+L (Cmd+L) inside the page. */
  | { id: string; type: 'focus-address' }
  /** Ctrl+F (Cmd+F) inside the page. */
  | { id: string; type: 'find' }
  | { id: string; type: 'found'; active: number; matches: number }
  /** A download started from this tab moved on. */
  | { id: string; type: 'download'; download: BrowserDownload }
  /** The page is waiting on a dialog the person answers; null once it is answered. */
  | { id: string; type: 'dialog'; dialog: BrowserDialog | null }

export interface BrowserBridge {
  /** Loads a URL in the tab, creating the tab's page the first time. */
  navigate: (id: string, url: string) => Promise<void>
  back: (id: string) => void
  forward: (id: string) => void
  reload: (id: string) => void
  stop: (id: string) => void
  /** Places the tab's page over the given window rectangle (CSS pixels), or hides it. Only one tab shows at a time. */
  show: (id: string, bounds: BrowserBounds | null) => void
  focus: (id: string) => void
  /** A picture of the page, for covering it while menus open or panels resize. */
  capture: (id: string) => Promise<string>
  openExternal: (id: string) => void
  /** Highlights matches of `text`; an empty text clears them. */
  find: (id: string, text: string, forward?: boolean, findNext?: boolean) => void
  close: (id: string) => Promise<void>
  zoom: (id: string, direction: 'in' | 'out' | 'reset') => void
  /** Pages from history for what is typed in the address bar; empty text gives recent pages. */
  suggest: (text: string) => Promise<BrowserSuggestion[]>
  /** Web servers answering on this computer's usual development ports. */
  localServers: () => Promise<LocalServer[]>
  showDownload: (downloadId: string) => void
  cancelDownload: (downloadId: string) => void
  /** Asks first; resolves true when cookies, cache, history and zoom were cleared. */
  clearData: () => Promise<boolean>
  onEvent: (listener: (event: BrowserEvent) => void) => () => void
  /** A local link was opened somewhere in Ambio and should show in the panel. */
  onOpenRequest: (listener: (url: string) => void) => () => void
  /** Nobody could show the request: send it to the default browser instead. */
  openRequestUnhandled: (url: string) => void
  /** An agent opened or used a tab; the panel adopts it and brings it on screen. */
  onAgentTab: (listener: (tab: { id: string; agent: boolean }) => void) => () => void
  /** Whether the panel took the agent's tab (false when no project is open). */
  agentTabShown: (id: string, shown: boolean) => void
  /** Take control from an agent, or hand the tab back. */
  setControl: (id: string, control: 'agent' | 'person') => void
  /** Shows the page as itself again after an agent emulated a phone or a colour scheme. */
  resetEmulation: (id: string) => void
  /** Lets the person pick an element or drag an area on the page; null when cancelled. */
  pick: (id: string) => Promise<BrowserPick | null>
  cancelPick: (id: string) => void
  /** A PNG of part of the page, base64, around what was picked. */
  /** Shows an HTML file on this computer in the panel; rejects when it is not there. */
  openPage: (file: string) => Promise<void>
  /** Answers the page's dialog; block keeps the page from showing more until it loads again. */
  answerDialog: (id: string, ok: boolean, text?: string, block?: boolean) => void
}

export const MAX_BROWSER_TABS = 12

const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0|[\w-]+\.localhost)(:\d{1,5})?(?:[/?#].*)?$/i
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}(:\d{1,5})?(?:[/?#].*)?$/
const HOST_LIKE = /^[\w-]+(?:\.[\w-]+)+(:\d{1,5})?(?:[/?#].*)?$/

/**
 * HTML files on this computer show in the panel through this scheme, one
 * address per folder (electron/browserPages.ts); never file:.
 */
export const LOCAL_PAGE_SCHEME = 'ambio-page'

export const isLocalPagePath = (file: string) => /\.html?$/i.test(file)

export function isLocalPageUrl(url: string): boolean {
  return url.toLowerCase().startsWith(`${LOCAL_PAGE_SCHEME}://`)
}

/** Whether both addresses are the same local page's folder, which keeps a local page's links and loads inside it. */
export function sameLocalPage(from: string, to: string): boolean {
  try { return isLocalPageUrl(from) && isLocalPageUrl(to) && new URL(from).host === new URL(to).host } catch { return false }
}

export function isBrowsableUrl(url: string): boolean {
  if (url === 'about:blank') return true
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch { return false }
}

/**
 * What the address bar should load for what was typed: a URL, a local dev
 * server (`localhost:5173`, or just `5173`), a host name, or else a search.
 */
export function addressToUrl(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  if (/^https?:\/\//i.test(text)) {
    try { return new URL(text).href } catch { /* fall through to search */ }
  }
  if (text === 'about:blank') return text
  if (/^\d{2,5}$/.test(text) && Number(text) <= 65535) return `http://localhost:${text}/`
  if (!/\s/.test(text)) {
    if (LOCAL_HOST.test(text) || IPV4.test(text)) return new URL(`http://${text}`).href
    if (HOST_LIKE.test(text) && !/^\d+(\.\d+)+$/.test(text)) return new URL(`https://${text}`).href
  }
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}


/**
 * Pages on this computer or the local network: dev servers, previews,
 * local admin pages. Ambio opens these in its Browser panel; other web
 * links keep going to the person's default browser.
 */
export function isLocalUrl(url: string): boolean {
  let host: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch { return false }
  if (host === 'localhost' || host === '0.0.0.0' || host === '::1') return true
  if (/\.(localhost|local|test|internal)$/.test(host)) return true
  const ip = host.split('.').map(Number)
  if (ip.length !== 4 || ip.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  return ip[0] === 127 || ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)
}

/** Web addresses in a line of terminal output, with their character offsets. Trailing punctuation stays out. */
export function webLinksIn(text: string): Array<{ url: string; start: number; end: number }> {
  const links: Array<{ url: string; start: number; end: number }> = []
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>`]+/g)) {
    let url = match[0]
    // Drop sentence punctuation and closing brackets that the URL never opened.
    while (/[.,;:!?)\]}]$/.test(url)) {
      const last = url.at(-1)!
      const open = { ')': '(', ']': '[', '}': '{' }[last]
      if (open && url.split(open).length > url.split(last).length - 1) break
      url = url.slice(0, -1)
    }
    if (!isBrowsableUrl(url)) continue
    links.push({ url, start: match.index!, end: match.index! + url.length })
  }
  return links
}
