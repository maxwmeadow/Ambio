import type { BranchMapConflict, BranchMapsView, BranchMapSummary } from '../canvas/branchMapApi.ts'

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

/** Branches whose map waits to come in by itself, each with why. */
export function pausedMerges(view: BranchMapsView | null): BranchMapSummary[] {
  return view?.branches.filter(branch => branch.mergeError && !branch.gone) ?? []
}

/** What the map's button says is wrong or waiting, the most pressing first. */
export function mapMatters(view: BranchMapsView | null, error = ''): { tone: 'red' | 'gold'; words: string }[] {
  const paused = pausedMerges(view).length, clashes = liveConflicts(view).length, gone = goneBranches(view).length
  return [
    ...(error ? [{ tone: 'red' as const, words: 'Map problem' }] : []),
    ...(paused ? [{ tone: 'red' as const, words: paused === 1 ? 'Merge paused' : `${paused} merges paused` }] : []),
    ...(clashes ? [{ tone: 'gold' as const, words: clashes === 1 ? '1 clash to settle' : `${clashes} clashes to settle` }] : []),
    ...(gone ? [{ tone: 'gold' as const, words: gone === 1 ? 'Changes left behind' : `${gone} maps left behind` }] : []),
  ]
}
