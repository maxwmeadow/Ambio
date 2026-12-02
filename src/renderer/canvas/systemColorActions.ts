import { useGraphStore } from '../store/graphStore'
import { raiseFailure } from '../store/interruptionStore.ts'
import { apiSetSystemColor } from './arcdApi.ts'
import { normalizeHexColor } from './systemColors.ts'
import { pushUndo, type UndoEntry } from './undoStack.ts'

function setLocalSystemColor(systemId: string, color: string | null): void {
  useGraphStore.setState(state => ({
    systems: state.systems.map(system =>
      system.id === systemId ? { ...system, color } : system
    ),
  }))
}

/** Update the local scene immediately while dragging the color wheel, without saving yet. */
export function previewSystemColor(systemId: string, color: string | null): void {
  setLocalSystemColor(systemId, color ? (normalizeHexColor(color) ?? color) : null)
}

/**
 * Save a system's custom color as presentation data (Ctrl+Z undoable, outside Review Changes).
 * Pass `priorColorOverride` when a live preview already mutated local store state.
 */
export async function commitSystemColor(
  workspaceId: string,
  systemId: string,
  nextRaw: string | null,
  priorColorOverride?: string | null,
): Promise<boolean> {
  const next = nextRaw ? normalizeHexColor(nextRaw) : null
  if (nextRaw && !next) return false

  const store = useGraphStore.getState()
  const system = store.systems.find(candidate => candidate.id === systemId)
  if (!system) return false

  const previous = priorColorOverride !== undefined ? priorColorOverride : (system.color ?? null)
  if (previous === next) {
    setLocalSystemColor(systemId, next)
    return true
  }

  const label = next ? `Color ${system.name}` : `Reset ${system.name} color`
  const apply = async (targetColor: string | null, revertTo: string | null) => {
    setLocalSystemColor(systemId, targetColor)
    try {
      await apiSetSystemColor(workspaceId, systemId, targetColor)
    } catch (error) {
      setLocalSystemColor(systemId, revertTo)
      raiseFailure('system-color', 'Could not update system color', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  try {
    await apply(next, previous)
    const entry: UndoEntry = {
      label,
      undo: () => apply(previous, next),
      redo: () => apply(next, previous),
    }
    pushUndo(entry)
    return true
  } catch {
    return false
  }
}
