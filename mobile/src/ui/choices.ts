import type { EffectiveCapability, TurnMode } from '@shared/remote/changes.ts'

export const MODES: { value: TurnMode; label: string }[] = [
  { value: 'ask', label: 'Ask' }, { value: 'propose', label: 'Propose' }, { value: 'build', label: 'Build' },
]

/** Claude Code's access levels and what each lets it do (host/policy/routes.ts). */
export const ACCESS: { value: 'ask' | 'edits' | 'auto' | 'full'; label: string; effective: EffectiveCapability }[] = [
  { value: 'ask', label: 'Read only', effective: 'read-only' },
  { value: 'edits', label: 'Edit files', effective: 'edits' },
  { value: 'auto', label: 'Edit and run', effective: 'commands' },
  { value: 'full', label: 'Full access', effective: 'full' },
]

const ORDER: EffectiveCapability[] = ['read-only', 'edits', 'commands', 'full']

/** The levels a device's limit allows. */
export const accessWithin = (ceiling: EffectiveCapability) => ACCESS.filter(level => ORDER.indexOf(level.effective) <= ORDER.indexOf(ceiling))
