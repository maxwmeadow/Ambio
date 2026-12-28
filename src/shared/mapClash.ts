/**
 * Map clashes: what two branches put in different places on the map, left by
 * a merge for someone to settle (archd-go/internal/api/branch_maps.go). The
 * desktop's table, the phone's screen and the agent asked to settle them all
 * read them through here, so they say the same thing.
 */

export interface MapClash {
  into: string
  from: string
  subject: 'system' | 'file'
  /** The system's ID, or the file's path. */
  id: string
  label: string
  keys: string[]
  revision: string
  /** Each side in plain words: "named Billing", "removed", "in Orders". */
  ours: string
  theirs: string
  /** For a file, the system each side puts it in. */
  oursId?: string
  theirsId?: string
}

export type ClashSide = 'ours' | 'theirs'

/** How a branch is named to a person: "agent", not "ambio/fix-login-3fa2c1". */
export function branchLabel(branch: string): string {
  if (branch.startsWith('archive:')) return `previous ${branch.slice(branch.lastIndexOf(':') + 1)}`
  if (branch.startsWith('@detached:')) return `detached at ${branch.slice(branch.lastIndexOf(':') + 1).slice(0, 8)}`
  if (branch.startsWith('@base:')) return 'project base'
  if (branch.startsWith('@')) return 'detached checkout'
  const run = /^ambio\/(.+)-[0-9a-f]{6}$/.exec(branch)
  return run ? run[1] : branch
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** What the clashes are about: "4 files", "2 systems", "3 files and 1 system". */
export function clashCount(clashes: readonly MapClash[]): string {
  const files = clashes.filter(clash => clash.subject === 'file').length, systems = clashes.length - files
  return [files ? plural(files, 'file') : '', systems ? plural(systems, 'system') : ''].filter(Boolean).join(' and ')
}

/** What is left to do, for a button: "4 files to place". */
export function clashTask(clashes: readonly MapClash[]): string {
  return `${clashCount(clashes)} to ${clashes.every(clash => clash.subject === 'file') ? 'place' : 'settle'}`
}

/** A side as a table cell says it: a file's system by its name alone. */
export function clashPlace(clash: MapClash, side: ClashSide): string {
  const words = side === 'ours' ? clash.ours : clash.theirs
  if (clash.subject === 'file') return words.startsWith('in no system') ? 'Unsorted' : words.replace(/^in /, '')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A clash's name: a file by its last part, a system by the name it has. */
export function clashName(clash: MapClash): string {
  return clash.subject === 'file' ? clash.id.split('/').pop() || clash.id : clash.label || clash.id
}

/** The clashes waiting on the map the project shows; nested repositories have one map each. */
export function waitingClashes(view: { live?: string; nested?: boolean; conflicts?: MapClash[] | null } | null | undefined): MapClash[] {
  const clashes = Array.isArray(view?.conflicts) ? view.conflicts : []
  return view?.nested ? clashes : view?.live ? clashes.filter(clash => clash.into === view.live) : []
}

/** Clashes by the merge that left them, one table each. */
export function clashGroups(clashes: readonly MapClash[]): Array<{ into: string; from: string; clashes: MapClash[] }> {
  const groups = new Map<string, { into: string; from: string; clashes: MapClash[] }>()
  for (const clash of clashes) {
    const key = `${clash.into}\n${clash.from}`
    const group = groups.get(key) ?? { into: clash.into, from: clash.from, clashes: [] }
    group.clashes.push(clash)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** What a hand-off's message starts as. The person can change it before sending. */
export function clashRequest(clashes: readonly MapClash[]): string {
  const files = clashes.every(clash => clash.subject === 'file')
  if (files) return clashes.length === 1 ? "Place this file where it belongs. Ask me if you can't tell." : "Place these files where they belong. Ask me if you can't tell."
  return "Settle these where they belong on the map. Ask me if you can't tell."
}

/** The reference a message carries: every clash open on this branch's map when it is sent. */
export function clashReference(clashes: readonly MapClash[]): string {
  return `ambio://clash/${encodeURIComponent(clashes[0]?.into ?? '')}?label=${encodeURIComponent(`Map clash, ${clashCount(clashes)}`)}`
}

/** One reference for each branch's map the clashes are on. */
export function clashReferences(clashes: readonly MapClash[]): string[] {
  return [...new Set(clashes.map(clash => clash.into))].map(into => clashReference(clashes.filter(clash => clash.into === into)))
}

/** What a clash reference is called: "Map clash, 4 files". */
export function clashLabel(reference: string): string {
  const found = /[?&]label=([^&#]*)/.exec(reference)
  try { return found ? decodeURIComponent(found[1]) : 'Map clash' } catch { return 'Map clash' }
}

/** The branch a clash reference is about, or null for any other reference. */
export function clashBranch(reference: string): string | null {
  const found = /^ambio:\/\/clash\/([^?#]+)/i.exec(reference)
  if (!found) return null
  try { return decodeURIComponent(found[1]) } catch { return null }
}

/** Whether a message's stored selection carries a clash. */
export function carriesClash(selection: string | readonly string[] | undefined): boolean {
  if (typeof selection === 'string') return selection.includes('ambio://clash/')
  return !!selection?.some(reference => clashBranch(reference) !== null)
}

/** The clashes as the agent asked to settle them reads them. */
export function clashBrief(clashes: readonly MapClash[], into: string): string {
  const open = clashes.filter(clash => clash.into === into)
  if (!open.length) return `- Map clash on ${into}: settled already. Nothing is left to place.`
  return clashGroups(open).map(group => [
    `- Map clash. ${group.from} was merged into ${group.into}, and the two maps disagree about ${clashCount(group.clashes)}. The code merged; only the map is left.`,
    ...group.clashes.map(clash => `  - ${clash.subject} ${clash.subject === 'file' ? clash.id : `"${clash.label}"`}: ${group.into} has it ${clash.ours}; ${group.from} has it ${clash.theirs}`),
    ...(group.clashes.some(clash => clash.subject === 'file') ? ['  Read each file, then put it where it belongs with edit_systems {op:"assign", filePaths, systemId}. That settles it, even in the system it is already in.'] : []),
    ...(group.clashes.some(clash => clash.subject === 'system') ? ['  For a system, edit_systems {op:"settle", systemId, branch} keeps that branch\'s version.'] : []),
  ].join('\n')).join('\n')
}
