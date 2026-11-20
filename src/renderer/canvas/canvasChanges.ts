import type { DeltaActor, DeltaClaim, DeltaSummary } from '../../shared/types'

/**
 * What a conversation changed on the canvas, and only that: systems that
 * appeared, were renamed, nested, merged or removed; files that appeared,
 * were removed or moved to another system; infrastructure that joined or
 * left the map. Dependencies between systems, "now uses" links and churn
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
  actor: DeltaActor
  eventIds?: number[]
  undoable?: boolean
}

interface NodeChange { id: string; name: string; change: 'created' | 'deleted'; actor: DeltaActor }

export type CanvasChangeGroup = 'systems' | 'files' | 'infrastructure'

export interface CanvasChange {
  id: string
  group: CanvasChangeGroup
  change: 'added' | 'removed' | 'changed'
  /** The system, file or piece of infrastructure, as the canvas names it. */
  name: string
  /** What happened to it, when "added" or "removed" is not the whole story. */
  detail?: string
  /** The file's path, for a file. */
  path?: string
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

export function canvasChanges(summary: DeltaSummary | null | undefined, systemOfFile?: (fileId: string) => string | undefined): CanvasChange[] {
  if (!summary) return []
  const extra = summary as DeltaSummary & { meaning?: MeaningChange[]; infraNodes?: NodeChange[] }
  const meaning = extra.meaning ?? []
  const undo = (change: MeaningChange) => change.undoable && change.eventIds?.length ? { undoEventIds: change.eventIds } : {}
  const systems = new Map<string, CanvasChange>()
  const files = new Map<string, CanvasChange>()
  const infrastructure: CanvasChange[] = []

  for (const system of summary.systems ?? []) {
    systems.set(system.id, { id: `system:${system.id}`, group: 'systems', change: system.change === 'created' ? 'added' : 'removed', name: system.name, focusIds: [system.id] })
  }
  for (const change of meaning) {
    const name = change.subjectLabel || change.toLabel || change.fromLabel || 'A system'
    if (change.kind === 'grouped') {
      const count = change.fileIds?.length ?? 0
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'added', name,
        ...(count ? { detail: `${count} ${count === 1 ? 'file' : 'files'} grouped into it` } : {}), focusIds: [change.subjectId], ...undo(change) })
    } else if (change.kind === 'renamed') {
      const added = systems.get(change.subjectId)
      // A system made and renamed in one conversation is simply new, under its last name.
      if (added?.change === 'added') { added.name = change.toLabel || added.name; continue }
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'changed', name: change.toLabel || name,
        detail: `renamed from ${change.fromLabel || 'its old name'}`, focusIds: [change.subjectId], ...undo(change) })
    } else if (change.kind === 'nested') {
      systems.set(`nested:${change.subjectId}`, { id: `nested:${change.subjectId}`, group: 'systems', change: 'changed', name,
        detail: `now inside ${change.toLabel || 'another system'}`, focusIds: [change.subjectId, ...(change.toId ? [change.toId] : [])], ...undo(change) })
    } else if (change.kind === 'merged' || change.kind === 'ungrouped') {
      systems.set(change.subjectId, { id: `system:${change.subjectId}`, group: 'systems', change: 'removed', name,
        detail: change.kind === 'merged' ? `merged into ${change.toLabel || 'another system'}` : 'ungrouped', focusIds: change.toId ? [change.toId] : [], ...undo(change) })
    } else if (change.kind === 'moved') {
      const ids = change.fileIds?.length ? change.fileIds : [change.subjectId]
      ids.forEach((fileId, index) => {
        const path = change.fileLabels?.[index] || (ids.length === 1 ? change.subjectLabel : undefined) || fileId
        files.set(fileId, { id: `file:${fileId}`, group: 'files', change: 'changed', name: baseName(path), path,
          detail: `${change.fromLabel || 'no system'} → ${change.toLabel || 'no system'}`, focusIds: [fileId, ...(change.toId ? [change.toId] : [])], ...undo(change) })
      })
    }
  }
  for (const file of summary.files ?? []) {
    if (file.change === 'updated') continue
    const moved = files.get(file.id)
    if (file.change === 'deleted') {
      files.set(file.id, { id: `file:${file.id}`, group: 'files', change: 'removed', name: baseName(file.relPath), path: file.relPath,
        ...(file.systemName ? { detail: `from ${file.systemName}` } : {}), focusIds: [] })
      continue
    }
    // A new file is shown where it ended up, even when it was moved after it was made.
    const system = systemOfFile?.(file.id) ?? (moved ? undefined : file.systemName)
    const where = system ?? (moved?.detail ? moved.detail.split(' → ').pop() : undefined)
    files.set(file.id, { id: `file:${file.id}`, group: 'files', change: 'added', name: baseName(file.relPath), path: file.relPath,
      detail: where && where !== 'no system' ? `in ${where}` : 'not in a system yet', focusIds: [file.id] })
  }
  for (const node of extra.infraNodes ?? []) {
    infrastructure.push({ id: `infra:${node.id}`, group: 'infrastructure', change: node.change === 'created' ? 'added' : 'removed', name: node.name, focusIds: node.change === 'created' ? [node.id] : [] })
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
    title: change.name, subtitle: change.detail ?? '', severity: 1, score: 1, actor: 'agent', ts: 0,
    createsCycle: false, internal: false,
    // Systems frame as systems; files and infrastructure frame as themselves.
    ...(change.group === 'systems' ? { focusSystemIds: change.focusIds } : { focusFileIds: change.focusIds }),
    evidence: [],
  }))
  return { ...summary, claims }
}
