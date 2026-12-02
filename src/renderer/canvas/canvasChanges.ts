import type { DeltaActor, DeltaClaim, DeltaSummary } from '../../shared/types'

/**
 * What a conversation changed on the canvas, and only that: systems that
 * appeared, were renamed, nested, merged or removed; files that appeared,
 * were removed or moved to another system; infrastructure that joined or
 * left the map. Each reads as a sentence, verb first. Dependencies between systems, "now uses" links and churn
 * inside a system are left out: they are not things a person sees appear on
 * the map, and listing them buried what is.
 */

/** A meaning edit as archd sends it (delta.MeaningChange). */
interface MeaningChange {
  kind: 'moved' | 'renamed' | 'nested' | 'merged' | 'ungrouped' | 'grouped'
  subjectId: string
  subjectLabel?: string
  fromId?: string
  fromLabel?: string
  toId?: string
  toLabel?: string
  fileIds?: string[]
  fileLabels?: string[]
  /** The systems an ungroup moved up a level. */
  systemIds?: string[]
  actor: DeltaActor
  eventIds?: number[]
  undoable?: boolean
}

interface NodeChange { id: string; name: string; change: 'created' | 'deleted'; actor: DeltaActor }

export type CanvasChangeGroup = 'systems' | 'files' | 'infrastructure'

/**
 * One change, read as a sentence: "Moved routes.test.js to HTTP Interface",
 * with a terse second line ("from File") only when there is more to say.
 */
export interface CanvasChange {
  id: string
  group: CanvasChangeGroup
  change: 'added' | 'removed' | 'changed'
  /** What happened, the sentence's first word: Added, Moved, Renamed, Merged, Removed, Deleted. */
  verb: string
  /** The system, file or piece of infrastructure, as the canvas names it. */
  name: string
  /** The rest of the sentence: "to HTTP Interface", "into Pantry Reminders", "in Items". */
  target?: string
  /** A short second line: "from File", "with 2 files". */
  detail?: string
  /** The file's path, for a file. */
  path?: string
  /** The system a moved file went to, so a file made and then moved is shown there. */
  toSystem?: string
  /** The canvas nodes to frame. */
  focusIds: string[]
  /** The journal rows that put it back, for a change Ambio can undo. */
  undoEventIds?: number[]
}

export const CANVAS_GROUPS: Array<{ group: CanvasChangeGroup; label: string }> = [
  { group: 'systems', label: 'Systems' },
  { group: 'files', label: 'Files' },
  { group: 'infrastructure', label: 'Infrastructure' },
]

const ORDER = { added: 0, changed: 1, removed: 2 } as const
const baseName = (path: string) => path.replace(/\\/g, '/').split('/').pop() || path
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What an ungroup moved out: nothing to say when the system was empty. */
function ungroupedContents(change: MeaningChange): string | undefined {
  const files = change.fileIds?.length ?? 0
  const systems = change.systemIds?.length ?? 0
  if (!files && !systems) return undefined
  const what = [systems && count(systems, 'system', 'systems'), files && count(files, 'file', 'files')].filter(Boolean).join(' and ')
  return `${what} moved ${change.toLabel ? `into ${change.toLabel}` : 'to the top level'}`
}

/** The change as one line of text: "Moved routes.test.js to HTTP Interface". */
export function changeSentence(change: CanvasChange): string {
  return [change.verb, change.name, change.target].filter(Boolean).join(' ')
}

export function canvasChanges(summary: DeltaSummary | null | undefined, systemOfFile?: (fileId: string) => string | undefined): CanvasChange[] {
  if (!summary) return []
  const extra = summary as DeltaSummary & { meaning?: MeaningChange[]; infraNodes?: NodeChange[] }
  const meaning = extra.meaning ?? []
  const undo = (change: MeaningChange) => change.undoable && change.eventIds?.length ? { undoEventIds: change.eventIds } : {}
  const systems = new Map<string, CanvasChange>()
  const files = new Map<string, CanvasChange>()
  const infrastructure: CanvasChange[] = []

  for (const system of summary.systems ?? []) {
    const added = system.change === 'created'
    systems.set(system.id, { id: `system:${system.id}`, group: 'systems', change: added ? 'added' : 'removed', verb: added ? 'Added' : 'Removed', name: system.name, focusIds: [system.id] })
  }
  for (const change of meaning) {
    const name = change.subjectLabel || change.toLabel || change.fromLabel || 'A system'
    if (change.kind === 'grouped') {
      const files = change.fileIds?.length ?? 0
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'added', verb: 'Added', name,
        ...(files ? { detail: `with ${count(files, 'file', 'files')}` } : {}), focusIds: [change.subjectId], ...undo(change) })
    } else if (change.kind === 'renamed') {
      const added = systems.get(change.subjectId)
      // A system made and renamed in one conversation is simply new, under its last name.
      if (added?.change === 'added') { added.name = change.toLabel || added.name; continue }
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'changed', verb: 'Renamed',
        name: change.fromLabel || name, target: `to ${change.toLabel || name}`, focusIds: [change.subjectId], ...undo(change) })
    } else if (change.kind === 'nested') {
      systems.set(`nested:${change.subjectId}`, { id: `nested:${change.subjectId}`, group: 'systems', change: 'changed', verb: 'Moved', name,
        target: change.toLabel ? `into ${change.toLabel}` : 'to the top level', ...(change.fromLabel ? { detail: `from ${change.fromLabel}` } : {}),
        focusIds: [change.subjectId, ...(change.toId ? [change.toId] : [])], ...undo(change) })
    } else if (change.kind === 'merged') {
      const files = change.fileIds?.length ?? 0
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'removed', verb: 'Merged', name,
        target: `into ${change.toLabel || 'another system'}`, ...(files ? { detail: `with ${count(files, 'file', 'files')}` } : {}),
        focusIds: change.toId ? [change.toId] : [], ...undo(change) })
    } else if (change.kind === 'ungrouped') {
      const contents = ungroupedContents(change)
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'removed', verb: 'Removed', name,
        ...(contents ? { detail: contents } : {}), focusIds: change.toId ? [change.toId] : [], ...undo(change) })
    } else if (change.kind === 'moved') {
      const ids = change.fileIds?.length ? change.fileIds : [change.subjectId]
      ids.forEach((fileId, index) => {
        const path = change.fileLabels?.[index] || (ids.length === 1 ? change.subjectLabel : undefined) || fileId
        files.set(fileId, { id: `file:${fileId}`, group: 'files', change: 'changed', verb: 'Moved', name: baseName(path), path,
          target: change.toLabel ? `to ${change.toLabel}` : `out of ${change.fromLabel || 'its system'}`,
          ...(change.toLabel && change.fromLabel ? { detail: `from ${change.fromLabel}` } : {}),
          ...(change.toLabel ? { toSystem: change.toLabel } : {}),
          focusIds: [fileId, ...(change.toId ? [change.toId] : [])], ...undo(change) })
      })
    }
  }
  for (const file of summary.files ?? []) {
    if (file.change === 'updated') continue
    const moved = files.get(file.id)
    if (file.change === 'deleted') {
      files.set(file.id, { id: `file:${file.id}`, group: 'files', change: 'removed', verb: 'Deleted', name: baseName(file.relPath), path: file.relPath,
        ...(file.systemName ? { target: `from ${file.systemName}` } : {}), focusIds: [] })
      continue
    }
    // A new file is shown where it ended up, even when it was moved after it was made.
    const where = systemOfFile?.(file.id) ?? (moved ? moved.toSystem : file.systemName)
    files.set(file.id, { id: `file:${file.id}`, group: 'files', change: 'added', verb: 'Added', name: baseName(file.relPath), path: file.relPath,
      ...(where ? { target: `in ${where}` } : { detail: 'not in a system yet' }), focusIds: [file.id] })
  }
  for (const node of extra.infraNodes ?? []) {
    const added = node.change === 'created'
    infrastructure.push({ id: `infra:${node.id}`, group: 'infrastructure', change: added ? 'added' : 'removed', verb: added ? 'Added' : 'Removed',
      name: node.name, focusIds: added ? [node.id] : [] })
  }
  const sorted = (items: Iterable<CanvasChange>) => [...items].sort((a, b) => ORDER[a.change] - ORDER[b.change] || a.name.localeCompare(b.name))
  return [...sorted(systems.values()), ...sorted(files.values()), ...sorted(infrastructure)]
}

/**
 * The summary the canvas frames while a conversation's map changes are open:
 * the same facts, with these rows standing in for archd's claims, so choosing
 * a row frames exactly what it names.
 */
export function canvasSummary(summary: DeltaSummary, changes = canvasChanges(summary)): DeltaSummary {
  const claims: DeltaClaim[] = changes.map(change => ({
    id: change.id,
    kind: change.group === 'systems' ? (change.change === 'removed' ? 'system.removed' : 'system.added') : change.group === 'infrastructure' ? 'infra.linked' : 'meaning.moved',
    title: change.name, subtitle: [change.target, change.detail].filter(Boolean).join(', '), severity: 1, score: 1, actor: 'agent', ts: 0,
    createsCycle: false, internal: false,
    // Systems frame as systems; files and infrastructure frame as themselves.
    ...(change.group === 'systems' ? { focusSystemIds: change.focusIds } : { focusFileIds: change.focusIds }),
    evidence: [],
  }))
  return { ...summary, claims }
}
