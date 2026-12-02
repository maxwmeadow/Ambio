import { createHash } from 'crypto'
import { constants, promises as fs } from 'fs'
import type { FileHandle } from 'fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'path'
import { editorFileId, editorPathKey, MAX_EDITOR_FILE_BYTES, type EditorDirectoryEntry, type EditorFile, type FileSource, type SaveSourceResult } from '../src/shared/editorFiles.ts'

export function containsEditorPath(root: string, path: string): boolean {
  const inside = relative(root, path)
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
}

function fileSource(file: EditorFile, bytes: Buffer): FileSource {
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('Ambio can open UTF-8 text files. This file uses a different encoding or is binary.')
  }
  if (content.includes('\0')) throw new Error('This is a binary file. Ambio can open UTF-8 text files.')
  return {
    fileId: editorFileId(file), relPath: file.relPath, language: '',
    lineCount: content.split('\n').length, content, editable: true,
    hash: createHash('sha256').update(bytes).digest('hex'),
  }
}

async function readBytes(handle: FileHandle): Promise<Buffer> {
  const stat = await handle.stat()
  if (!stat.isFile()) throw new Error('Only regular files can be opened in Code.')
  if (stat.size > MAX_EDITOR_FILE_BYTES) throw new Error('This file is too large to open in Code (8 MB limit).')
  const bytes = Buffer.allocUnsafe(stat.size + 1)
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
    if (!bytesRead) break
    offset += bytesRead
  }
  if (offset !== stat.size) throw new Error('The file changed while Ambio was reading it. Reopen it and try again.')
  return bytes.subarray(0, offset)
}

/** Standalone paths must come from a native picker or an external launch. */
export class EditorFiles {
  private readonly selected = new Set<string>()
  private readonly saves = new Map<string, Promise<SaveSourceResult>>()

  select(path: string): EditorFile {
    this.selected.add(editorPathKey(path))
    return { kind: 'standalone', path, relPath: path }
  }

  private async resolve(file: EditorFile, projectRoot: string | null): Promise<EditorFile> {
    if (!file || typeof file.path !== 'string' || !isAbsolute(file.path)) throw new Error('Invalid file path.')
    const path = await fs.realpath(file.path)
    if (file.kind === 'standalone' && this.selected.has(editorPathKey(path)) && path === file.path) {
      return { kind: 'standalone', path, relPath: path }
    }
    if (file.kind === 'project' && projectRoot) {
      const root = await fs.realpath(projectRoot)
      if (containsEditorPath(root, path)) return { kind: 'project', path, relPath: relative(root, path) }
    }
    throw new Error('Open this file through the file picker, or open the folder that contains it.')
  }

  async list(projectRoot: string, directory: string): Promise<EditorDirectoryEntry[]> {
    const { path, relPath } = await this.resolve({ kind: 'project', path: directory, relPath: '' }, projectRoot)
    const entries = await fs.readdir(path, { withFileTypes: true })
    return entries.filter(entry => entry.name !== '.git' && (entry.isFile() || entry.isDirectory())).map(entry => {
      const child = join(path, entry.name)
      return { name: entry.name, isDirectory: entry.isDirectory(), file: { kind: 'project', path: child, relPath: join(relPath, entry.name) } }
    })
  }

  async read(file: EditorFile, projectRoot: string | null): Promise<FileSource> {
    const target = await this.resolve(file, projectRoot)
    const handle = await fs.open(target.path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    try { return fileSource(target, await readBytes(handle)) } finally { await handle.close() }
  }

  save(file: EditorFile, projectRoot: string | null, content: string, baseHash: string): Promise<SaveSourceResult> {
    return this.saveResolved(file, projectRoot, content, baseHash).catch(error => ({
      status: 'failed', error: error instanceof Error ? error.message : 'Could not save the file.',
    }))
  }

  private async saveResolved(file: EditorFile, projectRoot: string | null, content: string, baseHash: string): Promise<SaveSourceResult> {
    if (typeof content !== 'string' || typeof baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(baseHash)) throw new Error('Invalid file edit.')
    if (Buffer.byteLength(content) > MAX_EDITOR_FILE_BYTES || content.includes('\0')) throw new Error('The edit must be UTF-8 text of at most 8 MB.')
    const target = await this.resolve(file, projectRoot)
    const key = editorPathKey(target.path)
    const prior = this.saves.get(key)
    const write = async (): Promise<SaveSourceResult> => {
      const current = await this.resolve(target, projectRoot)
      const handle = await fs.open(current.path, constants.O_RDWR | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
      try {
        const disk = fileSource(current, await readBytes(handle))
        if (disk.hash !== baseHash) return { status: 'conflict', current: disk }
        const bytes = Buffer.from(content, 'utf8')
        let written = 0
        while (written < bytes.length) {
          const result = await handle.write(bytes, written, bytes.length - written, written)
          if (result.bytesWritten === 0) throw new Error(`Could not finish saving ${basename(current.path)}.`)
          written += result.bytesWritten
        }
        await handle.truncate(bytes.length)
        return { status: 'saved', source: fileSource(current, bytes) }
      } finally { await handle.close() }
    }
    const pending = prior ? prior.then(write, write) : write()
    this.saves.set(key, pending)
    try { return await pending } finally { if (this.saves.get(key) === pending) this.saves.delete(key) }
  }
}
