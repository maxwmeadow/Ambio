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
  /** The computer has no index of this project yet, so an empty page doesn't mean an empty project. */
  unindexed?: boolean
}

export interface SourcePage {
  /** Older desktop hosts only report the line count. */
  version?: string
  relPath: string
  start: number
  lines: string[]
  total: number
  clipped: number[]
  previous?: number
}

export interface SourceRow { number: number; text: string; clipped: boolean }
export interface SourceWindow {
  file: string
  version?: string
  total: number
  previous?: number
  next?: number
  rows: SourceRow[]
}

/** Keep the current line anchored when adding context before a search hit.
 * An earlier page can extend past the hit, so only take its unseen lines.
 * Never stitch two versions of a file being edited by an agent together. */
export function extendSource(current: SourceWindow | undefined, page: SourcePage): SourceWindow | undefined {
  const end = page.start + page.lines.length
  const rows = page.lines.map((text, i) => ({ number: page.start + i, text, clipped: page.clipped.includes(page.start + i) }))
  if (!rows.length || page.start < 1 || end - 1 > page.total) return
  const next = end <= page.total ? end : undefined
  if (!current) return { file: page.relPath, version: page.version, total: page.total, previous: page.previous, next, rows }
  if (current.file !== page.relPath || current.total !== page.total || current.version !== page.version) return
  if (page.start === current.next) return { ...current, rows: current.rows.concat(rows), next }
  const first = current.rows[0].number
  if (page.start !== current.previous || end < first || page.start >= first) return
  return { ...current, rows: rows.slice(0, first - page.start).concat(current.rows), previous: page.previous }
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
