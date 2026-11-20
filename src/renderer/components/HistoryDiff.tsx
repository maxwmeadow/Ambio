import React from 'react'
import { EditorView } from '@codemirror/view'
import { useSourcePreviewStore, type DiffRequest } from '../store/sourcePreviewStore'
import { useGraphStore } from '../store/graphStore'
import { diffEditorState, languageFor, languageName } from './sourceEditor'
import type { HistoryFileVersions } from '../../shared/changeHistory'

const STATUS_WORDS = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' } as const

/**
 * One file's change from Review Changes, in an editor tab: the file after the
 * change, with what it replaced shown inline. Read only; Open file goes to the
 * file as it is now.
 */
export function HistoryDiff({ request, active }: { request: DiffRequest; active: boolean }) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const viewRef = React.useRef<EditorView | null>(null)
  const [versions, setVersions] = React.useState<HistoryFileVersions | null>(null)
  const [error, setError] = React.useState('')
  const file = useGraphStore(state => request.fileId ? state.files.find(item => item.id === request.fileId)
    : state.files.find(item => item.relPath.replace(/\\/g, '/') === request.path))

  React.useEffect(() => {
    let current = true
    setVersions(null); setError('')
    window.ambio.changeHistoryVersions(request.workspaceId, request.source, request.path, request.previousPath)
      .then(loaded => { if (current) setVersions(loaded) })
      // Electron prefixes a handler's error with the channel; the person needs only the reason.
      .catch(reason => { if (current) setError(String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) })
    return () => { current = false }
  }, [request.workspaceId, request.source, request.path, request.previousPath])

  React.useEffect(() => {
    const host = hostRef.current
    if (!host || !versions || versions.binary || versions.tooLarge) return
    let current = true
    void languageFor(request.path).then(language => {
      if (!current) return
      viewRef.current?.destroy()
      viewRef.current = new EditorView({ parent: host, state: diffEditorState({ before: versions.before ?? '', after: versions.after ?? '', language }) })
      // Start at the first change, not the top of a long file.
      const first = host.querySelector('.cm-changedLine, .cm-deletedChunk')
      first?.scrollIntoView({ block: 'center' })
    })
    return () => { current = false; viewRef.current?.destroy(); viewRef.current = null }
  }, [versions, request.path])

  React.useEffect(() => { if (active) viewRef.current?.requestMeasure() }, [active])

  const openFile = file && request.status !== 'deleted'
    ? () => useSourcePreviewStore.getState().open({ fileId: file.id, workspaceId: request.workspaceId, name: file.relPath.split(/[\\/]/).pop() ?? file.relPath, lineStart: 1, wholeFile: true })
    : undefined
  const message = error ? error
    : !versions ? 'Loading changes…'
      : versions.binary ? 'This is a binary file, so there are no lines to compare.'
        : versions.tooLarge ? 'This file is too large to compare here.' : ''

  // What changed and who changed it are in the Review Changes sidebar beside
  // the tab; the tab itself is just the code.
  return <>
    <div className="source-preview-code" aria-busy={!versions && !error}
      aria-label={`${STATUS_WORDS[request.status]} ${request.previousPath ? `${request.previousPath} to ${request.path}` : request.path}`}>
      {message && <div className={`source-preview-message${error ? ' source-preview-error' : ''}`}>{message}</div>}
      <div ref={hostRef} className="source-preview-editor" hidden={!!message} />
    </div>
    <footer className="source-preview-statusline">
      <span>Read only</span>
      <div className="source-preview-format">
        {openFile && <button type="button" className="history-diff-open" onClick={openFile} title="Open the file as it is now">Open file</button>}
        <span>{languageName(request.path)}</span>
      </div>
    </footer>
  </>
}
