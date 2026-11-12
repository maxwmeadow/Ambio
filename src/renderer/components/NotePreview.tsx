import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useSourcePreviewStore, type NotePreviewRequest } from '../store/sourcePreviewStore'
import { NoteMarkdown, noteTitle } from './NoteMarkdown'
import { InboxIcon } from './InboxIcon'

export function NotePreview({ request, tabId, active }: { request: NotePreviewRequest; tabId: string; active: boolean }) {
  const { editor, author } = request
  const text = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const closing = useSourcePreviewStore(state => state.closing?.tabId === tabId)
  const closeButton = useRef<HTMLButtonElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const editing = text.editable && text.editing
  const title = noteTitle(text.body)
  const store = useSourcePreviewStore.getState()

  useLayoutEffect(() => {
    store.setDirty(tabId, text.dirty || text.saving)
    if (closing && !text.dirty && !text.saving) store.closeTab(tabId)
  }, [tabId, closing, text.dirty, text.saving, store.setDirty, store.closeTab])
  useLayoutEffect(() => {
    if (active) (editing && !text.deleted ? textarea.current : closeButton.current)?.focus()
  }, [active, editing, text.deleted])
  useEffect(() => () => { if (editor.getSnapshot().editing) editor.end() }, [editor])

  const discard = () => {
    editor.useLatest()
    editor.end()
    store.closeTab(tabId)
  }

  return <article className="note-preview" aria-busy={text.saving}>
    <header className="note-preview__header">
      <div className="note-preview__identity">
        <InboxIcon name="sheet" />
        <span>Sticky note</span>
        <span>{author === 'agent' ? 'Agent' : 'You'}</span>
      </div>
      <div className="note-preview__actions">
        {text.saving && <span role="status">Saving…</span>}
        {!text.editable && <span>Read-only</span>}
        {text.editable && !text.deleted && <button className="note-preview__edit" type="button" onClick={() => editing ? editor.end() : editor.begin()}>
          {editing ? 'Preview' : 'Edit Markdown'}
        </button>}
        <button ref={closeButton} type="button" className="note-preview__close" onClick={store.hide}
          aria-label="Close note preview" title="Close the editor (Escape)"><InboxIcon name="close" /></button>
      </div>
    </header>
    {(text.deleted || text.conflict || text.error) && <div className="note-preview__notice" role="status">
      <span>{text.deleted ? (text.error || (text.dirty ? 'This note was deleted. Your draft is kept.' : 'This note was deleted.'))
        : text.conflict ? 'This note has a newer edit. Your draft is kept.' : text.error}</span>
      {text.editable && (text.deleted
        ? <button type="button" disabled={text.saving} onClick={() => {
          void editor.keepMine().then(() => { if (!editor.getSnapshot().dirty) store.closeTab(tabId) })
        }}>Restore note</button>
        : text.conflict ? <>
          <button type="button" disabled={text.saving} onClick={editor.useLatest}>Use latest text</button>
          <button type="button" disabled={text.saving} onClick={() => void editor.keepMine()}>Keep my text</button>
        </> : <button type="button" disabled={text.saving} onClick={() => void editor.retry()}>Retry</button>)}
    </div>}
    {closing && <div className="note-preview__notice" role="alert">
      <span>{text.saving ? 'Saving this note…' : `Discard the unsaved changes to ${title}?`}</span>
      <button type="button" disabled={text.saving} onClick={discard}>Discard changes</button>
      <button type="button" onClick={store.cancelClose}>Keep tab open</button>
    </div>}
    <div className={`note-preview__body${editing ? ' note-preview__body--editing' : ''}`}>
      {editing && <label className="note-preview__source">
        <span>Markdown</span>
        <textarea ref={textarea} aria-label="Note Markdown" value={text.body} maxLength={100000} spellCheck={false} readOnly={text.deleted}
          placeholder={'# Heading\n\nWrite a note or paste a fenced code block…'}
          onChange={event => editor.change(event.target.value)}
          onBlur={() => { if (!editor.getSnapshot().error && editor.getSnapshot().dirty) void editor.flush() }}
          onKeyDown={event => {
            if (!(event.ctrlKey || event.metaKey)) return
            if (event.key === 'Enter') { event.preventDefault(); editor.end() }
            if (event.key === 's') { event.preventDefault(); void editor.flush() }
          }} />
      </label>}
      <div className="note-preview__paper">
        {editing && <div className="note-preview__page-label">Preview</div>}
        <div className="note-preview__page" tabIndex={0} aria-label="Rendered note">
          {text.body.trim() ? <NoteMarkdown body={text.body} links /> : <p className="note-preview__empty">This note is empty.</p>}
        </div>
      </div>
    </div>
  </article>
}
