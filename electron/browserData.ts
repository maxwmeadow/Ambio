import fs from 'node:fs'
import path from 'node:path'
import type { BrowserSuggestion } from '../src/shared/browser'

const MAX_HISTORY = 2000
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]

interface Visit { url: string; title: string; visits: number; last: number }

/** The Browser panel's history and per-site zoom, kept in one file on this computer. */
export class BrowserData {
  private history: Visit[] = []
  private zoom: Record<string, number> = {}
  private timer?: ReturnType<typeof setTimeout>
  private file: string
  private now: () => number

  constructor(file: string, now: () => number = Date.now) {
    this.file = file
    this.now = now
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { history?: unknown; zoom?: unknown }
      if (Array.isArray(saved.history)) {
        this.history = saved.history.filter((item): item is Visit => !!item && typeof item.url === 'string'
          && typeof item.title === 'string' && Number.isFinite(item.visits) && Number.isFinite(item.last)).slice(0, MAX_HISTORY)
      }
      if (saved.zoom && typeof saved.zoom === 'object') {
        for (const [host, factor] of Object.entries(saved.zoom)) if (ZOOM_STEPS.includes(factor as number)) this.zoom[host] = factor as number
      }
    } catch { /* no data yet */ }
  }

  visit(url: string, title = ''): void {
    if (!/^https?:\/\//i.test(url)) return
    const existing = this.history.find(item => item.url === url)
    if (existing) {
      existing.visits++
      existing.last = this.now()
      if (title) existing.title = title
    } else {
      this.history.unshift({ url, title, visits: 1, last: this.now() })
      if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY
    }
    this.save()
  }

  title(url: string, title: string): void {
    const existing = this.history.find(item => item.url === url)
    if (!existing || !title || existing.title === title) return
    existing.title = title
    this.save()
  }

  /** Pages matching what was typed, best first: an address that starts with it, then a title word, then anything containing it. */
  suggest(query: string, limit = 8): BrowserSuggestion[] {
    const text = query.trim().toLowerCase()
    const scored: Array<{ visit: Visit; score: number }> = []
    for (const visit of this.history) {
      const address = visit.url.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase()
      const title = visit.title.toLowerCase()
      let score = 0
      if (!text) score = 1
      else if (address.startsWith(text)) score = 100
      else if (title.split(/\W+/).some(word => word && word.startsWith(text))) score = 50
      else if (address.includes(text) || title.includes(text)) score = 20
      if (!score) continue
      const days = (this.now() - visit.last) / 86_400_000
      scored.push({ visit, score: score + Math.log2(visit.visits + 1) * 6 - Math.min(days, 60) / 3 })
    }
    scored.sort((a, b) => b.score - a.score || b.visit.last - a.visit.last)
    return scored.slice(0, limit).map(({ visit }) => ({ url: visit.url, title: visit.title }))
  }

  zoomFor(url: string): number {
    const host = hostOf(url)
    return host ? this.zoom[host] ?? 1 : 1
  }

  setZoom(url: string, factor: number): void {
    const host = hostOf(url)
    if (!host) return
    if (factor === 1) delete this.zoom[host]
    else this.zoom[host] = factor
    this.save()
  }

  clear(): void {
    this.history = []
    this.zoom = {}
    this.save()
  }

  private save() {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), 1000)
    this.timer.unref?.()
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify({ history: this.history, zoom: this.zoom }))
    } catch { /* best effort; history is a convenience */ }
  }
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host.toLowerCase() : ''
  } catch { return '' }
}

/** The next zoom step in a direction, or back to 100%. */
export function stepZoom(factor: number, direction: 'in' | 'out' | 'reset'): number {
  if (direction === 'reset') return 1
  if (direction === 'in') return ZOOM_STEPS.find(step => step > factor + 0.001) ?? ZOOM_STEPS.at(-1)!
  return [...ZOOM_STEPS].reverse().find(step => step < factor - 0.001) ?? ZOOM_STEPS[0]
}

/** A file name in `folder` that is not taken yet: `report.pdf`, then `report (1).pdf`, and so on. */
export function uniqueDownloadPath(folder: string, name: string, exists: (file: string) => boolean = fs.existsSync): string {
  const safe = path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+$/, '') || 'download'
  const extension = path.extname(safe)
  const stem = safe.slice(0, safe.length - extension.length) || 'download'
  let candidate = path.join(folder, safe)
  for (let index = 1; exists(candidate) && index < 1000; index++) candidate = path.join(folder, `${stem} (${index})${extension}`)
  return candidate
}
