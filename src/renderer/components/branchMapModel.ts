import type { CheckoutsSnapshot, CheckoutStatus } from '../../shared/types'
import type { BranchMapConflict, BranchMapsView, BranchMapSummary } from '../canvas/branchMapApi.ts'
import { agentIdentity, cursorActivity, cursorName, type AgentCursor } from '../canvas/agentCursors.ts'
import type { OverlayLens } from './checkoutModel.ts'

/**
 * What other branches are doing, seen from the map on the Floor
 * (DECISIONS 2026-11-24). Each branch with work on it marks the systems it
 * changes, in its map or its code, in the colour of the agent working there.
 * Ancestors of a changed system carry a quieter mark, so a change inside a
 * collapsed system still shows. Clicking a mark shows that branch's map.
 */

export interface ElsewhereMark {
  branch: string
  /** The checkout to show; absent for a branch no checkout has open. */
  rootId?: string
  color: string
  /** The agent working there now, if any: "Claude editing routes.js". */
  activity?: string
  agent?: string
  /** What this branch does here, for the tooltip. */
  detail: string
  /** The branch changes this system itself; false for a system holding one it changes. */
  direct: boolean
}

/** A branch's tint when no agent colours it: never an agent's own colour. */
const BRANCH_TINTS = ['#7b5ea7', '#2f7d9a', '#9a3b5c', '#5b7f2a', '#a0632a']

export function branchTint(branch: string): string {
  let hash = 0
  for (const char of branch) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return BRANCH_TINTS[Math.abs(hash) % BRANCH_TINTS.length]
}

/** How a branch is named to a person: "agent", not "ambio/fix-login-3fa2c1". */
export function branchLabel(branch: string): string {
  if (branch.startsWith('archive:')) return `previous ${branch.slice(branch.lastIndexOf(':') + 1)}`
  if (branch.startsWith('@detached:')) return `detached at ${branch.slice(branch.lastIndexOf(':') + 1).slice(0, 8)}`
  if (branch.startsWith('@base:')) return 'project base'
  if (branch.startsWith('@')) return 'detached checkout'
  const run = /^ambio\/(.+)-[0-9a-f]{6}$/.exec(branch)
  return run ? run[1] : branch
}

// Several worktrees can have Git's same "(detached)" label. Use the map
// the daemon paired with this checkout, including its exact revision.
export function checkoutMapKey(view: BranchMapsView | null, rootId: string, branch: string): string {
  if (branch && branch !== '(detached)') return branch
  return view?.branches.find(item => item.rootIds.includes(rootId))?.branch || branch || `@${rootId}`
}

const list = <T,>(value: T[] | null | undefined): T[] => Array.isArray(value) ? value : []

const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** The checkout a cursor works in, among the project's. */
export function cursorCheckout(cursor: Pick<AgentCursor, 'checkout'>, checkouts: readonly CheckoutStatus[]): CheckoutStatus | undefined {
  const where = cursor.checkout
  if (!where) return undefined
  if (where.rootId) return checkouts.find(checkout => checkout.rootId === where.rootId)
  if (where.rootPath) return checkouts.find(checkout => pathKey(checkout.path) === pathKey(where.rootPath!))
  return undefined
}

export interface ElsewhereInput {
  view: BranchMapsView | null
  snapshot: CheckoutsSnapshot | null
  lens: OverlayLens
  /** The Floor's files: which system each belongs to. */
  fileSystems: ReadonlyMap<string, string | null>
  /** Each system's parent. */
  parents: ReadonlyMap<string, string | null>
  cursors: readonly AgentCursor[]
}

export function buildElsewhereMarks(input: ElsewhereInput): Map<string, ElsewhereMark[]> {
  const marks = new Map<string, ElsewhereMark[]>()
  if (input.lens === 'off') return marks
  const checkouts = list(input.snapshot?.checkouts)
  const floor = checkouts.find(checkout => checkout.isFocused)
  const live = input.view?.live ?? floor?.branch ?? ''
  const summaries = new Map(list(input.view?.branches).map(summary => [summary.branch, summary]))
  const branches = new Map<string, { checkouts: CheckoutStatus[]; summary?: BranchMapSummary }>()
  for (const checkout of checkouts) {
    if (checkout.isFocused) continue
    const key = checkoutMapKey(input.view, checkout.rootId, checkout.branch ?? '')
    if (key === live) continue
    const entry = branches.get(key) ?? { checkouts: [] }
    entry.checkouts.push(checkout)
    branches.set(key, entry)
  }
  for (const summary of summaries.values()) {
    if (summary.branch.startsWith('@detached:') && !summary.rootIds.length) continue
    if (summary.branch === live || summary.mergedInto || summary.dismissed || summary.gone) continue
    if (!summary.systems.length && !summary.created.length) continue
    const entry = branches.get(summary.branch) ?? { checkouts: [] }
    entry.summary = summary
    branches.set(summary.branch, entry)
  }
  for (const [branch, entry] of [...branches].sort(([a], [b]) => a.localeCompare(b))) {
    entry.summary ??= summaries.get(branch)
    const rootIds = new Set(entry.checkouts.map(checkout => checkout.rootId))
    const working = input.cursors.filter(cursor => {
      const at = cursorCheckout(cursor, checkouts)
      return at ? rootIds.has(at.rootId) : false
    }).sort((a, b) => b.at - a.at)
    const sessions = entry.checkouts.flatMap(checkout => list(checkout.agents))
    if (input.lens === 'agents' && !working.length && !sessions.length) continue
    const touched = new Map<string, string[]>()
    const note = (systemId: string | null | undefined, words: string) => {
      if (!systemId) return
      const notes = touched.get(systemId) ?? []
      if (!notes.includes(words)) notes.push(words)
      touched.set(systemId, notes)
    }
    const summary = entry.summary
    for (const systemId of summary?.systems ?? []) {
      const renamed = summary?.renamed?.[systemId]
      note(systemId, renamed ? `renamed to ${renamed} on its map` : 'changed on its map')
    }
    for (const checkout of entry.checkouts) {
      for (const file of list(checkout.overlay)) {
        const systemId = file.fileId ? input.fileSystems.get(file.fileId) : file.systemId
        const name = file.path.slice(file.path.lastIndexOf('/') + 1)
        note(systemId, file.change === 'added' ? `adds ${name}` : file.change === 'deleted' ? `deletes ${name}` : `changes ${name}`)
      }
    }
    for (const cursor of working) {
      for (const target of cursor.targets) note(input.fileSystems.get(target) ?? (input.parents.has(target) ? target : null), `${cursorName(cursor)} is here`)
    }
    if (!touched.size) continue
    const agent = working[0]
    const color = agent?.color ?? (sessions[0]?.agent ? agentIdentity(sessions[0].agent).color : branchTint(branch))
    const mark = {
      branch, rootId: entry.checkouts[0]?.rootId, color,
      ...(agent ? { activity: `${cursorName(agent)} ${cursorActivity(agent)}`, agent: cursorName(agent) } : {}),
      ...(!agent && sessions[0]?.agent ? { agent: agentIdentity(sessions[0].agent).name } : {}),
    }
    const add = (systemId: string, value: ElsewhereMark) => {
      const current = marks.get(systemId) ?? []
      const existing = current.findIndex(item => item.branch === value.branch)
      if (existing >= 0) {
        if (value.direct && !current[existing].direct) current[existing] = value
        return
      }
      current.push(value)
      marks.set(systemId, current)
    }
    for (const [systemId, notes] of touched) {
      const shown = notes.slice(0, 3).join(', ') + (notes.length > 3 ? `, and ${notes.length - 3} more` : '')
      add(systemId, { ...mark, direct: true, detail: shown })
      const seen = new Set([systemId])
      for (let parent = input.parents.get(systemId) ?? null; parent && !seen.has(parent); parent = input.parents.get(parent) ?? null) {
        seen.add(parent)
        add(parent, { ...mark, direct: false, detail: 'changes something inside' })
      }
    }
  }
  return marks
}

/** Clashes a merge into the Floor's branch left, grouped for one choice each. */
export function liveConflicts(view: BranchMapsView | null): BranchMapConflict[] {
  if (view?.nested) return list(view.conflicts)
  if (!view?.live) return []
  return list(view.conflicts).filter(conflict => conflict.into === view.live)
}

/** Branches Git no longer has whose map changes never came in. */
export function goneBranches(view: BranchMapsView | null): BranchMapSummary[] {
  return list(view?.branches).filter(summary => summary.gone)
}

/** A sentence for a branch's map changes: "Renames Billing, changes 2 systems". */
export function mapChangeSummary(summary: BranchMapSummary): string {
  const parts: string[] = []
  const renamed = Object.values(summary.renamed ?? {})
  if (renamed.length === 1) parts.push(`renames a system to ${renamed[0]}`)
  else if (renamed.length > 1) parts.push(`renames ${renamed.length} systems`)
  const other = summary.systems.length - renamed.length
  if (other > 0) parts.push(`changes ${other} system${other === 1 ? '' : 's'}`)
  if (summary.created.length) parts.push(`adds ${summary.created.length} system${summary.created.length === 1 ? '' : 's'}`)
  if (summary.files) parts.push(`places ${summary.files} file${summary.files === 1 ? '' : 's'} differently`)
  if (!parts.length) return 'No map changes of its own'
  const sentence = parts.join(', ')
  return sentence[0].toUpperCase() + sentence.slice(1)
}
