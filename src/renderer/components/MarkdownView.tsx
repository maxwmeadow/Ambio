import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import Markdown, { type Components } from 'react-markdown'
import type { Element } from 'hast'
import { isDocumentationFile } from '../../shared/fileKinds'
import { openEditorFile } from '../canvas/openFileCode'
import { useGraphStore } from '../store/graphStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { useAttachmentPreview } from './AttachmentImage'
import {
  ID_PREFIX,
  documentRehypePlugins,
  documentRemarkPlugins,
  documentTarget,
  isVideoFile,
  isWebHref,
  lineFragment,
  type AlertKind,
  type DocumentTarget,
} from './markdown'
import { highlightSource, type HighlightedSource } from './sourceHighlighting'

/**
 * Renders a project document's Markdown as React elements.
 *
 * Never `dangerouslySetInnerHTML`: the source is a file out of the user's
 * repository, so every element here has passed the allowlist in markdown.ts
 * and becomes one this component chose to draw.
 */

/** Where the document lives, so its links and images resolve in the project. */
export interface MarkdownDocument { rootPath: string; relPath: string }

interface ViewContext { document: MarkdownDocument | null; article: RefObject<HTMLElement | null> }
const ViewContext = createContext<ViewContext>({ document: null, article: { current: null } })
/** Inside a link an image is part of the link's words, not a link of its own. */
const InLink = createContext(false)

/** Scrolls the reader to a heading or footnote, by GitHub's anchor or the id itself. */
function scrollToAnchor(article: HTMLElement | null, fragment: string): boolean {
  if (!article || !fragment) return false
  let id = fragment
  try { id = decodeURIComponent(fragment) } catch { /* keep it as written */ }
  const lower = id.toLowerCase()
  const found = [ID_PREFIX + id, id, ID_PREFIX + lower, lower]
    .map(candidate => article.querySelector<HTMLElement>(`[id="${CSS.escape(candidate)}"]`))
    .find(Boolean)
  found?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  return !!found
}

function samePath(left: string, right: string): boolean {
  return left.replace(/\\/g, '/').toLowerCase() === right.replace(/\\/g, '/').toLowerCase()
}

/**
 * Follows a link to a file in the project: a document opens in the reader, a
 * source file in the code view (at GitHub's `#L10` lines), a folder in the
 * file manager, and anything else (a PDF, an image) in its own app.
 */
async function openTarget(target: DocumentTarget, current: MarkdownDocument, article: HTMLElement | null) {
  const graph = useGraphStore.getState()
  const workspaceId = graph.currentProject?.id ?? ''
  if (samePath(target.relPath, current.relPath)) { scrollToAnchor(article, target.fragment); return }
  const file = graph.files.find(entry => entry.relPath.replace(/\\/g, '/') === target.relPath)
    ?? graph.files.find(entry => samePath(entry.relPath, target.relPath))
  if (file && isDocumentationFile(file)) { graph.openDocument(file.id, target.fragment || undefined); return }
  if (file) {
    const lines = lineFragment(target.fragment)
    useSourcePreviewStore.getState().open({
      fileId: file.id, workspaceId, name: file.relPath.replace(/\\/g, '/'),
      lineStart: lines?.line ?? 1, lineEnd: lines?.endLine, wholeFile: !lines,
    })
    return
  }
  const [found] = await window.ambio.describeAttachments([target.absolute]).catch(() => [])
  if (!found) return
  if (found.kind === 'folder') window.ambio.showInFolder(target.absolute)
  else if (found.kind === 'image' || /\.(pdf|png|jpe?g|gif|webp|bmp|svg|mp4|m4v|webm|mov|zip|docx?|xlsx?|pptx?)$/i.test(target.relPath)) {
    await window.ambio.openAttachment(target.absolute).catch(() => {})
  } else openEditorFile(workspaceId, { kind: 'project', path: target.absolute, relPath: target.relPath })
}

function DocumentLink({ href, title, children }: { href?: string; title?: string; children?: ReactNode }) {
  const { document, article } = useContext(ViewContext)
  const value = href?.trim() ?? ''
  let link: ReactNode
  if (value.startsWith('#')) {
    link = <a href={value} title={title} onClick={event => { event.preventDefault(); scrollToAnchor(article.current, value.slice(1)) }}>{children}</a>
  } else if (isWebHref(value)) {
    // Web links open in the browser (the window's open handler), never inside Ambio.
    link = <a href={value} title={title ?? value} target="_blank" rel="noreferrer noopener">{children}</a>
  } else {
    const target = document && value ? documentTarget(document.rootPath, document.relPath, value) : null
    // A link Ambio cannot follow still shows its words: dropping it would
    // silently remove text the document meant to say.
    if (!target || !document) return <span className="ambio-md__deadlink" title={value || undefined}>{children}</span>
    link = <a href={`#${target.relPath}`} title={title ?? target.relPath} onClick={event => {
      event.preventDefault()
      void openTarget(target, document, article.current)
    }}>{children}</a>
  }
  return <InLink.Provider value={true}>{link}</InLink.Provider>
}

/**
 * An image the document shows. A file in the project is read through the main
 * process (the page cannot load files from disk); one on the web is a link,
 * since Ambio loads nothing from the internet (RENDERER_CSP). Until it loads,
 * and if it cannot, the image is its words.
 */
function DocumentImage({ src, alt, title, width, height, align }: { src?: string; alt?: string; title?: string; width?: string | number; height?: string | number; align?: string }) {
  const { document } = useContext(ViewContext)
  const inLink = useContext(InLink)
  const value = src?.trim() ?? ''
  const target = document && value ? documentTarget(document.rootPath, document.relPath, value) : null
  if (target && isVideoFile(target.relPath)) return <DocumentVideo src={value} title={alt || title} />
  if (target) return <LocalImage path={target.absolute} alt={alt ?? ''} title={title} width={width} height={height} align={align} />
  const words = alt || title || (value.split('/').pop() ?? value)
  if (!isWebHref(value) || inLink) return <span className="ambio-md__imgtext" title={value || undefined}>{words}</span>
  return <a className="ambio-md__imgtext" href={value} title={value} target="_blank" rel="noreferrer noopener">{words}</a>
}

function LocalImage({ path, alt, title, width, height, align }: { path: string; alt: string; title?: string; width?: string | number; height?: string | number; align?: string }) {
  const { src } = useAttachmentPreview(path)
  if (!src) return <span className="ambio-md__imgtext" title={path}>{alt || path.split('/').pop()}</span>
  return <img className="ambio-md__img" src={src} alt={alt} title={title} width={width} height={height} data-align={align} />
}

/**
 * A video the document embeds. It opens in the system's player: the reader
 * cannot play media from disk, and one on the web opens in the browser.
 */
function DocumentVideo({ src, title }: { src?: string; title?: string }) {
  const { document } = useContext(ViewContext)
  const value = src?.trim() ?? ''
  const target = document && value ? documentTarget(document.rootPath, document.relPath, value) : null
  const name = title || value.split('/').pop() || 'Video'
  if (isWebHref(value)) {
    return <a className="ambio-md__video" href={value} title={value} target="_blank" rel="noreferrer noopener"><VideoGlyph />{name}</a>
  }
  if (!target) return <span className="ambio-md__imgtext">{name}</span>
  return <button type="button" className="ambio-md__video" title={target.relPath} onClick={() => { void window.ambio.openAttachment(target.absolute).catch(() => {}) }}>
    <VideoGlyph />{name}
  </button>
}

function VideoGlyph() {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 3.5v9l7.5-4.5z" fill="currentColor" /></svg>
}

/** The first `<source>` of a `<video>` or `<picture>`, when the element names none itself. */
function firstSource(node: Element | undefined): string | undefined {
  const source = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'source')
  const value = source?.properties.src ?? source?.properties.srcSet
  return typeof value === 'string' ? value.split(/[\s,]/)[0] : undefined
}

let diagramCount = 0

/**
 * A Mermaid diagram, drawn as an SVG image. Mermaid loads only when a document
 * has a diagram, and its picture goes on the page as an image: nothing in a
 * diagram from a repository can run script or reach the app's page.
 */
function MermaidDiagram({ value }: { value: string }) {
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const dark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    void import('mermaid').then(async ({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: dark ? 'dark' : 'default',
        // Labels as SVG text: an image cannot draw HTML labels.
        flowchart: { htmlLabels: false },
        htmlLabels: false,
      })
      diagramCount += 1
      const { svg } = await mermaid.render(`ambio-md-diagram-${diagramCount}`, value)
      if (!cancelled) setSvg(svg)
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [value, dark])

  // A diagram Mermaid cannot read is still its source.
  if (failed) return <CodeBlock language="mermaid" value={value} plain />
  if (!svg) return <div className="ambio-md__diagram" aria-busy="true" />
  return <div className="ambio-md__diagram">
    <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt="Diagram" />
  </div>
}

function CodeBlock({ language, value, plain = false }: { language: string; value: string; plain?: boolean }) {
  const [highlighted, setHighlighted] = useState<HighlightedSource | null>(null)

  useEffect(() => {
    if (plain) return
    let cancelled = false
    void highlightSource(value, language, `snippet.${language || 'txt'}`)
      .then(result => { if (!cancelled) setHighlighted(result) })
      .catch(() => { /* plain text is a fine fallback for an unknown grammar */ })
    return () => { cancelled = true }
  }, [value, language, plain])

  if (!highlighted) {
    return <pre className="ambio-md__pre"><code>{value}</code></pre>
  }
  return (
    <pre className="ambio-md__pre">
      <code>
        {highlighted.tokens.map((line, lineIndex) => (
          <span key={lineIndex} className="ambio-md__line">
            {line.map((token, tokenIndex) => (
              <span key={tokenIndex} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </span>
            ))}
            {'\n'}
          </span>
        ))}
      </code>
    </pre>
  )
}

const textOf = (node: ReactNode): string => typeof node === 'string' ? node
  : Array.isArray(node) ? node.map(textOf).join('')
    : node && typeof node === 'object' && 'props' in node ? textOf((node as ReactElement<{ children?: ReactNode }>).props.children) : ''

const ALERT_TITLES: Record<AlertKind, string> = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' }

const heading = (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'): Components['h1'] =>
  ({ node: _node, ...props }) => <Tag {...props} className="ambio-md__heading" />

const components: Components = {
  h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'), h5: heading('h5'), h6: heading('h6'),
  p: ({ node: _node, ...props }) => <p {...props} className="ambio-md__p" />,
  a: ({ href, title, children }) => <DocumentLink href={href} title={title}>{children}</DocumentLink>,
  img: ({ src, alt, title, width, height, node }) => (
    <DocumentImage src={typeof src === 'string' ? src : undefined} alt={alt} title={title} width={width} height={height}
      align={typeof node?.properties.align === 'string' ? node.properties.align : undefined} />
  ),
  // A picture's sources are variants (often a dark one on the web); its img is the image.
  picture: ({ children }) => <>{children}</>,
  source: () => null,
  video: ({ src, title, node }) => <DocumentVideo src={typeof src === 'string' ? src : firstSource(node)} title={title} />,
  ul: ({ node: _node, className, ...props }) => <ul {...props} className={`ambio-md__list${className?.includes('contains-task-list') ? ' ambio-md__tasks' : ''}`} />,
  ol: ({ node: _node, className: _className, ...props }) => <ol {...props} className="ambio-md__list" />,
  blockquote: ({ node, children }) => {
    const alert = node?.properties.dataAlert as AlertKind | undefined
    if (!alert) return <blockquote className="ambio-md__quote">{children}</blockquote>
    return <div className="ambio-md__alert" data-alert={alert} role="note">
      <p className="ambio-md__alert-title">{ALERT_TITLES[alert]}</p>
      {children}
    </div>
  },
  hr: () => <hr className="ambio-md__rule" />,
  table: ({ node: _node, ...props }) => <div className="ambio-md__tablewrap"><table {...props} className="ambio-md__table" /></div>,
  code: ({ node: _node, className, children }) => <code className={className ?? 'ambio-md__code'}>{children}</code>,
  pre: ({ children }) => {
    const code = Array.isArray(children) ? children[0] : children
    const className = (code as ReactElement<{ className?: string }> | undefined)?.props?.className ?? ''
    if (/\bkatex\b/.test(className)) return <pre>{children}</pre>
    const language = /language-([\w+#.-]+)/.exec(className)?.[1] ?? ''
    const value = textOf(children).replace(/\n$/, '')
    if (language.toLowerCase() === 'mermaid') return <MermaidDiagram value={value} />
    return <CodeBlock language={language} value={value} />
  },
  input: ({ checked }) => <input type="checkbox" className="ambio-md__check" checked={!!checked} disabled readOnly />,
  details: ({ node: _node, ...props }) => <details {...props} className="ambio-md__details" />,
  kbd: ({ children }) => <kbd className="ambio-md__kbd">{children}</kbd>,
}

/**
 * `document` lets links and images resolve in the project; without it (What's
 * New) only web links and anchors work. `anchor` scrolls to a heading once the
 * document is drawn, for a link that pointed into it from another document.
 */
export function MarkdownView({ source, document = null, anchor }: { source: string; document?: MarkdownDocument | null; anchor?: { fragment: string; seq: number } | null }) {
  const article = useRef<HTMLElement | null>(null)
  const context = useMemo(() => ({ document, article }), [document?.rootPath, document?.relPath])
  useEffect(() => {
    if (anchor?.fragment) scrollToAnchor(article.current, anchor.fragment)
  }, [anchor?.seq, anchor?.fragment, source])
  return (
    <ViewContext.Provider value={context}>
      <article className="ambio-md" ref={article}>
        <Markdown remarkPlugins={documentRemarkPlugins} rehypePlugins={documentRehypePlugins} components={components}>{source}</Markdown>
      </article>
    </ViewContext.Provider>
  )
}
