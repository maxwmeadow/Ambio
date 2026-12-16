import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { LOCAL_PAGE_SCHEME, isLocalPagePath } from '../src/shared/browser.ts'

/**
 * HTML files on this computer (an agent's chart or mockup) shown in the
 * Browser panel. Each page's folder gets an address of its own,
 * ambio-page://<random>/, so a page can load the scripts, styles and data
 * beside it and nothing outside that folder. Only the panel's profiles serve
 * the scheme (BrowserTabs); Ambio's own window never sees it. Addresses last
 * until Ambio quits.
 */

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  txt: 'text/plain', csv: 'text/csv', md: 'text/plain', wasm: 'application/wasm', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', xml: 'application/xml', map: 'application/json',
}

const page = (status: number, message: string) => new Response(
  `<!doctype html><meta charset="utf-8"><title>${message}</title><body style="font:14px system-ui;padding:24px">${message}</body>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })

export class BrowserPages {
  private folders = new Map<string, string>()
  private tokens = new Map<string, string>()

  /** The address that shows this HTML file, or an error saying why not. */
  address(file: string): string {
    const absolute = path.resolve(file)
    if (!isLocalPagePath(absolute)) throw new Error('Only .html files open in the browser.')
    let real: string
    try {
      real = fs.realpathSync(absolute)
      if (!fs.statSync(real).isFile()) throw new Error()
    } catch { throw new Error(`${path.basename(absolute)} is not on this computer.`) }
    const folder = path.dirname(real)
    let token = this.tokens.get(folder)
    if (!token) {
      token = randomBytes(12).toString('hex')
      this.tokens.set(folder, token)
      this.folders.set(token, folder)
    }
    return `${LOCAL_PAGE_SCHEME}://${token}/${path.basename(real).split('/').map(encodeURIComponent).join('/')}`
  }

  /**
   * The answer to one request: a file inside its page's folder, never above
   * it. BrowserTabs lets only the page itself ask (webRequest).
   */
  respond(url: string): Response {
    let parsed: URL
    try { parsed = new URL(url) } catch { return page(400, 'Not a page address.') }
    const folder = this.folders.get(parsed.hostname)
    if (!folder) return page(404, 'This page was opened before Ambio last started. Open it again from the reply.')
    let relative: string
    try { relative = decodeURIComponent(parsed.pathname).replace(/^\/+/, '') } catch { return page(400, 'Not a page address.') }
    const target = path.resolve(folder, relative || 'index.html')
    const inside = (candidate: string) => {
      const rel = path.relative(folder, candidate)
      return !rel.startsWith('..') && !path.isAbsolute(rel)
    }
    if (!inside(target)) return page(403, 'Only files beside the page are shown.')
    let file = target
    try {
      file = fs.realpathSync(target)
      if (!inside(file)) return page(403, 'Only files beside the page are shown.')
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
      if (!fs.statSync(file).isFile()) return page(404, 'Not found.')
    } catch { return page(404, `${path.basename(target)} is not there.`) }
    const type = TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream'
    return new Response(fs.readFileSync(file), {
      status: 200,
      headers: { 'Content-Type': type.startsWith('text/') || type.endsWith('json') || type.endsWith('javascript') ? `${type}; charset=utf-8` : type, 'Cache-Control': 'no-store' },
    })
  }
}
