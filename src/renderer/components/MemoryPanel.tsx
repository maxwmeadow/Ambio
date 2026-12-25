import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useGraphStore } from '../store/graphStore'
import { useMemoryStore, type NoteDraft } from '../store/memoryStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { clientLabel, type DeliveryRun } from '../../shared/agentDelivery'
import { MAX_NOTE_TITLE, changedWords, clientMemoryState, memoryClientName, memoryFileScope, memorySwitchLabel, noteAge, noteDetail, savedNoteLabel, type ClientMemory, type InstructionFile, type MemoryNoteText } from '../../shared/memory'
import { AgentMessageContent } from './AgentMessageContent'
import { ConnectorLogo } from './ConnectorLogo'
import { InboxIcon } from './InboxIcon'
import { Chevron } from './ui/Chevron'
import '../styles/memory.css'

/**
 * Memory: what each client remembers about this project and the files that
 * instruct it, to read and to change. It takes Review Changes' place, on the
 * Map and in Code.
 */

const nameOf = (clientId: string) => memoryClientName(clientLabel(clientId))

/** Which parts are unfolded, as the person left them. */
const FOLDS = 'ambio.memory.folds'
function useFolds(): [(key: string, open: boolean) => boolean, (key: string, open: boolean) => void] {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(FOLDS) ?? '{}') ?? {} } catch { return {} } })
  return [(key, open) => folds[key] ?? open, (key, open) => setFolds(current => {
    const next = { ...current, [key]: open }
    try { localStorage.setItem(FOLDS, JSON.stringify(next)) } catch { /* folds last until the app closes */ }
    return next
  })]
}

function Section({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return <section aria-label={title}>
    <button type="button" className="memory__section" aria-expanded={open} onClick={onToggle}><Chevron expanded={open} />{title}</button>
    {open && children}
  </section>
}

function ClientRow({ memory, open, onToggle, inCode }: { memory: ClientMemory; open: boolean; onToggle: () => void; inCode: boolean }) {
  const { showNote, edit, workspaceId, setMemory } = useMemoryStore()
  const name = nameOf(memory.clientId)
  const logo = <ConnectorLogo clientId={memory.clientId} onDark={inCode} className="memory__logo" />
  if (memory.state === 'elsewhere') return <a className="memory__client" href={memory.url} target="_blank" rel="noreferrer">
    <span className="memory__no-chevron" />{logo}<span>{name}</span><small>{clientMemoryState(memory)}<InboxIcon name="open" size={11} /></small>
  </a>
  return <div className="memory__group">
    <button type="button" className="memory__client" aria-expanded={open} onClick={onToggle}>
      <Chevron expanded={open} />{logo}<span>{name}</span><small>{clientMemoryState(memory)}</small>
    </button>
    {open && <>
      {memory.canSwitch && <label className="memory__switch">
        <span>{memorySwitchLabel(memory)}</span>
        <input type="checkbox" role="switch" checked={memory.state === 'on'} onChange={event => { void setMemory(memory.clientId, event.target.checked) }} />
      </label>}
      {memory.state === 'on' && <button type="button" className="memory__new" onClick={() => edit(memory.clientId)}><InboxIcon name="plus" size={12} />New note</button>}
      {memory.notes.map(note => <button key={note.id} type="button" className="memory__item" onClick={() => showNote(workspaceId!, memory.clientId, note.id)}>
        <span>{note.title}</span><small>{noteDetail(note)}</small>
      </button>)}
    </>}
  </div>
}

function FileRow({ file, inCode }: { file: InstructionFile; inCode: boolean }) {
  const openFile = useMemoryStore(state => state.openFile)
  return <button type="button" className="memory__file" title={file.path} onClick={() => { void openFile(file) }}>
    <span className="memory__file-text"><span>{file.id}</span><small>{memoryFileScope(file)}</small></span>
    <span className="memory__readers">{file.readers.map(reader => <span key={reader} role="img" aria-label={nameOf(reader)} title={nameOf(reader)}><ConnectorLogo clientId={reader} onDark={inCode} className="memory__logo" /></span>)}</span>
  </button>
}

function NotePage({ note }: { note: MemoryNoteText }) {
  const { edit, remove } = useMemoryStore()
  return <div className="memory__page">
    <h3>{note.title}</h3>
    <div className="memory__text"><AgentMessageContent text={note.text} mapLinks={false} /></div>
    <p className="memory__by">{note.readOnly ? `${nameOf(note.clientId)} rewrites this itself. Add a note to correct it.` : `Updated ${noteAge(note.updatedAt).replace('Just', 'just')}`}</p>
    {!note.readOnly && <div className="memory__actions">
      <button type="button" className="ambio-delta__button" onClick={() => edit(note.clientId, note)}>Edit</button>
      <button type="button" className="ambio-delta__button" onClick={() => { void remove(note) }}>Delete</button>
    </div>}
  </div>
}

function EditPage({ id, draft }: { id: string; draft: NoteDraft }) {
  const { change, cancel, save, busy } = useMemoryStore()
  const first = useRef<HTMLInputElement | null>(null)
  useEffect(() => { if (!draft.id) first.current?.focus() }, [draft.id])
  const { theirs } = draft
  const titled = !draft.base?.fixedTitle
  return <form className="memory__page" onSubmit={event => { event.preventDefault(); void save(id) }}
    onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(id) } }}>
    {theirs !== undefined && <section className="memory__theirs" role="alert">
      <strong>{theirs ? 'Changed while you were editing' : 'Deleted while you were editing'}</strong>
      {theirs && <>
        {theirs.title !== draft.base?.title && <p><b>{theirs.title}</b></p>}
        <p>{changedWords(draft.base?.text ?? '', theirs.text).map((part, index) => part.changed ? <mark key={index}>{part.text}</mark> : part.text)}</p>
        <div><button type="button" className="ambio-delta__button" onClick={() => change(id, { title: theirs.title, text: theirs.text, base: theirs, theirs: undefined })}>Use this version</button></div>
      </>}
    </section>}
    {titled && <label className="memory__field">Title
      <input ref={first} value={draft.title} maxLength={MAX_NOTE_TITLE} onChange={event => change(id, { title: event.target.value })} />
    </label>}
    <label className="memory__field">{theirs !== undefined ? 'Your version' : 'Note'}
      <textarea rows={7} value={draft.text} onChange={event => change(id, { text: event.target.value })} />
    </label>
    <div className="memory__actions memory__actions--end">
      <button type="button" className="ambio-delta__button" onClick={() => cancel(id)}>Cancel</button>
      <button type="submit" className="ambio-delta__button ambio-delta__button--primary" disabled={busy || !draft.title.trim() || !draft.text.trim()}>{theirs !== undefined ? 'Save mine' : 'Save'}</button>
    </div>
  </form>
}

export function MemoryPanel({ placement }: { placement: 'map' | 'code' }) {
  const { open, workspaceId, view, error, page, note, drafts, close, load, showList } = useMemoryStore()
  const project = useGraphStore(state => state.currentProject?.id)
  const codeVisible = useSourcePreviewStore(state => state.visible)
  const [unfolded, setFold] = useFolds()
  const inCode = placement === 'code'
  const shown = open && workspaceId === project && (inCode ? codeVisible : !codeVisible)

  // The clients write these files too: read them again when a turn has been quiet, and on coming back to Ambio.
  useEffect(() => {
    if (!shown) return
    let timer = 0
    const refresh = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { void load() }, 1200) }
    const off = window.ambio?.onDeliveryUpdated?.(update => { if (update.workspaceId === workspaceId) refresh() })
    window.addEventListener('focus', refresh)
    return () => { window.clearTimeout(timer); off?.(); window.removeEventListener('focus', refresh) }
  }, [shown, load, workspaceId])
  useEffect(() => {
    if (!shown || inCode) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key !== 'Escape' || event.defaultPrevented || target?.closest('input, textarea, [contenteditable="true"]')) return
      if (page.kind === 'list') close(); else showList()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, inCode, page, close, showList])

  if (!shown) return null
  const draft = page.kind === 'edit' ? drafts[page.draft] : undefined
  const title = page.kind === 'note' ? `${nameOf(page.clientId)} note` : draft ? draft.id ? 'Edit note' : `New ${nameOf(draft.clientId)} note` : 'Memory'
  return <aside className={`memory review-changes ${inCode ? 'review-changes--code' : 'ambio-delta ambio-delta--panel'}`} aria-label="Memory" data-tutorial-target="memory-panel">
    <header className="ambio-delta__header">
      <div className="memory__heading">
        {page.kind !== 'list' && <button type="button" className="memory__back" aria-label="Back to Memory" title="Back to Memory" onClick={showList}><Chevron direction="left" /></button>}
        <h2>{title}</h2>
      </div>
      <button type="button" className="ambio-delta__close" aria-label="Close Memory" onClick={close}>×</button>
    </header>
    <div className="ambio-delta__body">
      {page.kind === 'edit' && draft ? <EditPage key={page.draft} id={page.draft} draft={draft} />
        : page.kind === 'note' ? note ? <NotePage note={note} /> : note === null && <p className="ambio-delta__empty">This note is gone.</p>
          : error ? <div className="review-changes__problem" role="alert"><p>{error}</p><button type="button" className="ambio-delta__button" onClick={() => { void load() }}>Try again</button></div>
            : !view ? <p className="ambio-delta__empty">Loading…</p>
              : !view.clients.length && !view.files.length ? <p className="ambio-delta__empty">No agents found on this computer.</p> : <>
                {!!view.clients.length && <Section title="For one client only" open={unfolded('clients', true)} onToggle={() => setFold('clients', !unfolded('clients', true))}>
                  {view.clients.map(memory => <ClientRow key={memory.clientId} memory={memory} inCode={inCode} open={unfolded(memory.clientId, false)} onToggle={() => setFold(memory.clientId, !unfolded(memory.clientId, false))} />)}
                </Section>}
                {!!view.files.length && <Section title="Instruction files" open={unfolded('files', true)} onToggle={() => setFold('files', !unfolded('files', true))}>
                  {view.files.map(file => <FileRow key={file.path} file={file} inCode={inCode} />)}
                </Section>}
              </>}
    </div>
  </aside>
}

/** Under a reply: each note its turn saved to the client's memory, a click from the note itself. */
export function SavedNotes({ run }: { run: DeliveryRun }) {
  const { showNote, undoTurn } = useMemoryStore.getState()
  const [undoing, setUndoing] = useState<string | null>(null)
  if (!run.memory?.length) return null
  return <ul className="ambio-turn__saved" aria-label="Saved to memory">
    {run.memory.map(note => {
      const gone = note.change === 'removed' ? !note.undone : note.change === 'added' && note.undone
      return <li key={note.id} data-undone={note.undone || undefined}>
        <strong>{savedNoteLabel(note, nameOf(run.hostId))}</strong>
        {gone ? <span>{note.title}</span> : <button type="button" title="Open in Memory" onClick={() => showNote(run.workspaceId, run.hostId, note.id)}>{note.title}</button>}
        {!note.undone && <button type="button" className="ambio-turn__saved-undo" aria-label={`Undo ${note.title}`} disabled={undoing === note.id}
          onClick={() => { setUndoing(note.id); void undoTurn(run.workspaceId, run.key, note.id).finally(() => setUndoing(null)) }}>Undo</button>}
      </li>
    })}
  </ul>
}
