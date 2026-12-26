import { memo, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { isDocumentationFile } from '../../shared/fileKinds'
import type { DbFile } from '../../shared/types'
import { useIsFileOnMap, useShowOnMap } from '../canvas/useShowOnMap'
import { useGraphStore } from '../store/graphStore'
import { architectureLinkTarget, fileLinkTarget, normalizeAgentText, remarkCodeReferences, remarkArchitectureNames, remarkPluralInlineCode, localMediaUrl, messageMediaSource, safeMessageUrlFor, unshownImageText, type MessageImageSource } from '../../shared/agentMessageFormat'
import { ImageLightbox, resumeVideo, useAttachmentPreview, videoMoment, VideoLightbox, type VideoMoment } from './AttachmentImage'
import { codeReferenceFromAmbioHref, describeLines, type CodeReference } from '../../shared/codeReference'
import { resolveFileChipAction } from './fileChipAction'
import { useSheetStore } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { symbolFromAmbioHref, type FileHints } from '../../shared/symbolReference'
import { resolveSymbol, useResolvedSymbol } from './symbolLookup'
import { InboxIcon } from './InboxIcon'
import { rehypeProsePlugins, remarkProsePlugins } from './markdownMath'
import { filePathIndex, systemNameIndex } from './messageReferences'

function CodeBlock({ text, language }: { text: string; language?: string }) {
  const [status, setStatus] = useState('Copy code')
  return <div className="ambio-inbox__code"><div><span>{language || 'Code'}</span><button type="button" aria-label={status} onClick={() => { void navigator.clipboard.writeText(text).then(() => setStatus('Copied'), () => setStatus('Copy unavailable')) }}><InboxIcon name={status === 'Copied' ? 'check' : 'copy'} size={13} />{status}</button></div><pre><code>{text}</code></pre></div>
}

/** A file outside what Ambio indexed: shown in the system's file manager. */
function FileChip({ relPath, absolute, lines }: { relPath?: string; absolute: string; lines?: string }) {
  const label = `${relPath ?? absolute.split('/').pop()}${lines ? `:${lines.replace('-', '–')}` : ''}`
  return <button type="button" className="ambio-inbox__file-link" title={absolute} onClick={() => window.ambio?.showInFolder(absolute)}>{label}</button>
}

/**
 * A project file the agent named, however its client wrote it. With a line it
 * opens the source there; documents open in the document reader when on the
 * map; source files follow the current workspace view.
 */
function CodeChip({ reference, fileId, isDocument, label, workspaceId, showOnMap, isFileOnMap }: {
  reference: CodeReference
  fileId?: string
  isDocument?: boolean
  label: string
  workspaceId: string
  showOnMap: (id: string) => void
  isFileOnMap?: (file: DbFile) => boolean
}) {
  const lines = describeLines(reference)
  // The label is what the agent wrote, even a shortened name.
  if (!fileId) return <code>{label}</code>
  const open = () => {
    const editor = useSourcePreviewStore.getState()
    const graph = useGraphStore.getState()
    const file = graph.getFile(fileId)
    const action = resolveFileChipAction({
      hasLine: !!reference.line,
      editorVisible: editor.visible,
      isDocument: file ? isDocumentationFile(file) : !!isDocument,
      onMap: !!file && (!isFileOnMap || isFileOnMap(file)),
    })
    if (action.kind === 'document') { graph.openDocument(fileId); return }
    if (action.kind === 'map') { showOnMap(fileId); return }
    editor.open({ fileId, workspaceId, name: reference.relPath, lineStart: reference.line ?? 1, lineEnd: reference.endLine, wholeFile: action.wholeFile })
  }
  const title = reference.line ? `Open ${reference.relPath} at ${lines}`
    : isDocument ? `Open ${reference.relPath}`
    : `Show ${reference.relPath} on the map`
  return <button type="button" className="ambio-inbox__file-link" title={title} onClick={open}>{label}</button>
}

/**
 * A function, class or other symbol the agent named. It reads as plain code
 * until archd confirms which one definition it means; then it opens there.
 */
function SymbolChip({ text, label = text, hints, relPaths, root, workspaceId }: { text: string; label?: string; hints: FileHints; relPaths: ReadonlySet<string>; root?: string; workspaceId: string }) {
  const found = useResolvedSymbol(workspaceId, text, hints, relPaths, root)
  if (!found) return <code>{label}</code>
  const open = async () => {
    // Ask again so the lines are the ones on disk now, not when the reply was drawn.
    const current = await resolveSymbol(workspaceId, text, hints, relPaths, root, true) ?? found
    useSourcePreviewStore.getState().open({ fileId: current.fileId, workspaceId, name: current.name, kind: current.kind, lineStart: current.lineStart, lineEnd: current.lineEnd })
  }
  return <button type="button" className="ambio-inbox__file-link" title={`Open ${found.kind} ${found.name} in ${found.relPath}`} onClick={() => { void open() }}>{label}</button>
}

/**
 * An image the agent linked in its reply: shown in the reply, and large on a
 * click. A file is read through the main process, as attached images are;
 * one that is not there says so by its name.
 */
function MessageImage({ source, caption }: { source: MessageImageSource; caption: string }) {
  return source.kind === 'web' ? <WebMedia url={source.url} caption={caption} /> : <LocalMessageImage path={source.path} caption={caption} />
}

/**
 * An image or video on the web: Ambio loads nothing from the internet
 * (RENDERER_CSP), so it is a link that opens in the browser.
 */
function WebMedia({ url, caption }: { url: string; caption: string }) {
  return <a href={url} target="_blank" rel="noreferrer" title={url}>{caption || url}</a>
}

function LocalMessageImage({ path, caption }: { path: string; caption: string }) {
  const [open, setOpen] = useState(false)
  const { src, failed } = useAttachmentPreview(path)
  const name = path.split('/').pop() ?? path
  const label = caption || name
  if (failed) return <span className="ambio-inbox__image" data-missing="true" title={path}>{name} is not on this computer.</span>
  return <>
    <button type="button" className="ambio-inbox__image" title={path} aria-label={`Show ${label} large`} onClick={() => setOpen(true)}>
      {src ? <img src={src} alt={caption} draggable={false} /> : <span aria-hidden="true" />}
    </button>
    {open && <ImageLightbox images={[{ path, label }]} start={0} onClose={() => setOpen(false)} />}
  </>
}

/**
 * An HTML file the agent linked (a chart, a mockup): a button that shows it
 * in the Browser panel, or says it is gone.
 */
function MessagePage({ path, caption }: { path: string; caption: string }) {
  const [missing, setMissing] = useState(false)
  const name = path.split('/').pop() ?? path
  if (missing) return <span className="ambio-inbox__image" data-missing="true" title={path}>{name} is not on this computer.</span>
  return <button type="button" className="ambio-inbox__page" title={path} onClick={() => { void window.ambio.browser.openPage(path).catch(() => setMissing(true)) }}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" /><path d="M1.5 5.5h13" stroke="currentColor" /></svg>
    <span>{caption || name}</span>
    <small>Open in the Browser panel</small>
  </button>
}

/**
 * A video the agent linked: played in the reply, from disk through Ambio's
 * media address so it can seek, and large on the button or a double-click, as
 * an image is. One that will not play says whether it is
 * gone or only unplayable here, and the latter opens in the system's player.
 */
function MessageVideo({ source, caption }: { source: MessageImageSource; caption: string }) {
  return source.kind === 'web' ? <WebMedia url={source.url} caption={caption} /> : <LocalMessageVideo path={source.path} caption={caption} />
}

function LocalMessageVideo({ path, caption }: { path: string; caption: string }) {
  const [problem, setProblem] = useState<'missing' | 'unplayable'>()
  const [large, setLarge] = useState<VideoMoment>()
  const player = useRef<HTMLVideoElement>(null)
  const name = path.split('/').pop() ?? path
  const failed = () => {
    void window.ambio.describeAttachments([path]).then(found => setProblem(found.length ? 'unplayable' : 'missing'), () => setProblem('missing'))
  }
  if (problem === 'missing') return <span className="ambio-inbox__image" data-missing="true" title={path}>{name} is not on this computer.</span>
  if (problem === 'unplayable') return <span className="ambio-inbox__image" data-missing="true" title={path}>
    {name} cannot play here. <button type="button" className="ambio-inbox__file-link" onClick={() => { void window.ambio.openAttachment(path).catch(() => {}) }}>Open</button>
  </span>
  const src = localMediaUrl(path)
  const label = caption || name
  const enlarge = () => {
    if (!player.current) return
    setLarge(videoMoment(player.current))
    player.current.pause()
  }
  // The player's own full screen button would skip Ambio's viewer, which has one.
  return <>
    <span className="ambio-inbox__video">
      <video ref={player} src={src} controls controlsList="nofullscreen" preload="metadata" aria-label={label} title={label} onError={failed} onDoubleClick={enlarge} />
      <button type="button" aria-label={`Show ${label} large`} title="Show large" onClick={enlarge}><InboxIcon name="enlarge" size={15} /></button>
    </span>
    {large && <VideoLightbox path={path} src={src} label={label} from={large} onClose={at => { setLarge(undefined); if (player.current) resumeVideo(player.current, at) }} />}
  </>
}

const textOf = (node: ReactNode): string => typeof node === 'string' ? node
  : Array.isArray(node) ? node.map(textOf).join('')
    : node && typeof node === 'object' && 'props' in node ? textOf((node as ReactElement<{ children?: ReactNode }>).props.children) : ''

/**
 * An agent's message, as Markdown: emphasis, lists, tables, code and links,
 * with file paths turned into chips that open the file. Raw HTML is shown as
 * text, never run.
 */
export const AgentMessageContent = memo(function AgentMessageContent({ text, mapLinks = true }: { text: string; mapLinks?: boolean }) {
  return mapLinks ? <CanvasMessageContent text={text} /> : <MessageMarkdown text={text} />
})

function CanvasMessageContent({ text }: { text: string }) {
  const showOnMap = useShowOnMap()
  const isFileOnMap = useIsFileOnMap()
  return <MessageMarkdown text={text} showOnMap={showOnMap} isFileOnMap={isFileOnMap} />
}

function MessageMarkdown({ text, showOnMap, isFileOnMap }: { text: string; showOnMap?: (id: string) => void; isFileOnMap?: (file: DbFile) => boolean }) {
  const sheets = useSheetStore(s => s.sheets)
  // Shared indexes that change only when a name or path does: an agent's
  // saves must not re-parse every message (messageReferences).
  const systems = useGraphStore(s => systemNameIndex(s.systems))
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const references = useMemo(() => [...sheets.map(sheet => ({ id: sheet.id, name: sheet.name, type: 'sheet' as const })), ...systems.map(system => ({ id: system.id, name: system.name, type: 'system' as const }))], [sheets, systems])
  const root = useGraphStore(state => state.currentProject?.rootPath)
  const { byPath, paths, documents } = useGraphStore(state => filePathIndex(state.files))
  const plugins = useMemo(() => [...remarkProsePlugins, remarkArchitectureNames(references), remarkCodeReferences(paths, root), remarkPluralInlineCode()], [paths, references, root])
  // The components read the map as it is now through a ref, so they stay the
  // same components however often the index updates. New ones would remount
  // every chip in the reply, which then flashed back to plain code and
  // reflowed the text each time a file was saved.
  const latest = useRef({ root, byPath, paths, documents, references, workspaceId, showOnMap, isFileOnMap })
  latest.current = { root, byPath, paths, documents, references, workspaceId, showOnMap, isFileOnMap }
  const components = useMemo(() => componentsFor(latest), [])
  return <div className="ambio-inbox__prose">
    <Markdown remarkPlugins={plugins} rehypePlugins={rehypeProsePlugins} components={components} urlTransform={safeMessageUrlFor}>{normalizeAgentText(text, root)}</Markdown>
  </div>
}

type MessageContext = { root?: string; byPath: Map<string, string>; paths: Set<string>; documents: Set<string>; references: Array<{ id: string; name: string; type: 'sheet' | 'system' }>; workspaceId: string; showOnMap?: (id: string) => void; isFileOnMap?: (file: DbFile) => boolean }

function componentsFor(latest: { current: MessageContext }): Components {
  return {
    h1: ({ children }) => <h4>{children}</h4>,
    h2: ({ children }) => <h4>{children}</h4>,
    h3: ({ children }) => <h4>{children}</h4>,
    h4: ({ children }) => <h4>{children}</h4>,
    h5: ({ children }) => <h4>{children}</h4>,
    h6: ({ children }) => <h4>{children}</h4>,
    a: ({ href, children }) => {
      const { root, byPath, paths, documents, references, workspaceId, showOnMap, isFileOnMap } = latest.current
      const code = href ? codeReferenceFromAmbioHref(href) : null
      if (code) {
        const label = textOf(children).trim() || code.relPath
        return showOnMap ? <CodeChip reference={code} fileId={byPath.get(code.relPath)} isDocument={documents.has(code.relPath)} label={label} workspaceId={workspaceId} showOnMap={showOnMap} isFileOnMap={isFileOnMap} /> : <code>{label}</code>
      }
      const symbol = href ? symbolFromAmbioHref(href) : null
      if (symbol) {
        const label = textOf(children).trim() || symbol.text
        return showOnMap ? <SymbolChip text={symbol.text} label={label} hints={symbol.hints} relPaths={paths} root={root} workspaceId={workspaceId} /> : <code>{label}</code>
      }
      if (href && /^ambio:/i.test(href)) {
        try {
          const target = architectureLinkTarget(href)
          const reference = target && references.find(item => item.id === target.id && item.type === target.type)
          if (!showOnMap || !reference) return <span>{children}</span>
          return <button type="button" className="ambio-inbox__file-link" onClick={() => {
            if (reference.type === 'sheet') {
              useSourcePreviewStore.getState().hide()
              void useSheetStore.getState().openSheet(workspaceId, reference.id)
            } else showOnMap(reference.id)
          }}>{reference.name}</button>
        } catch { return <span>{children}</span> }
      }
      const target = fileLinkTarget(href, root)
      if (target) return <FileChip {...target} />
      // Web links open in the browser (the window's open handler), never inside Ambio.
      return <a href={href} target="_blank" rel="noreferrer">{children}</a>
    },
    pre: ({ children }) => {
      const code = Array.isArray(children) ? children[0] : children
      const className = (code as ReactElement<{ className?: string }> | undefined)?.props?.className ?? ''
      return <CodeBlock text={textOf(children).replace(/\n$/, '')} language={/language-([\w+#.-]+)/.exec(className)?.[1]} />
    },
    table: ({ children }) => <div className="ambio-inbox__table"><table>{children}</table></div>,
    img: ({ src, alt }) => {
      const source = messageMediaSource(typeof src === 'string' ? src : undefined, latest.current.root)
      if (!source) return <span className="ambio-inbox__image" data-missing="true">{unshownImageText(alt ?? '', typeof src === 'string' ? src : undefined)}</span>
      if (source.media === 'page' && source.kind === 'file') return <MessagePage path={source.path} caption={alt ?? ''} />
      return source.media === 'video' ? <MessageVideo source={source} caption={alt ?? ''} /> : <MessageImage source={source} caption={alt ?? ''} />
    },
  }
}
