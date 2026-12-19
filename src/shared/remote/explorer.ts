import type { GitFileStatus } from '../checkoutChange.ts'

/** Paths are relative to the paired project. Only the desktop resolves file IDs. */
export interface SourceRef {
  relPath: string
  lineStart?: number
  lineEnd?: number
}

export interface DesktopTarget {
  workspaceId: string
  threadId: string
  ticket?: string
  file?: SourceRef & { fileId: string }
}

export type ExplorerView = 'systems' | 'files'
export type ExplorerItem =
  | { kind: 'folder' | 'system'; key: string; name: string }
  | { kind: 'file'; key: string; name: string; source: SourceRef; snippet?: string; status?: GitFileStatus }

export interface ExplorerPage {
  branch?: string
  items: ExplorerItem[]
  next?: number
}

export interface SourcePage {
  relPath: string
  start: number
  lines: string[]
  total: number
  clipped: number[]
  previous?: number
}

export function sourceLabel(ref: SourceRef) {
  return ref.relPath + (ref.lineStart ? ':' + ref.lineStart + (ref.lineEnd && ref.lineEnd !== ref.lineStart ? '-' + ref.lineEnd : '') : '')
}

export function selectLines(ref: SourceRef, line: number): SourceRef {
  if (ref.lineStart && !ref.lineEnd) {
    if (ref.lineStart === line) return { relPath: ref.relPath }
    return { relPath: ref.relPath, lineStart: Math.min(ref.lineStart, line), lineEnd: Math.max(ref.lineStart, line) }
  }
  return { relPath: ref.relPath, lineStart: line }
}
