import { createHash } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import type { CanvasSnapshot, DbFile } from '../../src/shared/types.ts'
import type { DesktopTarget, ExplorerItem, ExplorerPage, SourcePage } from '../../src/shared/remote/explorer.ts'
import { changeStatus, type CheckoutChange, type GitFileStatus } from '../../src/shared/checkoutChange.ts'
import type { ArchdCall } from '../engines/deliveryEngine.ts'

type Index = Pick<CanvasSnapshot, 'files' | 'systems'> & { branch?: string; unindexed?: boolean; changes: Map<string, GitFileStatus> }
type Input = Record<string, unknown>
const limit = 1024 * 1024
const unsorted = 'unsorted:'
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function safe(relative: string) {
  return relative && relative.length <= 1024 && !/[\\:\x00-\x1f]/.test(relative)
    && relative.split('/').every(part => part && !/^(?:\.{1,2}|\.git|\.ssh|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|.*\.(?:pem|p12|key))$/i.test(part))
}

// Always resolve a snapshot entry under the *current* project root. Never open a
// path supplied by the phone. A replaced symlink must not leave the checkout.
type ProjectRoot = { original: string; canonical: string }
async function contents(root: ProjectRoot, file: DbFile) {
  const candidate = path.resolve(root.canonical, file.relPath)
  // The index can retain the opened root's spelling. Accept that alias only
  // at the root and continue checking every child against the canonical path.
  if (file.path && path.relative(file.path, candidate)
    && path.relative(file.path, path.resolve(root.original, file.relPath))) return
  const canonical = await realpath(candidate)
  if (path.relative(candidate, canonical)) return
  const info = await stat(canonical)
  if (!info.isFile() || info.size > limit) return
  const handle = await open(canonical, 'r')
  try {
    const current = await handle.stat()
    if (info.dev !== current.dev || info.ino !== current.ino || current.size > limit) return
    const bytes = Buffer.alloc(current.size)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== bytes.length || bytes.includes(0) || !isUtf8(bytes)) return
    return bytes.toString('utf8')
  } finally {
    await handle.close()
  }
}

function entry(file: DbFile): Extract<ExplorerItem, { kind: 'file' }> {
  return { kind: 'file', key: 'file:' + file.id, name: path.posix.basename(file.relPath), source: { relPath: file.relPath } }
}

function children(index: Index, input: Input, offset: number): ExplorerPage {
  const parent = typeof input.parent === 'string' ? input.parent : ''
  const rows: ExplorerItem[] = []
  if (input.view === 'systems') {
    for (const system of index.systems) {
      if ((system.parentId ?? '') === parent) rows.push({ kind: 'system', name: system.name.slice(0, 250), key: system.id })
    }
    if (!parent && index.files.some(file => !file.systemId)) rows.push({ kind: 'system', key: unsorted, name: 'Unsorted' })
    for (const file of index.files) if ((file.systemId || unsorted) === parent) rows.push(entry(file))
  } else {
    const folders = new Set<string>()
    const prefix = parent ? parent + '/' : ''
    for (const file of index.files) {
      if (!file.relPath.startsWith(prefix)) continue
      const rest = file.relPath.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash < 0) rows.push(entry(file))
      else folders.add(rest.slice(0, slash))
    }
    for (const name of folders) rows.push({ kind: 'folder', key: prefix + name, name })
  }
  rows.sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file') || order.compare(a.name, b.name))
  const items = rows.slice(offset, offset + 48)
  const next = offset + items.length
  for (const item of items) {
    if (item.kind !== 'file') continue
    const status = index.changes.get(item.source.relPath)
    if (status) item.status = status
  }
  return { items, ...(index.branch ? { branch: index.branch } : {}), ...(index.unindexed ? { unindexed: true } : {}), ...(next < rows.length ? { next } : {}) }
}

// One match per file. Bound both the work per request and the size of the reply.
async function search(files: DbFile[], root: ProjectRoot, query: string, offset: number): Promise<ExplorerPage> {
  const items: ExplorerItem[] = []
  const end = Math.min(files.length, offset + 256)
  let i = offset
  while (i < end && items.length < 24) {
    const batch = files.slice(i, Math.min(i + 8, end))
    const matches = await Promise.all(batch.map(async file => {
      const item = entry(file)
      if (file.relPath.toLowerCase().includes(query)) return item
      const source = await contents(root, file).catch(() => undefined)
      if (!source) return
      const hit = source.toLowerCase().indexOf(query)
      if (hit < 0) return
      item.source.lineStart = source.slice(0, hit).split('\n').length
      item.snippet = source.slice(Math.max(source.lastIndexOf('\n', hit) + 1, hit - 32), hit + 96).split('\n')[0].trim()
      return item
    }))
    for (const item of matches) if (item) items.push(item)
    i += batch.length
  }
  return { items, ...(i < files.length ? { next: i } : {}) }
}

function page(relPath: string, source: string, start: number): SourcePage {
  const all = source.split(/\r?\n/)
  if (all.length > 1 && !all.at(-1)) all.pop()
  const lines: string[] = []
  const clipped: number[] = []
  start = Math.min(start, all.length)
  let size = 0
  for (let i = start - 1; i < all.length && lines.length < 120 && size < 24000; i++) {
    const line = all[i]
    if (line.length > 2048) clipped.push(i + 1)
    lines.push(line.slice(0, 2048))
    size += lines.at(-1)!.length
  }
  let previous = start
  let before = 0
  while (previous > 1 && start - previous < 120 && before < 24000) {
    previous--
    before += Math.min(all[previous - 1].length, 2048)
  }
  const version = createHash('sha256').update(source).digest('hex')
  return { relPath, version, start, lines, total: all.length, clipped, ...(previous < start ? { previous } : {}) }
}

export class ProjectExplorer {
  private readonly archd: ArchdCall
  private cached?: { workspace: string; at: number; index: Promise<Index> }

  constructor(archd: ArchdCall) { this.archd = archd }

  private async load(workspace: string): Promise<Index> {
    const { status, body } = await this.archd('/api/snapshot/' + encodeURIComponent(workspace))
    if (status !== 200 || !Array.isArray(body?.files) || (body.workspaceId && body.workspaceId !== workspace)) throw Error()
    const files = (body.files as DbFile[]).map(file => ({ ...file, relPath: file.relPath.replace(/\\/g, '/') }))
      .filter(file => safe(file.relPath))
    const index: Index = { files, systems: body.systems ?? [], changes: new Map() }
    // Asking for a project this computer never indexed answers with a new, empty map.
    if (!files.length && !index.systems.length) {
      const scope = await this.archd('/api/workspace-scope/' + encodeURIComponent(workspace)).catch(() => undefined)
      if (scope?.status === 200 && scope.body?.indexed === false) index.unindexed = true
    }
    // The same read-only decoration as the desktop tree. Non-Git projects
    // and folders containing several repositories have no single branch.
    const git = await this.archd('/api/checkouts/changes?workspace=' + encodeURIComponent(workspace)).catch(() => undefined)
    if (git?.status === 200 && Array.isArray(git.body?.files)) {
      if (typeof git.body.branch === 'string') index.branch = git.body.branch
      for (const change of git.body.files as CheckoutChange[]) {
        const status = changeStatus(change)
        if (status) index.changes.set(change.path, status)
      }
    }
    return index
  }

  async run(op: string, workspace: string, projectRoot: string, input: Input): Promise<ExplorerPage | SourcePage | NonNullable<DesktopTarget['file']>> {
    if (!this.cached || this.cached.workspace !== workspace || Date.now() - this.cached.at > 15000) {
      const index = this.load(workspace)
      this.cached = { workspace, at: Date.now(), index }
      const forget = () => { if (this.cached?.index === index) delete this.cached }
      // Look again next time while there is nothing to show: it may be indexing now.
      index.then(value => { if (value.unindexed) forget() }, forget)
    }
    const index = await this.cached.index
    const offset = typeof input.offset === 'number' && Number.isSafeInteger(input.offset) && input.offset > 0 ? input.offset : 0
    if (op === 'explorer.list') return children(index, input, offset)
    const root = { original: projectRoot, canonical: await realpath(projectRoot) }
    if (op === 'explorer.search') {
      if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 120) throw Error()
      // Path matches anywhere in the project come before the first batch of disk reads.
      const query = input.query.trim().toLowerCase()
      const names: DbFile[] = []
      const rest: DbFile[] = []
      for (const file of index.files) (file.relPath.toLowerCase().includes(query) ? names : rest).push(file)
      return search(names.concat(rest), root, query, offset)
    }
    const file = index.files.find(item => item.relPath === input.relPath)
    const source = file && await contents(root, file)
    if (!file || source === undefined) throw Error()
    const line = (value: unknown) => {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw Error()
      return value
    }
    if (op === 'explorer.read') return page(file.relPath, source, line(input.start ?? 1))
    const target = { fileId: file.id, relPath: file.relPath }
    if (input.lineStart === undefined) return target
    const lineStart = line(input.lineStart)
    const lineEnd = line(input.lineEnd ?? lineStart)
    if (lineEnd < lineStart || lineEnd > source.split('\n').length) throw Error()
    return { ...target, lineStart, lineEnd }
  }
}
