// What the Getting Started tour puts on screen so a stop can show the real
// thing instead of describing it. The person never has to do anything: the
// tour makes it, and removes it again when they move on or close the tour.
import { untakenSheetName } from '../../shared/sheetNames'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore } from '../store/sheetStore'

/** How an example sheet is recognised, including one left behind by a quit mid-tour. */
export const EXAMPLE_SHEET_PURPOSE = 'Made by the Getting Started tour. It is removed when the tour moves on.'

/** Undo whatever a demo put on screen. */
export type UndoDemo = () => Promise<void>

/**
 * Open a small example sheet with one planned system on it, so the stencils
 * and a drawing are really there. When a sheet of the person's own is already
 * open it is shown as it is, and nothing is made.
 */
export async function showExampleSheet(): Promise<UndoDemo> {
  const workspaceId = useGraphStore.getState().currentProject?.id
  const store = useSheetStore.getState()
  if (!workspaceId || store.activeSheetId) return async () => {}

  // A quit in the middle of this stop leaves its sheet behind; clear it now.
  for (const sheet of store.sheets.filter(item => item.purpose === EXAMPLE_SHEET_PURPOSE)) {
    await store.deleteSheet(workspaceId, sheet.id).catch(() => {})
  }

  const sheet = await store.createSheet(workspaceId, untakenSheetName(useSheetStore.getState().sheets, 'Example plan'), EXAMPLE_SHEET_PURPOSE, [])
  await useSheetStore.getState().openSheet(workspaceId, sheet.id, { exclusive: true })
  // Without a position it is placed in free space, like an agent's proposal.
  await useSheetStore.getState().createPlanned(workspaceId, sheet.id, { name: 'Billing', kind: 'system', shape: 'folder' }).catch(() => null)

  return async () => {
    const latest = useSheetStore.getState()
    if (latest.activeSheetId === sheet.id) await latest.openSheet(workspaceId, null)
    await latest.deleteSheet(workspaceId, sheet.id).catch(() => {})
  }
}
