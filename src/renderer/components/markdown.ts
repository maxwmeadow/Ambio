/**
 * The Markdown pipeline for documents Ambio indexed: READMEs, guides, notes.
 *
 * Documents come out of whatever repository the user opened, so a README is
 * untrusted input running inside Electron. It is parsed by remark (with GitHub
 * Flavored Markdown and Ambio's math), its HTML is parsed into elements, and
 * every element then passes an allowlist modelled on GitHub's before React
 * draws it. Nothing is ever handed to `dangerouslySetInnerHTML`: an element or
 * attribute the allowlist does not name is gone, a script with everything in
 * it, so a cloned repo cannot put code on the page.
 *
 * HTML comments are dropped: the author wrote them not to be read (Ambio's own
 * markers around its agent rules are comments). A comment inside code is text.
 */

import type { Element, ElementContent, Properties, Root, RootContent, Text } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toHtml } from 'hast-util-to-html'
import remarkEmoji from 'remark-emoji'
import type { PluggableList } from 'unified'
import { rehypeProsePlugins, remarkProsePlugins } from './markdownMath.ts'

/** The prefix GitHub gives ids from a document, so they never clash with the app's own. */
export const ID_PREFIX = 'user-content-'

/**
 * Raw HTML in a document becomes elements. remark leaves each HTML fragment as
 * a `raw` node, and a `<details>` opened in one fragment closes in another, so
 * the whole tree is written out and read back as one piece of HTML: the parser
 * then nests the Markdown between the tags inside them, as GitHub does.
 */
export function rehypeDocumentHtml() {
  return (tree: Root) => {
    if (!containsRaw(tree)) return
    const reparsed = fromHtml(toHtml(tree, { allowDangerousHtml: true }), { fragment: true })
    tree.children = reparsed.children
  }
}

function containsRaw(node: Root | RootContent): boolean {
  if (node.type === 'raw') return true
  return 'children' in node && (node.children as RootContent[]).some(containsRaw)
}

/** Elements a document may draw; anything else keeps only its contents. */
const ALLOWED: Record<string, readonly string[]> = {
  a: ['href', 'title', 'id', 'name', 'ariaDescribedBy', 'ariaLabel', 'dataFootnoteRef', 'dataFootnoteBackref'],
  abbr: ['title'], b: [], bdi: [], bdo: ['dir'], blockquote: ['cite'], br: [], caption: [], center: [], cite: [],
  code: ['className'], dd: [], del: [], details: ['open'], dfn: [], div: ['align'], dl: [], dt: [], em: [],
  figcaption: [], figure: [], h1: ['align', 'id'], h2: ['align', 'id'], h3: ['align', 'id'], h4: ['align', 'id'],
  h5: ['align', 'id'], h6: ['align', 'id'], hr: [], i: [], img: ['src', 'alt', 'title', 'width', 'height', 'align'],
  input: ['type', 'checked', 'disabled'], ins: [], kbd: [], li: ['id', 'className'], mark: [],
  ol: ['start', 'reversed', 'type', 'className'], p: ['align'], picture: [], pre: [], q: ['cite'], rp: [], rt: [],
  ruby: [], s: [], samp: [], section: ['dataFootnotes', 'className'], small: [], source: ['src', 'srcSet', 'media', 'type'],
  span: ['className'], strike: [], strong: [], sub: [], summary: [], sup: [], table: ['align'], tbody: [],
  td: ['align', 'colSpan', 'rowSpan'], tfoot: [], th: ['align', 'colSpan', 'rowSpan', 'scope'], thead: [], tr: [],
  tt: [], u: [], ul: ['className'], var: [], video: ['src', 'poster', 'controls', 'muted', 'loop', 'width', 'height', 'title'],
}

/** Elements dropped with everything inside them: their contents are not prose. */
const DROPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed', 'frame', 'frameset',
  'textarea', 'select', 'option', 'button', 'form', 'math', 'svg', 'canvas', 'audio', 'link', 'meta', 'base', 'head', 'title'])

/** Classes a document keeps: code languages and the markers GFM sets for footnotes and task lists. */
const ALLOWED_CLASS = /^(language-[\w+#.-]+|math-(inline|display)|footnotes|sr-only|task-list-item|contains-task-list|data-footnote-backref)$/

function cleanProperties(tagName: string, properties: Properties): Properties {
  const allowed = ALLOWED[tagName] ?? []
  const out: Properties = {}
  for (const key of allowed) {
    const value = properties[key]
    if (value === undefined || value === null) continue
    if (key === 'className') {
      const classes = (Array.isArray(value) ? value : String(value).split(/\s+/)).map(String).filter(name => ALLOWED_CLASS.test(name))
      if (classes.length) out.className = classes
    } else if (key === 'id' || key === 'name') {
      const id = String(value)
      out.id = id.startsWith(ID_PREFIX) ? id : ID_PREFIX + id
    } else if (key === 'type' && tagName === 'input') {
      if (value !== 'checkbox') return {}
      out.type = 'checkbox'
    } else out[key] = value
  }
  if (tagName === 'input') out.disabled = true
  return out
}

function cleanChildren(children: ElementContent[]): ElementContent[] {
  const out: ElementContent[] = []
  for (const child of children) {
    if (child.type === 'text') { out.push(child); continue }
    if (child.type !== 'element') continue
    const tagName = child.tagName.toLowerCase()
    if (DROPPED.has(tagName)) continue
    if (tagName === 'input' && child.properties?.type !== 'checkbox') continue
    const inner = cleanChildren(child.children)
    if (!(tagName in ALLOWED)) { out.push(...inner); continue }
    out.push({ type: 'element', tagName: tagName === 'center' ? 'div' : tagName,
      properties: tagName === 'center' ? { align: 'center' } : cleanProperties(tagName, child.properties ?? {}), children: inner })
  }
  return out
}

/** Keeps only what ALLOWED names: no scripts, handlers, styles or frames. */
export function rehypeDocumentSanitize() {
  return (tree: Root) => {
    tree.children = cleanChildren(tree.children.filter((node): node is ElementContent => node.type === 'element' || node.type === 'text'))
  }
}

/** Heading text as GitHub turns it into an anchor: lower case, punctuation gone, spaces as dashes. */
export function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
}

export function textContent(node: ElementContent | Root): string {
  if (node.type === 'text') return node.value
  return 'children' in node ? (node.children as ElementContent[]).map(textContent).join('') : ''
}

function walk(node: Root | Element, visit: (element: Element, parent: Root | Element) => void) {
  for (const child of node.children) {
    if (child.type !== 'element') continue
    visit(child, node)
    walk(child, visit)
  }
}

/** Every heading gets the id GitHub would give it, so `#section` links land. */
export function rehypeHeadingIds() {
  return (tree: Root) => {
    const seen = new Map<string, number>()
    walk(tree, element => {
      if (!/^h[1-6]$/.test(element.tagName) || element.properties.id) return
      const base = headingSlug(textContent(element))
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      element.properties.id = ID_PREFIX + (count ? `${base}-${count}` : base)
    })
  }
}

export const ALERT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type AlertKind = typeof ALERT_KINDS[number]

/**
 * GitHub's alerts: a quote whose first line is `[!NOTE]` (or TIP, IMPORTANT,
 * WARNING, CAUTION) becomes a callout with that title.
 */
export function rehypeAlerts() {
  return (tree: Root) => {
    walk(tree, element => {
      if (element.tagName !== 'blockquote') return
      const first = element.children.find((child): child is Element => child.type === 'element')
      if (!first || first.tagName !== 'p') return
      const lead = first.children[0]
      if (!lead || lead.type !== 'text') return
      const marker = /^\s*\[!(note|tip|important|warning|caution)\][ \t]*(\r?\n|$)/i.exec(lead.value)
      if (!marker) return
      const kind = marker[1].toLowerCase() as AlertKind
      const rest = lead.value.slice(marker[0].length)
      if (rest) (lead as Text).value = rest
      else first.children.shift()
      if (first.children[0]?.type === 'element' && first.children[0].tagName === 'br') first.children.shift()
      if (!first.children.some(child => child.type !== 'text' || child.value.trim())) element.children.splice(element.children.indexOf(first), 1)
      element.properties.dataAlert = kind
    })
  }
}

/** `:rocket:` shortcodes become emoji, as on GitHub; emoticons like `:-)` stay as written. */
export const documentRemarkPlugins: PluggableList = [...remarkProsePlugins, [remarkEmoji, { emoticon: false }]]
export const documentRehypePlugins: PluggableList = [
  rehypeDocumentHtml, rehypeDocumentSanitize, rehypeHeadingIds, rehypeAlerts, ...rehypeProsePlugins,
]

/** A file a document points at, by its place in the project and on disk. */
export interface DocumentTarget {
  relPath: string
  absolute: string
  /** What follows `#`, decoded: a heading, or GitHub's `L10-L20` lines. */
  fragment: string
}

/**
 * Where a link or image a document names lives, or null when it is not a file
 * in the project: a URL, an absolute path, or a path that climbs out of the
 * project. Relative paths resolve from the document's folder; a leading slash
 * means the project root, as on GitHub. A bare `#fragment` is not a file.
 */
export function documentTarget(rootPath: string, documentRelPath: string, href: string): DocumentTarget | null {
  let target = href.trim()
  const hash = target.indexOf('#')
  let fragment = hash >= 0 ? target.slice(hash + 1) : ''
  target = (hash >= 0 ? target.slice(0, hash) : target).replace(/\?.*$/, '')
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null
  try {
    target = decodeURIComponent(target)
    fragment = decodeURIComponent(fragment)
  } catch { return null }
  target = target.replace(/\\/g, '/')
  const resolved = target.startsWith('/') ? [] : documentRelPath.replace(/\\/g, '/').split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!resolved.length) return null
      resolved.pop()
    } else resolved.push(part)
  }
  if (!resolved.length) return null
  const relPath = resolved.join('/')
  return { relPath, absolute: `${rootPath.replace(/[\\/]+$/, '')}/${relPath}`, fragment }
}

/** GitHub's line anchors, `L12` or `L12-L20`, as lines. */
export function lineFragment(fragment: string): { line: number; endLine?: number } | null {
  const match = /^L(\d+)(?:-L?(\d+))?$/i.exec(fragment)
  if (!match) return null
  const line = Number(match[1])
  const endLine = match[2] ? Number(match[2]) : undefined
  return line > 0 ? { line, endLine: endLine && endLine > line ? endLine : undefined } : null
}

/** Only web and mail links leave Ambio; anything else a document links is a file or an anchor. */
export function isWebHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href.trim())
}

const VIDEO = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv'])
export function isVideoFile(path: string): boolean {
  return VIDEO.has(path.split(/[?#]/)[0].split('.').pop()?.toLowerCase() ?? '')
}
