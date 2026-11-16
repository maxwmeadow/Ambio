import { useState } from 'react'
import { newFilePath } from './explorerNewFile'
import { InboxIcon } from './InboxIcon'

/** A file being named in the editor explorer, before it exists. */
export interface NewFileDraft {
  panel: 'systems' | 'files'
  /** The branch the row is drawn inside; null for the top of the tree. */
  parent: string | null
  /** Where the file can go, the likeliest first; '' is the project folder. */
  folders: string[]
  /** The system it joins; null leaves it unsorted. */
  systemId: string | null
}

/**
 * The row where a new file is named. In Systems it also says which folder the
 * file goes in, since a system is not a folder; a system spread over several
 * folders offers them. Enter creates the file, Escape gives up.
 */
export function ExplorerNewFileRow({ draft, onCreate, onCancel }: {
  draft: NewFileDraft
  onCreate: (relPath: string) => Promise<void>
  onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [folder, setFolder] = useState(draft.folders[0] ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const folderName = (path: string) => path || 'the project folder'

  return <form className="source-explorer__draft"
    onBlur={event => {
      if (!busy && !name.trim() && !event.currentTarget.contains(event.relatedTarget)) onCancel()
    }}
    onSubmit={event => {
      event.preventDefault()
      if (busy) return
      const path = newFilePath(folder, name)
      if ('error' in path) {
        setError(path.error)
        return
      }
      setBusy(true)
      setError(null)
      onCreate(path.relPath).catch((failure: unknown) => {
        setBusy(false)
        setError(failure instanceof Error ? failure.message : 'The file could not be created.')
      })
    }}>
    <div className="source-explorer__row" data-kind="file">
      <span className="source-explorer__twisty" />
      <InboxIcon size={14} name="code" />
      <input className="source-explorer__draft-name" aria-label="New file name" autoFocus spellCheck={false}
        placeholder="name.ext" value={name} readOnly={busy}
        onChange={event => { setName(event.target.value); setError(null) }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }} />
    </div>
    {draft.panel === 'systems' && <div className="source-explorer__draft-where">
      {draft.folders.length > 1
        ? <label>in <select aria-label="Folder" value={folder} disabled={busy} onChange={event => setFolder(event.target.value)}>
          {draft.folders.map(path => <option key={path} value={path}>{folderName(path)}</option>)}
        </select></label>
        : <span title={folderName(folder)}>in {folderName(folder)}</span>}
    </div>}
    {error && <p className="source-explorer__draft-error" role="alert">{error}</p>}
  </form>
}
