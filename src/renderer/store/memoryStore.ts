import { create } from 'zustand'
import { clientLabel } from '../../shared/agentDelivery.ts'
import { memoryClientName, type InstructionFile, type MemoryNoteText, type MemoryView } from '../../shared/memory.ts'
import { openEditorFile } from '../canvas/openFileCode.ts'
import { useHistoryStore } from './historyStore.ts'
import { raiseFailure, raiseNotice, resolveInterruption } from './interruptionStore.ts'

/**
 * The Memory panel: what each client remembers, in that client's own files,
 * and the files that instruct it. Ambio keeps no copy: the panel reads the
 * files when it opens and writes them where they are.
 */
export interface NoteDraft {
  clientId: string
  /** Unset for a note that does not exist yet. */
  id?: string
  title: string
  text: string
  /** The version being edited, and its text, to tell what changed under it. */
  base?: MemoryNoteText
  /** The note as something else saved it meanwhile; null when it was deleted. */
  theirs?: MemoryNoteText | null
}

type Page = { kind: 'list' } | { kind: 'note'; clientId: string; id: string } | { kind: 'edit'; draft: string }

interface MemoryStore {
  open: boolean
  workspaceId: string | null
  /** The conversation on screen, for which files its client read. */
  conversationId: string | null
  view: MemoryView | null
  error: string | null
  page: Page
  /** The note on the page; undefined while it loads, null when it is gone. */
  note: MemoryNoteText | null | undefined
  /** Unsaved edits, kept when the panel closes or another note is looked at. */
  drafts: Record<string, NoteDraft>
  busy: boolean
  toggle: (workspaceId: string) => void
  close: () => void
  load: () => Promise<void>
  setConversation: (conversationId: string | null) => void
  showList: () => void
  showNote: (workspaceId: string, clientId: string, id: string) => void
  edit: (clientId: string, note?: MemoryNoteText) => void
  change: (key: string, patch: Partial<NoteDraft>) => void
  cancel: (key: string) => void
  save: (key: string) => Promise<void>
  remove: (note: MemoryNoteText) => Promise<void>
  undoTurn: (workspaceId: string, run: string, id: string) => Promise<void>
  openFile: (file: InstructionFile) => Promise<void>
  setMemory: (clientId: string, on: boolean) => Promise<void>
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
const draftKey = (workspaceId: string, clientId: string, id?: string) => `${workspaceId}\n${clientId}\n${id ?? ''}`
let loading = 0
let reading = 0

export const useMemoryStore = create<MemoryStore>((set, get) => ({
  open: false, workspaceId: null, conversationId: null, view: null, error: null, page: { kind: 'list' }, note: undefined, drafts: {}, busy: false,
  toggle: workspaceId => {
    if (get().open && get().workspaceId === workspaceId) { get().close(); return }
    show(workspaceId, get().workspaceId === workspaceId && get().page.kind === 'edit' ? get().page : { kind: 'list' })
  },
  close: () => set({ open: false }),
  load: async () => {
    const { workspaceId, conversationId } = get()
    if (!workspaceId) return
    const token = ++loading
    try {
      if (!window.ambio?.memory) throw new Error('Memory needs the Ambio app.')
      const view = await window.ambio.memory.list(workspaceId, conversationId ?? undefined)
      if (token === loading) set({ view, error: null })
    } catch (error) { if (token === loading) set({ error: said(error) }) }
  },
  setConversation: conversationId => {
    if (get().conversationId === conversationId) return
    set({ conversationId })
    if (get().open) void get().load()
  },
  showList: () => { set({ page: { kind: 'list' } }); void get().load() },
  showNote: (workspaceId, clientId, id) => {
    const token = ++reading
    show(workspaceId, { kind: 'note', clientId, id })
    set({ note: undefined })
    void window.ambio.memory.note(workspaceId, clientId, id).then(note => { if (token === reading) set({ note }) },
      error => { if (token === reading) { set({ note: null }); raiseFailure('memory', "Couldn't open this note", said(error)) } })
  },
  edit: (clientId, note) => {
    const { workspaceId, drafts } = get()
    if (!workspaceId) return
    const key = draftKey(workspaceId, clientId, note?.id)
    const kept = drafts[key] && (drafts[key].title !== (drafts[key].base?.title ?? '') || drafts[key].text !== (drafts[key].base?.text ?? ''))
    set({
      page: { kind: 'edit', draft: key },
      ...(kept ? {} : { drafts: { ...drafts, [key]: { clientId, title: note?.title ?? '', text: note?.text ?? '', ...(note ? { id: note.id, base: note } : {}) } } }),
    })
  },
  change: (key, patch) => set(state => state.drafts[key] ? { drafts: { ...state.drafts, [key]: { ...state.drafts[key], ...patch } } } : state),
  cancel: key => {
    const draft = get().drafts[key]
    forget(key)
    const { workspaceId } = get()
    if (draft?.id && workspaceId && draft.theirs !== null) get().showNote(workspaceId, draft.clientId, draft.id)
    else get().showList()
  },
  save: async key => {
    const draft = get().drafts[key], { workspaceId, busy } = get()
    if (!draft || !workspaceId || busy) return
    set({ busy: true })
    try {
      // "Save mine" over a note that was deleted meanwhile makes it again.
      const base = draft.theirs ?? draft.base
      const result = draft.id && base && draft.theirs !== null
        ? await window.ambio.memory.save(workspaceId, draft.clientId, draft.id, draft.title, draft.text, base.hash)
        : { status: 'saved' as const, note: await window.ambio.memory.create(workspaceId, draft.clientId, draft.title, draft.text) }
      if (result.status === 'conflict') { get().change(key, { theirs: result.current }); return }
      forget(key)
      const { page } = get()
      if (page.kind === 'edit' && page.draft === key) set({ page: { kind: 'note', clientId: draft.clientId, id: result.note.id }, note: result.note })
      void get().load()
    } catch (error) { raiseFailure('memory', "Couldn't save this note", said(error)) } finally { set({ busy: false }) }
  },
  remove: async note => {
    const { workspaceId } = get()
    if (!workspaceId) return
    try {
      const { restore } = await window.ambio.memory.remove(workspaceId, note.clientId, note.id)
      get().showList()
      raiseNotice('memory-deleted', 'Note deleted', note.title, [{
        label: 'Undo', primary: true, run: async () => {
          resolveInterruption('memory-deleted')
          try { await window.ambio.memory.restore(restore); await get().load() } catch (error) { raiseFailure('memory', "Couldn't put the note back", said(error)) }
        },
      }])
    } catch (error) { raiseFailure('memory', "Couldn't delete this note", said(error)) }
  },
  undoTurn: async (workspaceId, run, id) => {
    try { await window.ambio.memory.undo(workspaceId, run, id) } catch (error) { raiseFailure('memory', "Couldn't undo this note", said(error)); return }
    const { open, page } = get()
    if (!open) return
    if (page.kind === 'note' && page.id === id) get().showList()
    else void get().load()
  },
  openFile: async file => {
    const { workspaceId } = get()
    if (!workspaceId) return
    try { openEditorFile(workspaceId, await window.ambio.memory.openFile(workspaceId, file.id)) } catch (error) { raiseFailure('memory', `Couldn't open ${file.id}`, said(error)) }
  },
  setMemory: async (clientId, on) => {
    try { await window.ambio.setSettings({ [clientId === 'grok' ? 'grokMemory' : 'codexMemory']: on ? 'on' : 'off' }) } catch (error) { raiseFailure('memory', `Couldn't change ${memoryClientName(clientLabel(clientId))}'s memory`, said(error)) }
    await get().load()
  },
}))

function show(workspaceId: string, page: Page) {
  // Memory and Review Changes share one place.
  useHistoryStore.getState().close()
  useMemoryStore.setState(state => ({ open: true, workspaceId, page, ...(state.workspaceId === workspaceId ? {} : { view: null, error: null }) }))
  void useMemoryStore.getState().load()
}

function forget(key: string) {
  useMemoryStore.setState(state => { const { [key]: _gone, ...drafts } = state.drafts; return { drafts } })
}

useHistoryStore.subscribe(state => { if (state.open && useMemoryStore.getState().open) useMemoryStore.getState().close() })
