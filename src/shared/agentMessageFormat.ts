/**
 * Agent replies are Markdown, rendered by react-markdown (never as HTML). What
 * is here repairs the patterns agents get wrong and turns project paths into
 * something a person can read and click.
 */

import { adjacentLines, codeReferenceFromAmbioHref, codeReferenceFromHref, codeReferenceFromText, codeReferenceHref } from './codeReference.ts'
import { parseSymbolCandidate, symbolHref } from './symbolReference.ts'
import { isImagePath, isVideoPath } from './attachments.ts'

/**
 * Text as the agent meant it.
 *
 * - A backspace or form feed never belongs in a reply: it is a "\b" or "\f"
 *   the agent wrote meaning the letter (`\backend`), decoded by JSON into a
 *   control character. The letter is put back.
 * - A code fence written with one or two backticks (`` `python ``) is made a
 *   real fence when it has a closing line.
 * - The project's own folder is dropped from absolute paths in the text, so
 *   `C:\Users\me\shop\src\a.ts` reads `src\a.ts`. Link targets keep theirs.
 */
/**
 * A numbered list an agent wrote on one line ("Fix: 1. Add a flag. 2. Guard
 * it. 3. Use a ref.") is put on lines of its own, so Markdown draws a list.
 * Only a run counting up from 1 with at least two items is split; "1.5s" or a
 * lone "step 2." stay as written.
 */
export function splitInlineNumberedLists(text: string): string {
  return text.split('\n').map(line => {
    const starts: number[] = []
    let from = 0
    for (let n = 1; ; n++) {
      const item = new RegExp(`(^|[\\s:])${n}\\.\\s+(?=\\S)`, 'g')
      item.lastIndex = from
      const found = item.exec(line)
      if (!found) break
      starts.push(found.index + found[1].length)
      from = starts.at(-1)! + String(n).length + 1
    }
    if (starts.length < 2) return line
    const parts = [line.slice(0, starts[0]).trimEnd(), ...starts.map((start, i) => line.slice(start, starts[i + 1]).trim())]
    return parts.filter(Boolean).join('\n')
  }).join('\n')
}

/**
 * Escape a single right-flanking asterisk (like `A*` or `Neighbor*`) when it
 * sits inside an open `**...**` span that has a matching closing `**` ahead
 * and no open single `*` on the stack, so CommonMark keeps the bold span
 * intact instead of turning `**Move A* onto Burst/Jobs**` into italics.
 */
function escapeUnpairedInnerAsterisks(text: string): string {
  const out: string[] = []
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length) {
    const fence = /^(\s*)(`{3,}|~{3,})/.exec(lines[i])
    if (fence) {
      const marker = fence[2][0]
      const minLen = fence[2].length
      const closeRe = new RegExp(`^\\s*${marker}{${minLen},}\\s*$`)
      out.push(lines[i++])
      while (i < lines.length) {
        out.push(lines[i])
        if (closeRe.test(lines[i++])) break
      }
      continue
    }
    const paraLines: string[] = []
    while (i < lines.length && lines[i].trim() !== '' && !/^\s*(`{3,}|~{3,})/.test(lines[i])) {
      paraLines.push(lines[i++])
    }
    if (paraLines.length) out.push(escapeParagraphAsterisks(paraLines.join('\n')))
    while (i < lines.length && lines[i].trim() === '') {
      out.push(lines[i++])
    }
  }
  return out.join('\n')
}

function escapeParagraphAsterisks(paragraph: string): string {
  type StarRun = { index: number; len: number; leftFlanking: boolean; rightFlanking: boolean }
  const runs: StarRun[] = []
  let i = 0
  while (i < paragraph.length) {
    const ch = paragraph[i]
    if (ch === '\\') { i += 2; continue }
    if (ch === '`') {
      let ticks = 0
      while (i + ticks < paragraph.length && paragraph[i + ticks] === '`') ticks++
      let j = i + ticks
      let closed = false
      while (j < paragraph.length) {
        if (paragraph[j] === '`') {
          let closeTicks = 0
          while (j + closeTicks < paragraph.length && paragraph[j + closeTicks] === '`') closeTicks++
          if (closeTicks === ticks) { i = j + closeTicks; closed = true; break }
          j += closeTicks
        } else {
          j++
        }
      }
      if (closed) continue
      i += ticks
      continue
    }
    if (ch === '$') {
      if (paragraph[i + 1] === '$') {
        const close = paragraph.indexOf('$$', i + 2)
        if (close >= 0) { i = close + 2; continue }
      } else {
        const next = paragraph[i + 1]
        if (next && !/\s/.test(next) && next !== '$') {
          let j = i + 1
          let found = -1
          while (j < paragraph.length && paragraph[j] !== '\n') {
            if (paragraph[j] === '\\') { j += 2; continue }
            if (paragraph[j] === '$') {
              const prev = paragraph[j - 1]
              const after = paragraph[j + 1] ?? ''
              const afterOk = !after || (!/[\p{L}\p{N}_]/u.test(after) && after !== '{' && after !== '$' && !(after === '.' && /\d/.test(paragraph[j + 2] ?? '')))
              if (prev && !/\s/.test(prev) && afterOk) { found = j; break }
            }
            j++
          }
          if (found > i + 1) { i = found + 1; continue }
        }
      }
      i++
      continue
    }
    if (ch === '*') {
      let len = 0
      while (i + len < paragraph.length && paragraph[i + len] === '*') len++
      const before = i > 0 ? paragraph[i - 1] : ''
      const after = i + len < paragraph.length ? paragraph[i + len] : ''
      const beforeSpace = !before || /\s/.test(before)
      const afterSpace = !after || /\s/.test(after)
      const beforePunct = !beforeSpace && /[\p{P}\p{S}]/u.test(before)
      const afterPunct = !afterSpace && /[\p{P}\p{S}]/u.test(after)
      const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct)
      const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct)
      runs.push({ index: i, len, leftFlanking, rightFlanking })
      i += len
      continue
    }
    i++
  }

  if (runs.length < 3) return paragraph
  const escapeIndices = new Set<number>()
  const stack: Array<1 | 2> = []
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]
    if (run.len === 1 && !run.leftFlanking && run.rightFlanking) {
      if (stack.includes(2) && !stack.includes(1) && runs.slice(r + 1).some(later => later.len >= 2 && later.rightFlanking)) {
        escapeIndices.add(run.index)
        continue
      }
    }
    let remaining = run.len
    if (run.rightFlanking && stack.length) {
      while (remaining > 0 && stack.length) {
        const top = stack[stack.length - 1]
        if (remaining >= top) {
          stack.pop()
          remaining -= top
        } else if (top === 2 && remaining === 1) {
          stack[stack.length - 1] = 1
          remaining = 0
        } else {
          break
        }
      }
    }
    if (remaining > 0 && run.leftFlanking) {
      while (remaining >= 2) { stack.push(2); remaining -= 2 }
      if (remaining === 1) stack.push(1)
    }
  }

  if (!escapeIndices.size) return paragraph
  let result = ''
  let last = 0
  for (const idx of escapeIndices) {
    result += `${paragraph.slice(last, idx)}\\*`
    last = idx + 1
  }
  return result + paragraph.slice(last)
}

/**
 * Code, which is shown as written, or a link or image up to the end of its
 * target: one in <>, a file name that may hold spaces and paired parentheses,
 * or anything else without a space.
 */
const CODE_OR_IMAGE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?)??(?:\n[ \t]*\1[`~]*(?=\s|$)|$)|(?<!`)(`+)(?!`)[\s\S]*?[^`]\2(?!`)|((?:!\[(?:[^\]\\]|\\.){0,1000}|\[(?:[^[\]\\]|\\.){0,1000})\]\(\s*)(<[^>\n]*>|(?:[^\n<>()]|\([^\n<>()]{0,300}\)){1,1000}?\.\w{1,5}(?=\s*(?:\s(?:"[^"\n]*"|'[^'\n]*')\s*)?\))|[^\s)]+)/g

/**
 * Paths in links and images as Markdown can read them. A backslash before punctuation is an
 * escape to it (C:\Users\me\.codex loses one) and the others are
 * percent-encoded, so Windows paths get forward slashes. A target with a space
 * is no link at all unless it is in <>, so a file named that way is put there.
 */
export function repairImagePaths(text: string): string {
  if (!text.includes('](')) return text
  return text.replace(CODE_OR_IMAGE, (whole, _fence, _ticks, opening?: string, target?: string) => {
    if (!opening || !target) return whole
    let path = target.replace(/^<|>$/g, '')
    if (/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(path)) return whole
    // Not a name with only Markdown's own escapes (my\_chart.png).
    if (/\\[a-z0-9.]/i.test(path)) path = path.replace(/\\+(?![()<>])/g, '/')
    const bracketed = target.startsWith('<') || /\s/.test(path) && (isImagePath(path) || isVideoPath(path) || isHtmlPath(path) || !opening.startsWith('!') && /^(?:file:|[a-z]:[\\/]|\/).*\.\w{1,5}$/i.test(path))
    return opening + (bracketed ? `<${path}>` : path)
  })
}

export function normalizeAgentText(text: string, projectRoot?: string): string {
  let result = text.replace(/\u0008/g, 'b').replace(/\u000c/g, 'f').replace(/\r\n/g, '\n')

  const lines = result.split('\n')
  const shortFence = /^(\s*)`{1,2}([\w+#.-]*)\s*$/
  for (let i = 0; i < lines.length; i++) {
    const open = shortFence.exec(lines[i])
    if (!open) continue
    const close = lines.findIndex((line, j) => j > i && /^\s*`{1,2}\s*$/.test(line))
    if (close < 0) continue
    lines[i] = `${open[1]}\`\`\`${open[2]}`
    lines[close] = `${open[1]}\`\`\``
    i = close
  }
  result = lines.join('\n')

  if (projectRoot) {
    const root = projectRoot.replace(/[\\/]+$/, '')
    const pattern = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\|\//g, '[\\\\/]')
    // Not inside a file:// link target, where the full path is the address.
    result = result.replace(new RegExp(`(?<!file:\\/\\/\\/?)${pattern}[\\\\/]`, 'gi'), '')
  }
  return escapeUnpairedInnerAsterisks(repairImagePaths(result))
}

/** C:/x or C:\x: a path, though it reads like an address whose scheme is "c:". */
const WINDOWS_PATH = /^[a-z]:[\\/]/i

export interface FileLinkTarget {
  /** The path inside the project, with forward slashes; absent when outside it. */
  relPath?: string
  absolute: string
  /** "50" or "50-67", from a #L50 or #L50-L67 anchor. */
  lines?: string
}

/**
 * The file a link points at: a file:// address, an absolute path, or a path
 * inside the project, which is what is left of one normalizeAgentText took the
 * project's folder off. A web address, any other scheme and a place in the
 * page (#top) are no file.
 */
export function fileLinkTarget(href: string | undefined, projectRoot?: string): FileLinkTarget | null {
  const written = href?.trim()
  if (!written || /^[#?]/.test(written)) return null
  const isFile = /^file:/i.test(written)
  if (!isFile && !WINDOWS_PATH.test(written) && /^[a-z][a-z0-9+.-]*:/i.test(written)) return null
  let [, address, anchor = ''] = /^([^#]*)(?:#(.*))?$/s.exec(written)!
  // A file may have # in its name; what follows it then ends like a file does.
  if (/\.\w{1,5}$/.test(anchor)) { address = written; anchor = '' }
  let path: string
  try { path = decodeURIComponent(address.replace(/^file:\/*/i, '')).replace(/\\/g, '/') } catch { return null }
  const root = projectRoot?.replace(/\\/g, '/').replace(/\/+$/, '')
  if (isFile) {
    // file:///C:/x -> C:/x on Windows; file:///home/x -> /home/x elsewhere.
    if (!WINDOWS_PATH.test(path)) path = `/${path}`
  } else {
    // src/a.ts:12 and src/a.ts:12-20 name lines too.
    const at = /^(.*[^:]):(\d+)(?:-(\d+))?$/s.exec(path)
    if (at) { path = at[1]; anchor = `L${at[2]}${at[3] ? `-L${at[3]}` : ''}` }
    // From a project on a Windows drive, /src/a.ts starts at the project.
    const absolute = WINDOWS_PATH.test(path) || path.startsWith('/') && !WINDOWS_PATH.test(root ?? '')
    if (!absolute) {
      if (!root) return null
      path = `${root}/${path.replace(/^(?:\.?\/)+/, '')}`
    }
  }
  const range = /^L(\d+)(?:-L?(\d+))?$/i.exec(anchor)
  const lines = range ? (range[2] ? `${range[1]}-${range[2]}` : range[1]) : undefined
  const target: FileLinkTarget = { absolute: path, ...(lines ? { lines } : {}) }
  if (root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) target.relPath = path.slice(root.length + 1)
  return target
}

/** Where an image in a reply is: a file on this computer, or an address on the web. */
export type MessageImageSource = { kind: 'file'; path: string } | { kind: 'web'; url: string }

/**
 * The file or address an agent named with ![caption](destination). A file is
 * named by a file:// link, an absolute path, or a path inside the project (the
 * reply has already had the project's own folder taken off its paths). Any
 * other scheme names nothing.
 */
function messageEmbedSource(src: string | undefined, projectRoot?: string): MessageImageSource | null {
  const written = src?.trim()
  if (!written) return null
  if (/^https?:\/\//i.test(written)) return { kind: 'web', url: written }
  let path: string
  if (/^file:/i.test(written)) {
    const target = fileLinkTarget(written)
    if (!target) return null
    path = target.absolute
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(written) && !/^[a-z]:[\\/]/i.test(written)) return null
    try { path = decodeURIComponent(written) } catch { path = written }
    path = path.replace(/\\/g, '/')
    if (!/^[a-z]:\//i.test(path) && !path.startsWith('/')) {
      if (!projectRoot) return null
      path = `${projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')}/${path.replace(/^(\.\/)+/, '')}`
    }
  }
  return { kind: 'file', path }
}

/** The image an agent linked with ![caption](destination); only image files are shown. */
export function messageImageSource(src: string | undefined, projectRoot?: string): MessageImageSource | null {
  const source = messageEmbedSource(src, projectRoot)
  return source?.kind === 'file' && !isImagePath(source.path) ? null : source
}

/** Whether a path names an HTML file, which opens in the Browser panel. */
export const isHtmlPath = (path: string) => /\.html?$/i.test(path)

/** An image or a video an agent linked in its reply, as the desktop shows them. */
export type MessageMediaSource = MessageImageSource & { media: 'image' | 'video' | 'page' }

/**
 * What an agent linked with ![caption](destination): an image, a video
 * (MP4, WebM or MOV) the desktop plays, or an HTML file it opens in the
 * Browser panel. A web address is a video when its
 * path ends like one, and an image otherwise.
 */
export function messageMediaSource(src: string | undefined, projectRoot?: string): MessageMediaSource | null {
  const source = messageEmbedSource(src, projectRoot)
  if (!source) return null
  const named = source.kind === 'file' ? source.path : (() => { try { return new URL(source.url).pathname } catch { return '' } })()
  if (isVideoPath(named)) return { ...source, media: 'video' }
  // An HTML file (a chart or mockup) opens in the Browser panel.
  if (source.kind === 'file' && isHtmlPath(named)) return { ...source, media: 'page' }
  return source.kind === 'web' || isImagePath(named) ? { ...source, media: 'image' } : null
}

/** What stands in for an image whose target names nothing that can be shown. */
export function unshownImageText(caption: string, src?: string): string {
  const name = src && !/^data:/i.test(src) ? src.split(/[?#]/)[0].split(/[\\/]/).pop() ?? '' : ''
  const what = caption && name ? `${caption} (${name})` : caption || name
  return what ? `Image not shown: ${what}` : 'An image could not be shown.'
}

/** The scheme the desktop serves a local video through, so the player can seek it. */
export const LOCAL_MEDIA_SCHEME = 'ambio-media'

/** The address a local video is played from: its path, whole, as one part. */
export const localMediaUrl = (path: string) => `${LOCAL_MEDIA_SCHEME}://file/${encodeURIComponent(path)}`

/** The path a local media address names, or null when it names none. */
export function localMediaPath(url: string): string | null {
  const match = new RegExp(`^${LOCAL_MEDIA_SCHEME}://file/([^/?#]+)$`, 'i').exec(url)
  if (!match) return null
  try { return decodeURIComponent(match[1]) } catch { return null }
}

/** The image files a reply shows, in order. */
export function replyImagePaths(text: string, projectRoot?: string): string[] {
  return [...repairImagePaths(text).matchAll(CODE_OR_IMAGE)].flatMap(([, , , opening, target]) => {
    const source = opening?.startsWith('!') && target ? messageImageSource(target.replace(/^<|>$/g, ''), projectRoot) : null
    return source?.kind === 'file' ? [source.path] : []
  })
}

/**
 * What an agent Ambio runs is told about images, once per session: Ambio shows
 * what messageImageSource reads, and no agent knows that on its own.
 */
export const IMAGE_INSTRUCTION = 'Ambio shows images and videos in your replies. When the person asks to see something, or a picture would explain it better than text (a chart, diagram, mockup or screenshot), save it as a PNG, JPG, GIF, WebP or SVG file and put it in your reply as ![short caption](path), with a path relative to the project or an absolute one, written with forward slashes (C:/shots/a.png). A screen recording goes the same way, as an MP4 or WebM file; it plays on the computer but not in the phone app, so also say in a sentence what it shows. An interactive page (an HTML file, with its scripts and styles in the same folder) goes the same way and opens in the Browser panel in Ambio.'

/**
 * Images an agent made but did not link (Codex's own image generation), as
 * Markdown to end its reply with. Forward slashes, since a backslash before
 * punctuation (C:\Users\me\.codex) would read as an escape.
 */
export function generatedImageMarkdown(images: ReadonlyArray<{ path: string; caption?: string }>): string {
  return images.map(({ path, caption }) => {
    const alt = (caption ?? '').replace(/\s+/g, ' ').replace(/[[\]\\]/g, '').trim().slice(0, 160)
    return `![${alt}](<${path.replace(/\\/g, '/').replace(/[<>]/g, encodeURIComponent)}>)`
  }).join('\n\n')
}

type MarkdownNode = { type: string; value?: string; url?: string; children?: MarkdownNode[] }
/** Parse only Ambio's artifact links; custom schemes need no browser URL handling. */
export function architectureLinkTarget(href: string): { type: 'sheet' | 'system'; id: string } | null {
  const target = /^ambio:\/\/(sheet|system)\/([^?#]+)$/i.exec(href)
  if (!target) return null
  try { return { type: target[1].toLowerCase() as 'sheet' | 'system', id: decodeURIComponent(target[2]) } } catch { return null }
}

/** These nodes already carry their own syntax or link destination. */
const KEEP_AS_WRITTEN = new Set(['code', 'inlineCode', 'math', 'inlineMath', 'link', 'linkReference', 'definition', 'html'])
const markdownText = (node: MarkdownNode): string => node.value ?? (node.children ?? []).map(markdownText).join('')

/** A file name in prose, with any location suffix a client writes after it. */
const PROSE_LOCATION_SUFFIX = '(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?(?:[-\\u2013]\\d+(?::\\d+)?)?|\\(\\d+(?:,\\s*\\d+)?\\))?'
const PROSE_REFERENCE = new RegExp(`[\\w.@-][\\w.@/\\\\-]*\\.[A-Za-z0-9]+${PROSE_LOCATION_SUFFIX}`, 'g')

function buildSpacedProseRegex(relPaths: ReadonlySet<string>): RegExp | null {
  const candidates = new Set<string>()
  for (const relPath of relPaths) {
    if (!relPath.includes(' ')) continue
    candidates.add(relPath)
    const slash = relPath.lastIndexOf('/')
    if (slash >= 0) {
      const base = relPath.slice(slash + 1)
      if (base.includes(' ')) candidates.add(base)
    }
  }
  if (!candidates.size) return null
  const ordered = [...candidates].sort((a, b) => b.length - a.length)
    .map(item => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[\\\\/]'))
  return new RegExp(`(?:${ordered.join('|')})(?![A-Za-z0-9])${PROSE_LOCATION_SUFFIX}`, 'gi')
}

/**
 * A remark plugin: every way an agent names a project file - inline code,
 * plain prose ("see query_builder.py:40"), or a link of any scheme - becomes
 * one `ambio://code/` link carrying the file and line, so each renders as the
 * same chip whichever client wrote it. A line given beside the name ("`a.py`
 * line 40", "line 40 of `a.py`") is attached to it. Code blocks and unknown
 * files stay as written.
 */
export function remarkCodeReferences(relPaths: ReadonlySet<string>, projectRoot?: string) {
  const spacedProse = buildSpacedProseRegex(relPaths)
  const reference = (url: string, label: string): MarkdownNode => ({ type: 'link', url, children: [{ type: 'text', value: label }] })
  const split = (text: string): MarkdownNode[] | null => {
    const matches: Array<{ start: number; text: string }> = []
    for (const found of text.matchAll(PROSE_REFERENCE)) {
      matches.push({ start: found.index ?? 0, text: found[0] })
    }
    if (spacedProse) {
      for (const found of text.matchAll(spacedProse)) {
        matches.push({ start: found.index ?? 0, text: found[0] })
      }
    }
    if (!matches.length) return null
    matches.sort((a, b) => a.start - b.start || b.text.length - a.text.length)
    const parts: MarkdownNode[] = []
    let last = 0
    for (const match of matches) {
      if (match.start < last) continue
      // Part of a longer word or URL ("example.com/x.py", "a:b.py") is not a path on its own.
      if (match.start > 0 && /[\w:/\\]/.test(text[match.start - 1])) continue
      const target = codeReferenceFromText(match.text, relPaths, projectRoot)
      if (!target) continue
      if (match.start > last) parts.push({ type: 'text', value: text.slice(last, match.start) })
      parts.push(reference(codeReferenceHref(target), match.text))
      last = match.start + match.text.length
    }
    if (!parts.length) return null
    if (last < text.length) parts.push({ type: 'text', value: text.slice(last) })
    return parts
  }
  const created = new WeakSet<MarkdownNode>()
  const walk = (node: MarkdownNode) => {
    if (!node.children || KEEP_AS_WRITTEN.has(node.type)) return
    node.children = node.children.flatMap(child => {
      if (child.type === 'text' && child.value) {
        const parts = split(child.value)
        parts?.forEach(part => { if (part.type === 'link') created.add(part) })
        return parts ?? [child]
      }
      if (child.type === 'inlineCode' && child.value) {
        const target = codeReferenceFromText(child.value, relPaths, projectRoot)
        if (!target) {
          // Shaped like a symbol: which definition it means is asked of archd when it renders.
          if (!parseSymbolCandidate(child.value, relPaths, projectRoot)) return [child]
          const link = reference(SYMBOL_PENDING, child.value.trim())
          symbols.add(link)
          return [link]
        }
        const link = reference(codeReferenceHref(target), child.value.trim())
        created.add(link)
        return [link]
      }
      if (child.type === 'link') {
        const target = codeReferenceFromHref(child.url, relPaths, projectRoot)
        if (!target) return [child]
        child.url = codeReferenceHref(target)
        created.add(child)
        // "[executor.py](…/executor.py#L50-L67)": the line is only in the address, so show it.
        const range = target.line ? `${target.line}${target.endLine ? `–${target.endLine}` : ''}` : ''
        const text = markdownText(child)
        if (!text.trim()) child.children = [{ type: 'text', value: `${target.relPath}${range ? `:${range}` : ''}` }]
        else if (range && !text.includes(String(target.line))) child.children = [...(child.children ?? []), { type: 'text', value: `:${range}` }]
        return [child]
      }
      walk(child)
      return [child]
    })
    // "`a.py` line 40" or "line 40 of `a.py`": the sentence gives the line.
    node.children.forEach((child, index, siblings) => {
      if (!created.has(child) || !child.url || child.url.includes('#L')) return
      const before = siblings[index - 1]?.type === 'text' ? siblings[index - 1].value ?? '' : ''
      const after = siblings[index + 1]?.type === 'text' ? siblings[index + 1].value ?? '' : ''
      const lines = adjacentLines(before, after)
      const target = lines && codeReferenceFromAmbioHref(child.url)
      if (target && lines) child.url = codeReferenceHref({ ...target, ...lines })
    })
  }
  // Each symbol learns which files its paragraph and the whole reply name, to choose between definitions.
  const filesIn = (node: MarkdownNode): string[] => {
    const target = node.type === 'link' && node.url ? codeReferenceFromAmbioHref(node.url) : null
    return [...(target ? [target.relPath] : []), ...(node.children ?? []).flatMap(filesIn)]
  }
  const unique = (paths: string[]) => [...new Set(paths)]
  const addHints = (node: MarkdownNode, nearby: string[], message: string[]) => {
    if (symbols.has(node)) { node.url = symbolHref(markdownText(node), { nearby, message }); return }
    const block = BLOCKS.has(node.type) ? unique(filesIn(node)) : nearby
    node.children?.forEach(child => addHints(child, block, message))
  }
  const symbols = new WeakSet<MarkdownNode>()
  return () => (tree: MarkdownNode) => {
    if (!relPaths.size) return
    walk(tree)
    addHints(tree, [], unique(filesIn(tree)))
  }
}

const SYMBOL_PENDING = 'ambio://symbol/'
/** Where "nearby" ends for a symbol's file hints. */
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'tableCell', 'blockquote'])

const PLURALIZABLE_CODE = /^[A-Za-z_$][\w.:#/-]*[A-Za-z]$/
const TRAILING_PLURAL_S = /^s(?=$|[\s.,;:!?)\]}'"\u2014\u2013-])/

/**
 * Fold a plural `s` written right after inline code or a symbol chip
 * (`\`NativeArray\`s`, `\`GameObject\`s:`) into the pill so it reads as one word
 * instead of a stray `s` hanging off the right border. Symbol links retain the
 * unpluralized lookup key in their URL.
 */
export function remarkPluralInlineCode() {
  const isPluralizable = (text: string) => text.length >= 2 && PLURALIZABLE_CODE.test(text)
  const walk = (node: MarkdownNode) => {
    if (!node.children || KEEP_AS_WRITTEN.has(node.type)) return
    const next: MarkdownNode[] = []
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]
      const after = node.children[i + 1]
      if (after?.type === 'text' && after.value && TRAILING_PLURAL_S.test(after.value)) {
        if (child.type === 'inlineCode' && child.value && isPluralizable(child.value)) {
          next.push({ ...child, value: `${child.value}s` })
          const rest = after.value.slice(1)
          if (rest) next.push({ ...after, value: rest })
          i++
          continue
        }
        if (child.type === 'link' && child.url?.startsWith(SYMBOL_PENDING)) {
          const label = markdownText(child)
          if (isPluralizable(label)) {
            next.push({ ...child, children: [{ type: 'text', value: `${label}s` }] })
            const rest = after.value.slice(1)
            if (rest) next.push({ ...after, value: rest })
            i++
            continue
          }
        }
      }
      walk(child)
      next.push(child)
    }
    node.children = next
  }
  return () => (tree: MarkdownNode) => walk(tree)
}

/** Make map references readable even in replies written before the response
 * guidance was installed. Code blocks and link destinations stay verbatim. */
export function remarkArchitectureNames(references: Array<{ id: string; name: string; type: 'sheet' | 'system' }>) {
  const names = new Map<string, typeof references[number]>()
  const ambiguous = new Set<string>()
  for (const reference of references) {
    if (names.has(reference.name)) ambiguous.add(reference.name)
    names.set(reference.name, reference)
  }
  const candidates = references.flatMap(reference => [{ text: reference.id, reference }, ...(!ambiguous.has(reference.name) && reference.name.length > 3 ? [{ text: reference.name, reference }] : [])]).sort((a, b) => b.text.length - a.text.length)
  const walk = (node: MarkdownNode) => {
    if (!node.children || KEEP_AS_WRITTEN.has(node.type)) return
    node.children = node.children.flatMap(child => {
      if (child.type === 'inlineCode') {
        if (child.value === 'DEPENDS_ON') return [{ type: 'text', value: 'uses' }]
        const ref = references.find(reference => reference.id === child.value)
        if (ref) return [{ type: 'link', url: `ambio://${ref.type}/${encodeURIComponent(ref.id)}`, children: [{ type: 'text', value: ref.name }] }]
      }
      if (child.type !== 'text' || !child.value) { walk(child); return [child] }
      const value = child.value.replace(/\s*\(ID\s+[a-f0-9]{8}-[a-f0-9-]{27,}\)/gi, '').replace(/\bDEPENDS_ON\b/g, 'uses')
      const parts: MarkdownNode[] = []
      let offset = 0
      while (offset < value.length) {
        let best: { index: number; text: string; reference: typeof references[number] } | undefined
        for (const candidate of candidates) {
          const index = value.indexOf(candidate.text, offset)
          if (index >= 0 && (!best || index < best.index)) best = { index, ...candidate }
        }
        if (!best) { parts.push({ type: 'text', value: value.slice(offset) }); break }
        if (best.index > offset) parts.push({ type: 'text', value: value.slice(offset, best.index) })
        parts.push({ type: 'link', url: `ambio://${best.reference.type}/${encodeURIComponent(best.reference.id)}`, children: [{ type: 'text', value: best.reference.name }] })
        offset = best.index + best.text.length
      }
      return parts
    })
  }
  return () => (tree: MarkdownNode) => walk(tree)
}

/**
 * Which link targets a message may carry: the web, mail, relative links, file
 * links (shown as files) and Ambio's own. Anything else, such as javascript:,
 * is dropped; every client renders a reply's links through this.
 */
export const safeMessageUrl = (url: string) => /^(https?:|mailto:|file:|ambio:)/i.test(url) || WINDOWS_PATH.test(url) || !/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : ''
