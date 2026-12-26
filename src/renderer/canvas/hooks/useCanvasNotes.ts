import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Node } from '@xyflow/react'
import { useSheetStore, type SheetAnnotation } from '../../store/sheetStore'
import { useGraphStore } from '../../store/graphStore'
import { useSourcePreviewStore } from '../../store/sourcePreviewStore'
import { raiseFailure, resolveInterruption } from '../../store/interruptionStore'
import { noteTitle } from '../../components/NoteMarkdown'
import { createNoteAutosave, type NoteAutosave } from '../noteAutosave'
import type { NoteNodeData } from '../nodes/NoteNode'
import { NOTE_DEFAULT_HEIGHT, NOTE_DEFAULT_WIDTH, UNPLACED_NOTE_AT, type NoteSize } from '../noteGeometry'

const NOTES_FAILED = 'canvas-notes-load'
/** The waits between tries at reading the notes. */
const NOTES_RETRY_MS = [1000, 3000, 8000]

type NoteSession = { note: SheetAnnotation; editor: NoteAutosave }

const noteGeometrySignature = (notes: SheetAnnotation[]) => notes
  .map(note => [note.id, note.positionX, note.positionY, note.width, note.height].join(':')).join('|')
const noteGeometry = (notes: SheetAnnotation[]) => notes.map(note => ({
  id: `note:${note.id}`, systemId: null, positionX: note.positionX ?? UNPLACED_NOTE_AT, positionY: note.positionY ?? UNPLACED_NOTE_AT,
  width: note.width, height: note.height,
}))

/** Note text sessions decorate native canonical nodes; spatial behavior stays in the shared canvas. */
export function useCanvasNotes(workspaceId: string, sheetId: string | null, visibleSheetIds: string[], enabled: boolean, readOnly: boolean) {
  const loadedWorkspace = useSheetStore(state => state.workspaceId)
  const floorNotes = useSheetStore(state => state.floorNotes)
  const layers = useSheetStore(state => state.layersById)
  const deleted = useSheetStore(state => state.deletedNoteIds)
  const selected = useSheetStore(state => state.selectedCanvasIds)
  const [retained, setRetained] = useState<Record<string, SheetAnnotation>>({})
  const sessions = useRef(new Map<string, NoteSession>())
  const scopeKey = visibleSheetIds.join('|')
  const hasSurfaceNotes = enabled && loadedWorkspace === workspaceId
  const floorAnnotations = useMemo(() => hasSurfaceNotes ? floorNotes.filter(note => note.kind === 'note') : [], [hasSurfaceNotes, floorNotes])
  const sheetAnnotations = useMemo(() => hasSurfaceNotes ? visibleSheetIds.flatMap(id => layers[id]?.annotations ?? [])
    .filter(note => note.kind === 'note') : [], [hasSurfaceNotes, layers, scopeKey])
  const annotations = sheetId === null ? floorAnnotations : sheetAnnotations
  useEffect(() => {
    for (const [id, session] of sessions.current) {
      if (session.note.workspaceId === workspaceId) continue
      session.editor.end()
      sessions.current.delete(id)
    }
    setRetained(previous => Object.values(previous).some(note => note.workspaceId !== workspaceId)
      ? Object.fromEntries(Object.entries(previous).filter(([, note]) => note.workspaceId === workspaceId))
      : previous)
  }, [workspaceId])
  // Sticky notes come after the map: before it, the service may still be
  // starting or not know the project. They are read again when a lost
  // connection returns, and a read that fails is tried again before anyone
  // hears of it.
  const mapLoaded = useGraphStore(state => state.mapLoadedFor === workspaceId)
  const connected = useGraphStore(state => state.connectionStatus === 'connected')
  useEffect(() => {
    if (!enabled || !workspaceId || loadedWorkspace !== workspaceId || !mapLoaded) return
    let over = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (attempt: number) => {
      void Promise.all([null, ...visibleSheetIds].map(surface => useSheetStore.getState().loadSurfaceNotes(workspaceId, surface))).then(
        () => { if (!over) resolveInterruption(NOTES_FAILED) },
        reason => {
          if (over) return
          const wait = NOTES_RETRY_MS[attempt]
          if (wait !== undefined) { timer = setTimeout(() => load(attempt + 1), wait); return }
          raiseFailure(NOTES_FAILED, 'Your sticky notes didn’t load', reason, [{ label: 'Try again', run: () => { resolveInterruption(NOTES_FAILED); load(0) } }])
        })
    }
    load(0)
    return () => { over = true; clearTimeout(timer); resolveInterruption(NOTES_FAILED) }
  }, [workspaceId, enabled, loadedWorkspace, scopeKey, mapLoaded, connected])

  const create = useCallback(async (point: { x: number; y: number }, size?: NoteSize) => {
    const note = await useSheetStore.getState().createFloatingNote(workspaceId, sheetId, 'New note', point.x, point.y, size)
    if (useSheetStore.getState().workspaceId === workspaceId) useGraphStore.getState().setSelectedNode(`note:${note.id}`)
    return note
  }, [workspaceId, sheetId])

  const sessionFor = useCallback((note: SheetAnnotation) => {
    const existing = sessions.current.get(note.id)
    if (existing) return existing
    const entry: NoteSession = { note, editor: createNoteAutosave(note, {
      save: (body, revision, restore) => {
        const current = entry.note
        const store = useSheetStore.getState()
        return restore
          ? store.createFloatingNote(workspaceId, current.sheetId, body, current.positionX ?? 40, current.positionY ?? 40)
          : store.saveAnnotation(workspaceId, current.id, revision, { body })
      },
      remove: revision => useSheetStore.getState().deleteAnnotation(workspaceId, note.id, revision),
      draft: next => {
        if (useSheetStore.getState().workspaceId !== workspaceId) return
        setRetained(previous => {
          if (next) return previous[note.id] ? previous : { ...previous, [note.id]: entry.note }
          if (!previous[note.id]) return previous
          const remaining = { ...previous }
          delete remaining[note.id]
          return remaining
        })
      },
    }) }
    sessions.current.set(note.id, entry)
    return entry
  }, [workspaceId])

  const openNote = useCallback((note: SheetAnnotation) => {
    if (!enabled || note.workspaceId !== workspaceId) return
    const session = sessionFor(note)
    const deleted = !!useSheetStore.getState().deletedNoteIds[note.id] || session.editor.getSnapshot().deleted
    session.editor.receive(note, deleted, !readOnly && note.sheetId === sheetId)
    useSourcePreviewStore.getState().openNote({
      workspaceId, sheetId: note.sheetId, noteId: note.id, author: note.author, name: noteTitle(note.body), editor: session.editor,
    })
  }, [enabled, workspaceId, sessionFor, readOnly, sheetId])

  const nodes = useMemo<Node<NoteNodeData>[]>(() => {
    if (!enabled || loadedWorkspace !== workspaceId) return []
    const onSurface = (note: SheetAnnotation) => note.workspaceId === workspaceId && (sheetId === null ? note.sheetId === null
      : note.sheetId !== null && visibleSheetIds.includes(note.sheetId))
    const byId = new Map(annotations.map(note => [note.id, note]))
    const liveIds = new Set(byId.keys())
    for (const note of Object.values(retained)) {
      if (!byId.has(note.id) && onSurface(note)) byId.set(note.id, note)
    }
    return [...byId.values()].map((note, index) => {
      const editable = !readOnly && note.sheetId === sheetId
      const nodeId = `note:${note.id}`
      const isDeleted = !!deleted[note.id] || !liveIds.has(note.id)
      const { editor } = sessionFor(note)
      return {
        id: nodeId, type: 'note', position: { x: note.positionX ?? 40 + index * 24, y: note.positionY ?? 40 + index * 24 },
        width: note.width ?? NOTE_DEFAULT_WIDTH, height: note.height ?? NOTE_DEFAULT_HEIGHT,
        selected: selected.includes(nodeId), draggable: editable && !isDeleted, selectable: true, deletable: false, zIndex: 15,
        data: {
          note, editable, deleted: isDeleted, geometrySaving: false,
          editor,
          onDelete: () => editor.remove(),
          onOpen: () => openNote(note),
        },
      }
    })
  }, [enabled, loadedWorkspace, annotations, retained, readOnly, sheetId, scopeKey, selected, deleted, workspaceId, sessionFor, openNote])

  // A note tab can outlive its canvas node, including when another sheet is in view.
  useLayoutEffect(() => {
    if (!enabled || loadedWorkspace !== workspaceId) return
    const latest = new Map(floorNotes.map(note => [note.id, note]))
    for (const layer of Object.values(layers)) {
      for (const note of layer.annotations) latest.set(note.id, note)
    }
    for (const [id, session] of sessions.current) {
      if (session.note.workspaceId !== workspaceId) continue
      const note = latest.get(id)
      if (note) session.note = note
      const editable = !readOnly && session.note.sheetId === sheetId
      session.editor.receive(session.note, !!deleted[id] || !note, editable)
    }
  }, [nodes, enabled, loadedWorkspace, workspaceId, floorNotes, layers, deleted, readOnly, sheetId])
  const floorSignature = noteGeometrySignature(floorAnnotations)
  const sheetSignature = noteGeometrySignature(sheetAnnotations)
  const floorGeometryNotes = useMemo(() => noteGeometry(floorAnnotations), [floorSignature])
  const sheetGeometryNotes = useMemo(() => noteGeometry(sheetAnnotations), [sheetSignature])
  return { nodes, create, openNote, sheetGeometryNotes, floorGeometryNotes }
}
