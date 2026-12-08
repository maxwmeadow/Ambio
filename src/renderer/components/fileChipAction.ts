/** Where a project file chip in an agent's reply takes the person on the desktop. */

export type FileChipAction =
  | { kind: 'editor'; wholeFile: boolean }
  | { kind: 'document' }
  | { kind: 'map' }

/**
 * Decide where clicking an indexed project file chip should go: lines or an
 * already-open Code view open the editor, documents without lines open in
 * Documents, mapped source files focus on the map, and unplaced files open
 * in the editor rather than failing to fly on the map.
 */
export function resolveFileChipAction(options: {
  hasLine: boolean
  editorVisible: boolean
  isDocument: boolean
  onMap: boolean
}): FileChipAction {
  if (options.hasLine || options.editorVisible) return { kind: 'editor', wholeFile: !options.hasLine }
  if (options.isDocument) return { kind: 'document' }
  if (options.onMap) return { kind: 'map' }
  return { kind: 'editor', wholeFile: true }
}
