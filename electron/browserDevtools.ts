import type { WebContents } from 'electron'

// The DevTools protocol under a page an agent uses: its network requests, evaluating script, emulating a phone or a
// colour scheme, and pictures of the emulated viewport. Attached on first use.

export interface NetworkEntry { method: string; url: string; type: string; status?: number; failed?: string; done: boolean }

const DEVICES: Record<string, { width: number; height: number; mobile: boolean; label: string }> = {
  phone: { width: 390, height: 844, mobile: true, label: 'Phone' },
  tablet: { width: 820, height: 1180, mobile: true, label: 'Tablet' },
}

export class PageDevtools {
  network: NetworkEntry[] = []
  /** What the page is made to look like, for the panel's badge; empty when it is itself. */
  label = ''
  private byId = new Map<string, NetworkEntry>()
  private attached = false
  private device = ''
  private scheme = ''
  /** The page's colour scheme before an agent first changed it. */
  private ownScheme = ''
  private readonly contents: WebContents
  private readonly changed: () => void
  private readonly fit: () => { width: number; height: number }

  constructor(contents: WebContents, changed: () => void, fit: () => { width: number; height: number }) {
    this.contents = contents; this.changed = changed; this.fit = fit
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) { this.network = []; this.byId.clear() }
    })
    contents.debugger.on('detach', () => { this.attached = false })
    contents.debugger.on('message', (_event, method, params) => this.message(method, params))
  }

  private async attach() {
    if (this.attached) return
    // The protocol does not answer for a page that has never loaded anything.
    if (!this.contents.getURL()) await this.contents.loadURL('about:blank').catch(() => {})
    const debug = this.contents.debugger
    if (!debug.isAttached()) {
      try { debug.attach('1.3') } catch { throw new Error('The page\'s developer tools are using it. Close them (F12) and try again.') }
    }
    this.attached = true
    await debug.sendCommand('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 })
  }

  private message(method: string, params: any) {
    if (method === 'Network.requestWillBeSent') {
      const entry: NetworkEntry = { method: params.request.method, url: String(params.request.url).slice(0, 300), type: params.type ?? 'Other', done: false }
      this.byId.set(params.requestId, entry)
      this.network.push(entry)
      if (this.network.length > 150) this.network.shift()
    } else if (method === 'Network.responseReceived') {
      const entry = this.byId.get(params.requestId)
      if (entry) entry.status = params.response.status
    } else if (method === 'Network.loadingFinished') {
      const entry = this.byId.get(params.requestId)
      if (entry) entry.done = true
    } else if (method === 'Network.loadingFailed') {
      const entry = this.byId.get(params.requestId)
      if (entry) { entry.done = true; entry.failed = params.canceled ? 'cancelled' : String(params.errorText ?? 'failed') }
    }
  }

  async send(method: string, params?: Record<string, unknown>): Promise<any> {
    await this.attach()
    return this.contents.debugger.sendCommand(method, params)
  }

  /** Begins watching, so requests and dialogs from the next action are seen. */
  async ready() { await this.attach() }

  async evaluate(expression: string): Promise<string> {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true, timeout: 10_000 })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails
      return `Error: ${detail.exception?.description ?? detail.text ?? 'the script failed'}`.slice(0, 4000)
    }
    const value = result.result
    if (value.type === 'undefined') return 'undefined'
    if ('value' in value) return typeof value.value === 'string' ? value.value : JSON.stringify(value.value, null, 1)
    return value.description ?? value.type
  }

  /**
   * phone, tablet or desktop, and dark, light or system, in any order, or
   * WIDTHxHEIGHT. The emulated page is scaled to fit the panel.
   */
  async emulate(spec: string) {
    const words = spec.toLowerCase().split(/[\s,]+/).filter(Boolean)
    if (!words.length) throw new Error('emulate needs text: phone, tablet, desktop, a size like 1280x800, and dark, light or system.')
    for (const word of words) {
      const size = /^(\d{3,4})x(\d{3,4})$/.exec(word)
      if (DEVICES[word] || size || word === 'desktop') this.device = word
      else if (['dark', 'light', 'system'].includes(word)) this.scheme = word === 'system' ? '' : word
      else throw new Error(`Unknown emulate word "${word}". Use phone, tablet, desktop, WIDTHxHEIGHT, dark, light or system.`)
    }
    await this.apply()
  }

  /** Back to the page as the panel shows it. */
  async reset() {
    this.device = ''; this.scheme = ''
    if (this.attached) await this.apply()
    else { this.label = ''; this.changed() }
  }

  /** Called when the panel changes size, so an emulated page keeps fitting. */
  async refit() { if (this.device && this.device !== 'desktop' && this.attached) await this.apply() }

  private async apply() {
    const size = /^(\d{3,4})x(\d{3,4})$/.exec(this.device)
    const device = DEVICES[this.device] ?? (size ? { width: Number(size[1]), height: Number(size[2]), mobile: false, label: `${size[1]}×${size[2]}` } : undefined)
    if (device) {
      const room = this.fit()
      const scale = room.width && room.height ? Math.min(1, room.width / device.width, room.height / device.height) : 1
      await this.send('Emulation.setDeviceMetricsOverride', { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile, scale })
      await this.send('Emulation.setTouchEmulationEnabled', { enabled: device.mobile })
    } else {
      await this.send('Emulation.clearDeviceMetricsOverride')
      await this.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    }
    // Once overridden, lifting the override (or detaching) leaves the system's
    // scheme rather than the one the page had, so that one is put back by name.
    if (this.scheme && !this.ownScheme) this.ownScheme = await this.evaluate('matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"').catch(() => '')
    const scheme = this.scheme || this.ownScheme
    await this.send('Emulation.setEmulatedMedia', { media: '', features: scheme ? [{ name: 'prefers-color-scheme', value: scheme }] : [] })
    const parts = [device ? `${device.label} ${device.width}×${device.height}` : '', this.scheme ? `${this.scheme[0].toUpperCase()}${this.scheme.slice(1)}` : '']
    this.label = parts.filter(Boolean).join(', ').replace(/^(\d+×\d+) \1/, '$1')
    this.changed()
  }

  /** A PNG of the viewport as the page sees it, emulation included. */
  async screenshot(): Promise<Buffer> {
    const result = await this.send('Page.captureScreenshot', { format: 'png' })
    return Buffer.from(result.data, 'base64')
  }

  /** Gives a file input files to upload, by a marker the reader put on it. */
  async upload(marker: string, files: string[]) {
    const { root } = await this.send('DOM.getDocument', { depth: 0 })
    const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-ambio-upload="${marker}"]` })
    if (!nodeId) throw new Error('The file field is gone. Read the page again.')
    await this.send('DOM.setFileInputFiles', { nodeId, files })
  }

  detach() {
    if (this.attached && !this.contents.isDestroyed()) try { this.contents.debugger.detach() } catch { /* gone */ }
    this.attached = false
  }
}

export function networkText(entries: NetworkEntry[], limit: number): string {
  if (!entries.length) return 'No requests since the page loaded (requests are seen from the first browser call on this tab).'
  const failed = entries.filter(entry => entry.failed || (entry.status ?? 0) >= 400)
  const line = (entry: NetworkEntry) => `${entry.method} ${entry.failed ? `failed (${entry.failed})` : entry.status ?? (entry.done ? 'done' : 'pending')} ${entry.type.toLowerCase()} ${entry.url}`
  const text = `${entries.length} requests, ${failed.length} failed or 4xx/5xx.\n${failed.length ? `\nFailed:\n${failed.map(line).join('\n')}\n` : ''}\nAll:\n${entries.map(line).join('\n')}`
  return text.length > limit ? `${text.slice(0, limit)}\n[More requests than fit; failed ones are listed first.]` : text
}
