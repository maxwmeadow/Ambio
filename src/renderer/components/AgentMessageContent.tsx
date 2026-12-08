import { memo, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { isDocumentationFile } from '../../shared/fileKinds'
import type { DbFile } from '../../shared/types'
import { useIsFileOnMap, useShowOnMap } from '../canvas/useShowOnMap'
import { useGraphStore } from '../store/graphStore'
import { architectureLinkTarget, fileLinkTarget, normalizeAgentText, remarkCodeReferences, remarkArchitectureNames, remarkPluralInlineCode } from './agentMessageFormat'
import { codeReferenceFromAmbioHref, describeLines, resolveFileChipAction, type CodeReference } from './codeReference'
import { useSheetStore } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { symbolFromAmbioHref, type FileHints } from './symbolReference'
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
 * Which link targets a message may carry: the web, mail, relative links, and
 * file links (which become file chips). Anything else, such as javascript:, is
 * dropped, as react-markdown's own default would; that default also dropped
 * file links, which agents use for every path they cite.
 */
const safeUrl = (url: string) => /^(https?:|mailto:|file:|ambio:)/i.test(url) || !/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : ''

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
    <Markdown remarkPlugins={plugins} rehypePlugins={rehypeProsePlugins} components={components} urlTransform={safeUrl}>{normalizeAgentText(text, root)}</Markdown>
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
  }
}
