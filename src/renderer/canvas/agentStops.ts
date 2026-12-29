import type { AgentDoing, AgentStepWork } from '../../shared/agentFileActivity.ts'
import type { DbFile, DbSystem } from '../../shared/types.ts'
import type { AgentCursorVerb } from './agentCursors.ts'

/**
 * Where an agent's work is on the map, and the words for it.
 *
 * A step names files the way its agent wrote them: a full path, a path in its
 * own checkout, a folder, a pattern, the end of a path inside a script. Here
 * each is found among the project's files, and one or more steps taken
 * together become one stop: at most one place, and one short phrase.
 */

/** A step's work, or a map call's: the systems and other nodes it named. */
export interface AgentWork extends AgentStepWork { nodes?: string[] }
/** Work with the folder its relative paths start from. */
export interface PlacedWork { work: AgentWork; rootPath?: string }

export interface AgentStop {
  verb: AgentCursorVerb
  /** "Editing", then "3 files in 2 systems". */
  lead: string
  rest: string
  /** `rest` is only the name of the place itself, which the map may already show. */
  sole?: boolean
  /** The node it is at: a file, or the system that holds everything it touches. */
  place?: string
  /** The files' names, for the pointer's details. */
  files: string[]
  /** Paths it changes, from the project's folder. */
  changes: string[]
  /** Files being made that the map does not have yet. */
  pending?: { paths: string[]; rootPath?: string }
}

export interface StopMap {
  systems: readonly DbSystem[]
  files: readonly DbFile[]
  infraNodes?: ReadonlyArray<{ id: string; name: string }>
}

interface FileIndex { path: Map<string, DbFile>; rel: Map<string, DbFile>; name: Map<string, DbFile[]>; folder: Map<string, DbFile[]>; fold: boolean }
const indexes = new WeakMap<readonly DbFile[], FileIndex>()
const windowsPath = (path: string) => /^[a-z]:[\\/]|^\\\\/i.test(path)
/** A whole path, also with the home folder written `~`, as steps are shown. */
export const isAbsolute = (path: string) => /^~?[\\/]/.test(path) || windowsPath(path)

function indexOf(files: readonly DbFile[]): FileIndex {
  const known = indexes.get(files)
  if (known) return known
  const fold = files.some(file => windowsPath(file.path))
  const index: FileIndex = { path: new Map(), rel: new Map(), name: new Map(), folder: new Map(), fold }
  for (const file of files) {
    const rel = keyOf(file.relPath, fold), parts = rel.split('/')
    index.path.set(keyOf(file.path, fold), file)
    index.rel.set(rel, file)
    const name = parts.pop()!
    index.name.set(name, [...index.name.get(name) ?? [], file])
    for (let depth = parts.length; depth > 0; depth--) {
      const folder = parts.slice(0, depth).join('/'), held = index.folder.get(folder)
      if (held) held.push(file)
      else index.folder.set(folder, [file])
    }
  }
  indexes.set(files, index)
  return index
}

function keyOf(path: string, fold: boolean): string {
  const plain = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  return fold ? plain.toLowerCase() : plain
}

/** A shell pattern as an expression over a whole path from the project's folder. */
function patternOf(glob: string): RegExp | undefined {
  const source = glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0001').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0001/g, '(?:.*/)?')
  try { return new RegExp(`^${source}$`) } catch { return undefined }
}

/** The project's files a path stands for: one, a folder's, a pattern's, or none. */
export function findFiles(files: readonly DbFile[], path: string, rootPath?: string, loose = false): { files: DbFile[]; folder?: true; within?: string } {
  const index = indexOf(files), full = keyOf(path, index.fold)
  if (!full) return { files: [] }
  let rel: string | undefined = full
  if (isAbsolute(path)) {
    const exact = index.path.get(full)
    if (exact) return { files: [exact], within: exact.relPath }
    const root = rootPath && keyOf(rootPath, index.fold)
    rel = root && full.startsWith(`${root}/`) ? full.slice(root.length + 1) : undefined
    // Another checkout of this project holds the same files at the same places.
    if (rel === undefined) for (let at = full.indexOf('/'); at >= 0; at = full.indexOf('/', at + 1)) {
      const tail = full.slice(at + 1), file = tail.includes('/') ? index.rel.get(tail) : undefined
      if (file) return { files: [file], within: file.relPath }
    }
    if (rel === undefined) return { files: [] }
  }
  if (rel.startsWith('../')) return { files: [] }
  const file = index.rel.get(rel)
  if (file) return { files: [file], within: rel }
  const folder = index.folder.get(rel)
  if (folder) return { files: folder, folder: true, within: rel }
  if (/[*?[]/.test(rel)) {
    const pattern = patternOf(rel)
    return { files: pattern ? files.filter(item => pattern.test(keyOf(item.relPath, index.fold))) : [], within: rel }
  }
  if (loose) {
    // Written inside a script, it may be only the end of a path: taken when just one file ends so.
    const ends = (index.name.get(rel.split('/').at(-1)!) ?? []).filter(item => `/${keyOf(item.relPath, index.fold)}`.endsWith(`/${rel}`))
    if (ends.length === 1) return { files: ends, within: ends[0].relPath }
  }
  return { files: [], within: rel }
}

/** The system a file the map does not have yet will land in: that of the nearest folder above it with files. */
function nearSystem(files: readonly DbFile[], shown: (file: DbFile) => boolean, path: string): string | undefined {
  const index = indexOf(files), parts = keyOf(path, index.fold).split('/')
  for (let depth = parts.length - 1; depth > 0; depth--) {
    const near = index.folder.get(parts.slice(0, depth).join('/'))?.find(shown)
    if (near) return near.systemId!
  }
  return undefined
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
/** A path someone would call a file, not an argument that looks like one. */
const FILE_NAME = /^[\w .@()~+$[\]-]{1,120}\.[a-z]\w{0,9}$/i

/** What a kind of work is called when it is not a place, the most telling first. */
const PLAIN: ReadonlyArray<[AgentDoing, string]> = [
  ['team', 'Starting an agent'], ['message', 'Messaging an agent'], ['app', 'Working in an app'], ['tests', 'Running tests'], ['commit', 'Committing'],
  ['picture', 'Looking at a picture'], ['web', 'Reading the web'], ['map-write', 'Updating the map'], ['map', 'Reading the map'], ['agents', 'Checking on agents'],
  ['wait', 'Waiting'], ['search', 'Searching the project'], ['run', 'Running a command'], ['git', 'Checking git'], ['list', 'Looking through the project'], ['stop', 'Stopping a command'],
]

/** What one or more steps amount to. Nothing when they are not worth telling. */
export function stopFor(works: readonly PlacedWork[], map: StopMap): AgentStop | undefined {
  const systems = new Map(map.systems.map(system => [system.id, system]))
  const shown = (file: DbFile) => !!file.systemId && systems.has(file.systemId)
  const chain = (id: string | null | undefined) => {
    const up: string[] = []
    for (let at = id; at && systems.has(at) && !up.includes(at); at = systems.get(at)!.parentId) up.unshift(at)
    return up
  }
  /** The deepest system holding all of these, or else the most of them. */
  const holding = (ids: Array<string | null | undefined>): string | undefined => {
    const chains = ids.map(chain).filter(item => item.length)
    if (!chains.length) return undefined
    let at: string | undefined
    for (let depth = 0; chains.every(item => item[depth] && item[depth] === chains[0][depth]); depth++) at = chains[0][depth]
    if (at) return at
    const counts = new Map<string, number>()
    for (const [top] of chains) counts.set(top, (counts.get(top) ?? 0) + 1)
    const top = [...counts].sort((a, b) => b[1] - a[1])[0][0]
    return holding(ids.filter(id => chain(id)[0] === top))
  }
  const placeOf = (files: DbFile[]) => files.length === 1 ? shown(files[0]) ? files[0].id : undefined : holding(files.map(file => file.systemId))

  const edit = new Map<string, DbFile>(), read = new Map<string, DbFile>(), look = new Map<string, DbFile>()
  const fresh: Array<{ path: string; rootPath?: string; near?: string }> = [], changes = new Set<string>(), nodes: string[] = []
  /** A file the map does not have: named, and nowhere to go. */
  let doc: string | undefined, outside: string | undefined
  for (const { work, rootPath } of works) {
    for (const named of work.files) {
      const found = findFiles(map.files, named.path, rootPath, named.loose)
      if (named.operation === 'write' && found.within) {
        // A folder or a pattern changes what it holds.
        if (found.files.length) for (const file of found.files) changes.add(file.relPath)
        else if (!named.loose && FILE_NAME.test(nameOf(named.path)) && !/[*?]/.test(named.path)) {
          changes.add(found.within)
          fresh.push({ path: named.path, rootPath, near: nearSystem(map.files, shown, found.within) })
        }
      }
      const into = found.folder || named.operation === 'look' ? look : named.operation === 'write' ? edit : read
      for (const file of found.files) into.set(file.id, file)
      if (!found.files.length && named.operation === 'read' && !named.loose && FILE_NAME.test(nameOf(named.path))) doc ??= nameOf(named.path)
      // Where a command sends its output is not what it is doing; an edit is.
      if (!found.files.length && !found.within && named.operation === 'write' && !work.does.length && FILE_NAME.test(nameOf(named.path))) outside ??= nameOf(named.path)
    }
    nodes.push(...work.nodes ?? [])
  }
  const does = new Set(works.flatMap(({ work }) => work.does))
  const base = { files: [] as string[], changes: [...changes] }
  const some = (verb: AgentCursorVerb, lead: string, all: Map<string, DbFile>): AgentStop => {
    const files = [...all.values()], tops = new Set(files.map(file => chain(file.systemId)[0]).filter(Boolean)).size
    return { ...base, verb, lead, place: placeOf(files), files: files.map(file => nameOf(file.relPath)),
      ...(files.length === 1 ? { rest: nameOf(files[0].relPath), sole: true } : { rest: plural(files.length, 'file') + (tops > 1 ? ` in ${tops} systems` : '') }) }
  }
  if (edit.size) return some('editing', 'Editing', edit)

  const files = new Map(map.files.map(file => [file.id, file])), infra = new Map((map.infraNodes ?? []).map(node => [node.id, node]))
  const named = [...new Set(nodes)].filter(id => systems.has(id) || files.has(id) || infra.has(id))
  if (named.length) {
    const writes = does.has('map-write')
    const place = named.length === 1 ? named[0] : holding(named.map(id => systems.has(id) ? id : files.get(id)?.systemId)) ?? named.find(id => infra.has(id))
    const only = named.length === 1 ? systems.get(named[0])?.name ?? infra.get(named[0])?.name ?? nameOf(files.get(named[0])!.relPath) : undefined
    return { ...base, verb: writes ? 'updating' : 'reading', lead: writes ? 'Updating' : 'Reading', place, ...(only ? { rest: only, sole: true } : { rest: 'the map' }) }
  }
  if (fresh.length) return { ...base, verb: 'adding', lead: 'Adding', rest: fresh.length === 1 ? nameOf(fresh[0].path) : plural(fresh.length, 'file'),
    place: holding(fresh.map(item => item.near)), files: fresh.map(item => nameOf(item.path)), pending: { paths: fresh.map(item => item.path), rootPath: fresh[0].rootPath } }
  if (read.size) return some('reading', 'Reading', read)
  // Looking through most of the project is not a place.
  if (look.size && look.size < map.files.length * 0.5) {
    const at = [...look.values()], place = placeOf(at)
    if (place) return { ...base, verb: 'searching', lead: 'Searching', place, rest: at.length === 1 ? nameOf(at[0].relPath) : systems.get(place)?.name ?? plural(at.length, 'file'), sole: true }
  }
  if (outside) return { ...base, verb: 'editing', lead: 'Editing', rest: outside }
  if (doc) return { ...base, verb: 'reading', lead: 'Reading', rest: doc }
  const plain = PLAIN.find(([kind]) => does.has(kind))
  if (!plain) return undefined
  const app = plain[0] === 'app' ? works.find(({ work }) => work.label)?.work.label : undefined
  const words = app ? `Working in ${app}` : plain[1]
  return { ...base, verb: plain[0] === 'map-write' ? 'updating' : plain[0] === 'map' ? 'reading' : 'working', lead: words, rest: '' }
}
