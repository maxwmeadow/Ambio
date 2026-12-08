import { AGENT_ACCESS, type AgentAccess } from '@shared/agentDelivery.ts'
import type { EffectiveCapability } from '@shared/remote/changes.ts'
import { effectiveCapability, within } from '@shared/remote/routes.ts'

/** Claude Code's access levels, named as the desktop names them, with what each lets it do. */
export const ACCESS: { value: AgentAccess; label: string; effective: EffectiveCapability }[] =
  AGENT_ACCESS.map(level => ({ value: level.id, label: level.label, effective: effectiveCapability('claude-code', level.id) }))

/** The levels a device's limit allows. */
export const accessWithin = (ceiling: EffectiveCapability) => ACCESS.filter(level => within(level.effective, ceiling))
