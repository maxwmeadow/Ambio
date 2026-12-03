/**
 * The architecture map as an agent reads it: an outline that fits a budget,
 * lookup by word or by file, and one system in detail.
 *
 * Agents mostly arrive with a file or a word, not at the root, so the map is
 * addressed by path ("Platform API > Billing") rather than by ID: every line
 * an agent reads is also something it can pass back. A whole map of hundreds
 * of systems never goes out at once; the outline shows as many levels as fit
 * and says how much is folded (DECISIONS 2026-11-19).
 */

export interface MapSystem { id: string; name: string; parentId: string | null; description?: string | null; color?: string | null }
export interface MapFile { id: string; path: string; systemId: string | null; location?: 'Unsorted' | 'Documents' | 'Floor' }
export interface MapHost { id: string; name: string; subtitle?: string | null; parentId?: string | null }
export interface MapInput {
  systems: MapSystem[]
  files: MapFile[]
  unsortedCount?: number
  hosts?: MapHost[]
  /** Top-level system ID -> the host it deploys to. */
  hostOf?: Map<string, string>
}

/** About 1,500 tokens at ~3.6 characters a token. */
export const OUTLINE_BUDGET = 5400
export const SEPARATOR = ' > '

type Entry = { kind: 'system'; system: MapSystem } | { kind: 'host'; host: MapHost }

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
const oneLine = (text: string | null | undefined, max = 140) => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}
/** A description that only repeats the name says nothing. */
const describes = (system: MapSystem) => !!system.description && system.description.trim().toLowerCase() !== system.name.trim().toLowerCase()
const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')

export class MapIndex {
  readonly systems = new Map<string, MapSystem>()
  readonly hosts = new Map<string, MapHost>()
  private readonly children = new Map<string, MapSystem[]>()
  private readonly roots: MapSystem[] = []
  private readonly directFiles = new Map<string, MapFile[]>()
  private readonly totals = new Map<string, number>()
  private readonly paths = new Map<string, string>()
  private readonly byPath = new Map<string, string[]>()
  private readonly hostChildren = new Map<string, Entry[]>()
  private readonly topEntries: Entry[] = []
  readonly files: MapFile[]
  private readonly unsortedCount?: number
  private readonly sourceCount: number

  constructor(input: MapInput) {
    for (const system of input.systems) this.systems.set(system.id, system)
    const byName = (a: MapSystem, b: MapSystem) => a.name.localeCompare(b.name)
    for (const system of [...input.systems].sort(byName)) {
      const parent = system.parentId && this.systems.has(system.parentId) ? system.parentId : null
      if (parent) this.children.set(parent, [...(this.children.get(parent) ?? []), system])
      else this.roots.push(system)
    }
    this.files = input.files
    this.unsortedCount = input.unsortedCount
    this.sourceCount = input.files.filter(file => file.location !== 'Documents').length
    for (const file of input.files) {
      if (file.systemId && this.systems.has(file.systemId)) this.directFiles.set(file.systemId, [...(this.directFiles.get(file.systemId) ?? []), file])
    }
    for (const list of this.directFiles.values()) list.sort((a, b) => a.path.localeCompare(b.path))
    const total = (id: string, seen: Set<string>): number => {
      if (this.totals.has(id)) return this.totals.get(id)!
      if (seen.has(id)) return 0
      seen.add(id)
      const sum = (this.directFiles.get(id)?.length ?? 0) + (this.children.get(id) ?? []).reduce((n, child) => n + total(child.id, seen), 0)
      this.totals.set(id, sum)
      return sum
    }
    for (const system of input.systems) total(system.id, new Set())

    // Paths; two systems with the same path keep apart by a short ID suffix.
    const walk = (system: MapSystem, prefix: string, seen: Set<string>) => {
      if (seen.has(system.id)) return
      seen.add(system.id)
      const path = prefix ? `${prefix}${SEPARATOR}${system.name}` : system.name
      this.paths.set(system.id, path)
      for (const child of this.children.get(system.id) ?? []) walk(child, path, seen)
    }
    const seen = new Set<string>()
    for (const root of this.roots) walk(root, '', seen)
    const counts = new Map<string, number>()
    for (const path of this.paths.values()) counts.set(path.toLowerCase(), (counts.get(path.toLowerCase()) ?? 0) + 1)
    for (const [id, path] of this.paths) {
      const unique = counts.get(path.toLowerCase())! > 1 ? `${path} (${id.slice(0, 8)})` : path
      this.paths.set(id, unique)
      this.byPath.set(unique.toLowerCase(), [...(this.byPath.get(unique.toLowerCase()) ?? []), id])
    }

    // Hosts are frames: nested hosts, then the top-level systems they deploy.
    for (const host of input.hosts ?? []) this.hosts.set(host.id, host)
    const hostedRoots = new Set<string>()
    for (const host of [...this.hosts.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const parent = host.parentId && this.hosts.has(host.parentId) ? host.parentId : null
      const entry: Entry = { kind: 'host', host }
      if (parent) this.hostChildren.set(parent, [...(this.hostChildren.get(parent) ?? []), entry])
      else this.topEntries.push(entry)
    }
    for (const root of this.roots) {
      const host = input.hostOf?.get(root.id)
      if (host && this.hosts.has(host)) {
        this.hostChildren.set(host, [...(this.hostChildren.get(host) ?? []), { kind: 'system', system: root }])
        hostedRoots.add(root.id)
      }
    }
    // A host with nothing on it is not worth a line in the outline.
    const holds = (entry: Entry): boolean => entry.kind === 'system' || (this.hostChildren.get(entry.host.id) ?? []).some(holds)
    this.topEntries.splice(0, this.topEntries.length, ...this.topEntries.filter(holds))
    for (const root of this.roots) if (!hostedRoots.has(root.id)) this.topEntries.push({ kind: 'system', system: root })
  }

  pathOf(id: string): string { return this.paths.get(id) ?? id }
  fileCount(id: string): number { return this.totals.get(id) ?? 0 }
  subsystems(id: string): MapSystem[] { return this.children.get(id) ?? [] }
  filesIn(id: string): MapFile[] { return this.directFiles.get(id) ?? [] }

  /** Every system ID inside this one, itself included. */
  subtree(id: string): string[] {
    const out: string[] = []
    const visit = (current: string) => {
      if (out.includes(current)) return
      out.push(current)
      for (const child of this.children.get(current) ?? []) visit(child.id)
    }
    visit(id)
    return out
  }

  /**
   * A system by path, by a path's last parts ("Billing" or "API > Billing"
   * when that is unique), or by ID. Throws with the candidates when it is
   * ambiguous, and with the nearest names when nothing matches.
   */
  resolve(ref: string): MapSystem {
    const wanted = ref.trim()
    if (this.systems.has(wanted)) return this.systems.get(wanted)!
    const key = wanted.toLowerCase().split(/\s*>\s*/).join(SEPARATOR)
    const exact = this.byPath.get(key)
    if (exact?.length === 1) return this.systems.get(exact[0])!
    const tail = [...this.paths].filter(([, path]) => {
      const lower = path.toLowerCase()
      return lower === key || lower.endsWith(`${SEPARATOR}${key}`)
    })
    if (tail.length === 1) return this.systems.get(tail[0][0])!
    if (tail.length > 1) throw new Error(`"${ref}" matches ${tail.length} systems: ${tail.slice(0, 8).map(([, path]) => path).join('; ')}. Use the full path.`)
    const near = this.findSystems(wanted.split(/\s*>\s*/).pop() ?? wanted, 5)
    throw new Error(`No system "${ref}".${near.length ? ` Did you mean: ${near.map(system => this.pathOf(system.id)).join('; ')}?` : ''} get_architecture scope "find" searches by word.`)
  }

  /** A host by name or ID. */
  resolveHost(ref: string): MapHost | undefined {
    const wanted = ref.trim().toLowerCase().replace(/^host\s+/, '')
    return this.hosts.get(ref.trim()) ?? [...this.hosts.values()].find(host => host.name.toLowerCase() === wanted)
  }

  /**
   * The outline: breadth-first from the top (or from `at`), a whole level at
   * a time while the next level fits the budget. A folded system says how
   * much it holds; files are listed only once every system below is shown.
   */
  outline(at?: string, budget = OUTLINE_BUDGET): string {
    let start: Entry[]
    let header: string
    if (at) {
      const host = this.resolveHost(at)
      if (host) {
        start = this.hostChildren.get(host.id) ?? []
        header = `Host ${hostLabel(host)}`
      } else {
        const system = this.resolve(at)
        start = this.subsystems(system.id).map(child => ({ kind: 'system', system: child }))
        header = `${this.pathOf(system.id)} (${plural(this.fileCount(system.id), 'file')}${start.length ? `, ${plural(this.subtree(system.id).length - 1, 'system')}` : ''})`
        if (describes(system)) header += `: ${oneLine(system.description, 300)}`
        // A leaf's outline is its files.
        if (!start.length) return [header, ...this.fileLines(this.filesIn(system.id), '  ', budget - header.length)].join('\n')
        const direct = this.filesIn(system.id)
        if (direct.length) header += `\n  ${plural(direct.length, 'file')} directly in it`
      }
    } else {
      start = this.topEntries
      header = `Map: ${plural(this.systems.size, 'system')}, ${plural(this.sourceCount, 'file')}.`
    }

    const footer: string[] = []
    if (!at && this.unsortedCount !== undefined) {
      footer.push(`Unsorted: ${plural(this.unsortedCount, 'file')}. Use scope "unclassified" to list them.`)
    }
    // Keep the Unsorted count in the budget even when the outline is folded.
    budget -= size(footer)
    // Reveal depth by depth; stop at the first level that would not fit.
    let depth = 1
    const base = at ? '  ' : ''
    let lines = this.render(start, depth, false, base)
    for (;;) {
      const deeper = this.render(start, depth + 1, false, base)
      if (deeper.join('\n') === lines.join('\n') || size(deeper) + header.length > budget) break
      lines = deeper
      depth += 1
    }
    // Everything shown: files fit too?
    const withFiles = this.render(start, depth, true, base)
    if (this.fullyShown(start, depth) && size(withFiles) + header.length <= budget) lines = withFiles
    if (size(lines) + header.length > budget) lines = clip(lines, budget - header.length)

    const folded = lines.some(line => line.includes(' more inside'))
    if (folded) footer.push(`Open a folded system with path "<its path>"; look one up with scope "find".`)
    return [header, ...lines, ...footer].join('\n')
  }

  private fullyShown(entries: Entry[], depth: number): boolean {
    return entries.every(entry => {
      const children = this.entryChildren(entry)
      return children.length === 0 || (depth > 1 && this.fullyShown(children, depth - 1))
    })
  }

  private entryChildren(entry: Entry): Entry[] {
    return entry.kind === 'host'
      ? this.hostChildren.get(entry.host.id) ?? []
      : this.subsystems(entry.system.id).map(system => ({ kind: 'system' as const, system }))
  }

  private render(entries: Entry[], depth: number, files: boolean, indent = '', top = true): string[] {
    const lines: string[] = []
    for (const entry of entries) {
      if (entry.kind === 'host') {
        lines.push(`${indent}Host ${hostLabel(entry.host)}`)
        if (depth > 1) lines.push(...this.render(this.entryChildren(entry), depth - 1, files, `${indent}  `, top))
        else lines.push(`${indent}  ${plural(this.entryChildren(entry).length, 'item')} more inside`)
        continue
      }
      const system = entry.system
      const subs = this.subsystems(system.id)
      const count = plural(this.fileCount(system.id), 'file')
      const open = depth > 1 && subs.length > 0
      const summary = subs.length && !open ? `${count}, ${plural(this.subtree(system.id).length - 1, 'system')} more inside` : count
      const description = top && describes(system) ? `: ${oneLine(system.description)}` : ''
      lines.push(`${indent}${system.name} (${summary})${description}`)
      if (open) lines.push(...this.render(subs.map(child => ({ kind: 'system' as const, system: child })), depth - 1, files, `${indent}  `, false))
      if (files && (open || !subs.length)) lines.push(...this.fileLines(this.filesIn(system.id), `${indent}  `))
    }
    return lines
  }

  private fileLines(files: MapFile[], indent: string, budget = Infinity): string[] {
    const lines: string[] = []
    let used = 0
    for (const [index, file] of files.entries()) {
      const line = `${indent}${file.path}`
      if (used + line.length + 1 > budget - 40) {
        lines.push(`${indent}+${plural(files.length - index, 'more file')}`)
        break
      }
      lines.push(line)
      used += line.length + 1
    }
    return lines
  }

  findSystems(query: string, limit = 20): MapSystem[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const scored: Array<[number, MapSystem]> = []
    for (const system of this.systems.values()) {
      const name = system.name.toLowerCase()
      const score = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2
        : this.pathOf(system.id).toLowerCase().includes(q) ? 4
          : (system.description ?? '').toLowerCase().includes(q) ? 3 : -1
      if (score >= 0) scored.push([score, system])
    }
    return scored.sort((a, b) => a[0] - b[0] || this.pathOf(a[1].id).localeCompare(this.pathOf(b[1].id))).slice(0, limit).map(([, system]) => system)
  }

  /** Systems and files matching a word, each with where it sits. */
  find(query: string, limit = 20): string {
    const q = query.trim().toLowerCase()
    if (!q) throw new Error('find needs query (a word) or files (paths)')
    const systems = this.findSystems(q, limit)
    const files = this.files
      .map(file => {
        const path = file.path.toLowerCase()
        const base = path.slice(path.lastIndexOf('/') + 1)
        const score = base === q || base.startsWith(`${q}.`) ? 0 : base.includes(q) ? 1 : path.includes(q) ? 2 : -1
        return [score, file] as const
      })
      .filter(([score]) => score >= 0)
      .sort((a, b) => a[0] - b[0] || a[1].path.localeCompare(b[1].path))
    const lines: string[] = []
    if (systems.length) {
      lines.push('Systems:')
      for (const system of systems) lines.push(`  ${this.pathOf(system.id)} (${plural(this.fileCount(system.id), 'file')})${describes(system) ? `: ${oneLine(system.description, 100)}` : ''}`)
    }
    if (files.length) {
      lines.push('Files:')
      for (const [, file] of files.slice(0, limit)) lines.push(`  ${file.path} in ${this.ownerText(file)}`)
      if (files.length > limit) lines.push(`  +${plural(files.length - limit, 'more file')}; narrow the word.`)
    }
    return lines.length ? lines.join('\n') : `Nothing on the map matches "${query}".`
  }

  /** Which system each file belongs to. Paths match exactly, or by a unique ending. */
  owners(paths: string[]): string {
    const byPath = new Map(this.files.map(file => [file.path.toLowerCase(), file]))
    return paths.map(raw => {
      const wanted = normalizePath(raw).toLowerCase()
      let file = byPath.get(wanted)
      if (!file) {
        const ending = this.files.filter(candidate => wanted.endsWith(`/${candidate.path.toLowerCase()}`) || candidate.path.toLowerCase().endsWith(`/${wanted}`))
        if (ending.length === 1) file = ending[0]
        else if (ending.length > 1) return `${raw}: matches ${ending.length} files (${ending.slice(0, 4).map(f => f.path).join(', ')}); give more of the path`
      }
      if (!file) return `${raw}: not indexed (new, ignored, or not source)`
      return `${file.path}: ${this.ownerText(file)}`
    }).join('\n')
  }

  private ownerText(file: MapFile): string {
    return file.location ?? (file.systemId && this.systems.has(file.systemId) ? this.pathOf(file.systemId) : 'no system yet')
  }

  hostOfSystem(id: string, hostOf?: Map<string, string>): MapHost | undefined {
    let current = this.systems.get(id)
    const seen = new Set<string>()
    while (current?.parentId && this.systems.has(current.parentId) && !seen.has(current.id)) {
      seen.add(current.id)
      current = this.systems.get(current.parentId)
    }
    const host = current && hostOf?.get(current.id)
    return host ? this.hosts.get(host) : undefined
  }
}

export interface SystemLinks {
  /** Other systems this one's files import or call, with how many links. */
  uses: Array<{ systemId: string | null; weight: number }>
  usedBy: Array<{ systemId: string | null; weight: number }>
  /** Infrastructure its files touch, by relationship. */
  infra: Array<{ name: string; kind: string }>
}

/** One system in detail: what it is, what is in it, and what it touches. */
export function systemDetail(index: MapIndex, system: MapSystem, links: SystemLinks, host?: MapHost, fileLimit = 60): string {
  const lines = [`${index.pathOf(system.id)} (${plural(index.fileCount(system.id), 'file')})`]
  if (describes(system)) lines.push(oneLine(system.description!, 600))
  if (system.color) lines.push(`Color: ${system.color}`)
  if (host) lines.push(`Deploys to: ${hostLabel(host)}`)
  const subs = index.subsystems(system.id)
  if (subs.length) lines.push(`Systems: ${subs.map(child => `${child.name} (${plural(index.fileCount(child.id), 'file')})`).join(', ')}`)
  const files = index.filesIn(system.id)
  if (files.length) {
    lines.push(subs.length ? 'Files directly in it:' : 'Files:')
    for (const file of files.slice(0, fileLimit)) lines.push(`  ${file.path}`)
    if (files.length > fileLimit) lines.push(`  +${plural(files.length - fileLimit, 'more file')}`)
  }
  const name = (id: string | null) => id && index.systems.has(id) ? index.pathOf(id) : 'files in no system'
  const linkLine = (label: string, list: SystemLinks['uses']) => {
    if (!list.length) return
    const shown = [...list].sort((a, b) => b.weight - a.weight).slice(0, 15)
    lines.push(`${label}: ${shown.map(item => `${name(item.systemId)} (${item.weight})`).join('; ')}${list.length > shown.length ? `; +${list.length - shown.length} more` : ''}`)
  }
  linkLine('Uses', links.uses)
  linkLine('Used by', links.usedBy)
  if (links.infra.length) lines.push(`Infrastructure: ${links.infra.map(item => `${item.name} (${item.kind.toLowerCase().replace(/_/g, ' ')})`).join('; ')}`)
  if (!links.uses.length && !links.usedBy.length) lines.push('No imports or calls to or from other systems.')
  return lines.join('\n')
}

/** Code links between two systems: their summed weight and how many file links make it up. */
export interface SystemPairLink { src: string | null; dst: string | null; weight: number; links: number }
/** One file-to-file link across a boundary, as evidence. */
export interface FileLink { src: string; dst: string; kind: string; weight: number }

const PAIR_LINES = 40

/**
 * What crosses system boundaries. Without a path: totals between top-level
 * systems, heaviest first. With one: what that system uses and what uses it,
 * by the other system's path, and the heaviest file links as evidence.
 */
export function crossDependencies(index: MapIndex, pairs: SystemPairLink[], at?: MapSystem, fileLinks: FileLink[] = []): string {
  const top = (id: string | null): string | null => {
    let current = id && index.systems.get(id)
    const seen = new Set<string>()
    while (current && current.parentId && index.systems.has(current.parentId) && !seen.has(current.id)) {
      seen.add(current.id)
      current = index.systems.get(current.parentId)!
    }
    return current ? current.id : null
  }
  const name = (id: string | null) => id && index.systems.has(id) ? index.pathOf(id) : 'files in no system'
  const sum = (map: Map<string, { weight: number; links: number }>, key: string, pair: SystemPairLink) => {
    const entry = map.get(key) ?? { weight: 0, links: 0 }
    entry.weight += pair.weight
    entry.links += pair.links
    map.set(key, entry)
  }
  const describe = (entry: { weight: number; links: number }) => `weight ${entry.weight}, ${entry.links} file link${entry.links === 1 ? '' : 's'}`
  const sorted = (map: Map<string, { weight: number; links: number }>) => [...map].sort((a, b) => b[1].weight - a[1].weight)

  if (!at) {
    const totals = new Map<string, { weight: number; links: number }>()
    for (const pair of pairs) {
      const from = top(pair.src), to = top(pair.dst)
      if (from === to) continue
      sum(totals, JSON.stringify([from, to]), pair)
    }
    if (!totals.size) return 'No imports or calls cross between top-level systems.'
    const rows = sorted(totals)
    const lines = ['Between top-level systems, heaviest first:']
    for (const [key, entry] of rows.slice(0, PAIR_LINES)) {
      const [from, to] = JSON.parse(key) as [string | null, string | null]
      lines.push(`  ${name(from)} uses ${name(to)} (${describe(entry)})`)
    }
    if (rows.length > PAIR_LINES) lines.push(`  +${rows.length - PAIR_LINES} lighter pairs`)
    lines.push('A system\'s own links, down to files: path "<its path>".')
    return lines.join('\n')
  }

  const inside = new Set(index.subtree(at.id))
  const uses = new Map<string, { weight: number; links: number }>()
  const usedBy = new Map<string, { weight: number; links: number }>()
  for (const pair of pairs) {
    const from = !!pair.src && inside.has(pair.src), to = !!pair.dst && inside.has(pair.dst)
    if (from && !to) sum(uses, name(pair.dst), pair)
    else if (to && !from) sum(usedBy, name(pair.src), pair)
  }
  const lines = [`${index.pathOf(at.id)} across its boundary:`]
  const block = (label: string, map: Map<string, { weight: number; links: number }>) => {
    if (!map.size) return
    lines.push(`${label}:`)
    for (const [other, entry] of sorted(map).slice(0, PAIR_LINES)) lines.push(`  ${other} (${describe(entry)})`)
    if (map.size > PAIR_LINES) lines.push(`  +${map.size - PAIR_LINES} more`)
  }
  block('Uses', uses)
  block('Used by', usedBy)
  if (!uses.size && !usedBy.size) lines.push('No imports or calls to or from other systems.')
  if (fileLinks.length) {
    lines.push('Heaviest file links:')
    for (const link of fileLinks) lines.push(`  ${link.src} -> ${link.dst} (${link.kind.toLowerCase()}, ${link.weight})`)
  }
  return lines.join('\n')
}

function hostLabel(host: MapHost): string {
  return host.subtitle ? `${host.name}: ${host.subtitle}` : host.name
}

function size(lines: string[]): number {
  return lines.reduce((n, line) => n + line.length + 1, 0)
}

/** Over budget even at one level: keep what fits and say how much is left. */
function clip(lines: string[], budget: number): string[] {
  const out: string[] = []
  let used = 0
  for (const [index, line] of lines.entries()) {
    if (used + line.length + 1 > budget - 60) {
      out.push(`+${plural(lines.length - index, 'more line')}; open a system by path, or use scope "find".`)
      break
    }
    out.push(line)
    used += line.length + 1
  }
  return out
}
