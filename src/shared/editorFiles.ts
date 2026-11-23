import type { ProjectConfig } from './types'

export const STANDALONE_EDITOR = 'standalone-files'
export const MAX_EDITOR_FILE_BYTES = 8 << 20

export interface EditorFile {
  kind: 'project' | 'standalone'
  path: string
  relPath: string
}

export interface EditorDirectoryEntry {
  name: string
  file: EditorFile
  isDirectory: boolean
}

export type EditorOpenRequest =
  | { project: ProjectConfig; file?: EditorFile }
  | { project: null; file: EditorFile }

export interface FileSource {
  fileId: string
  relPath: string
  language: string
  lineCount: number
  content: string
  hash: string
  editable: boolean
}

export type SaveSourceResult =
  | { status: 'saved'; source: FileSource }
  | { status: 'conflict'; current: FileSource }
  | { status: 'failed'; error: string }

export function editorPathKey(path: string): string {
  const slashed = path.replace(/\\/g, '/')
  return /^[A-Za-z]:\//.test(slashed) || path.startsWith('\\\\') ? slashed.toLowerCase() : path
}

export function editorFileId(file: EditorFile): string {
  return `disk:${editorPathKey(file.path)}`
}
