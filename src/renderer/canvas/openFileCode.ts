import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { useGraphStore } from '../store/graphStore'
import { editorFileId, editorPathKey, type EditorFile } from '../../shared/editorFiles'

/** Open a whole file in Ambio's code editor: from a double-click or the right-click menu. */
export function openFileCode(workspaceId: string, file: { id: string; relPath: string; path?: string }): void {
  const store = useSourcePreviewStore.getState()
  const existing = file.path && store.tabs.find(tab => tab.kind === 'file' && tab.request.workspaceId === workspaceId &&
    tab.request.diskFile && editorPathKey(tab.request.diskFile.path) === editorPathKey(file.path!))
  store.open({
    ...(existing && existing.kind === 'file' ? existing.request : { fileId: file.id }),
    workspaceId,
    name: file.relPath.replace(/\\/g, '/'),
    lineStart: 1,
    wholeFile: true,
  })
}

export function openEditorFile(workspaceId: string, file: EditorFile): void {
  const graph = useGraphStore.getState()
  const indexed = file.kind === 'project' && graph.currentProject?.id === workspaceId &&
    graph.files.find(entry => editorPathKey(entry.path) === editorPathKey(file.path))
  if (indexed) { openFileCode(workspaceId, indexed); return }
  const store = useSourcePreviewStore.getState()
  store.open({ fileId: editorFileId(file), diskFile: file, workspaceId, name: file.relPath, lineStart: 1, wholeFile: true })
}
