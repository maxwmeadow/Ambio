/**
 * Who may do what (docs/REMOTE_AND_MOBILE_PLAN.md §7.7). Every operation
 * declares the grant it needs in OPERATIONS, checked before it runs; a test
 * fails when an operation has none. Authenticating a connection grants
 * nothing by itself.
 */
import type { EffectiveCapability, Principal } from '../../src/shared/remote/changes.ts'
import type { ErrorCode } from '../../src/shared/remote/protocol.ts'
import { within } from '../../src/shared/remote/routes.ts'

export type Grant = 'read' | 'converse' | 'approve' | 'git'

/** What a paired device may do: the projects it may use and, on them, its grants. */
export interface DeviceGrants {
  projects: string[]
  /** Every project Ambio knows, now and later: `projects` is then filled in when the device is looked up. */
  allProjects?: boolean
  read: true
  converse: boolean
  approve: boolean
  git: boolean
  /** The most a turn it starts or answers may be able to do. */
  ceiling: EffectiveCapability
}

/** Adding a project widens what a device can reach, so only one already trusted with everything may. */
export const mayAddProjects = (grants: DeviceGrants | undefined) => !!grants?.allProjects && grants.converse && grants.ceiling === 'full'

/** The defaults at pairing: read, converse and approve, up to edits. Raising the ceiling is a desktop choice. */
export const DEFAULT_GRANTS: Omit<DeviceGrants, 'projects'> = { read: true, converse: true, approve: true, git: false, ceiling: 'edits' }

/** Every operation a remote principal can call, and the grant it needs. */
export const OPERATIONS = {
  'conversations.list': { grant: 'read' },
  'conversation.open': { grant: 'read' },
  'conversation.earlier': { grant: 'read' },
  'conversation.item': { grant: 'read' },
  'conversation.read': { grant: 'read' },
  'conversation.search': { grant: 'read' },
  'routes.list': { grant: 'read' },
  'review.open': { grant: 'read' },
  'review.file': { grant: 'read' },
  'preferences.get': { grant: 'read' },
  'preferences.set': { grant: 'converse' },
  'attachment.read': { grant: 'read' },
  'attachment.put': { grant: 'converse' },
  'image.read': { grant: 'read' },
  'conversation.rename': { grant: 'converse' },
  'commands.list': { grant: 'read' },
  'map.clashes': { grant: 'read' },
  'map.settle': { grant: 'converse' },
  'conversation.handoff': { grant: 'converse' },
  'explorer.list': { grant: 'read' },
  'explorer.read': { grant: 'read' },
  'explorer.search': { grant: 'read' },
  'files.resolve': { grant: 'read' },
  'usage.read': { grant: 'read' },
  'resume.list': { grant: 'read' },
  'team.state': { grant: 'read' },
  'plans.list': { grant: 'read' },
  'plan.open': { grant: 'read' },
  'plan.decide': { grant: 'approve' },
  'team.stop': { grant: 'converse' },
  'task.list': { grant: 'read' },
  'task.output': { grant: 'read' },
  'todo.list': { grant: 'read' },
  'task.stop': { grant: 'converse' },
  'memory.list': { grant: 'read' },
  'memory.saved': { grant: 'read' },
  'memory.note': { grant: 'read' },
  'memory.file': { grant: 'read' },
  // What an agent remembers or is told changes what it does, so writing it takes what letting it edit takes.
  'memory.save': { grant: 'converse', checksCeiling: true },
  'memory.create': { grant: 'converse', checksCeiling: true },
  'memory.delete': { grant: 'converse', checksCeiling: true },
  'memory.undo': { grant: 'converse', checksCeiling: true },
  'memory.saveFile': { grant: 'converse', checksCeiling: true },
  // Any folder can become a project, so these also need every project and full access (mayAddProjects).
  'folders.list': { grant: 'converse' },
  'project.open': { grant: 'converse' },
  'project.create': { grant: 'converse' },
  'team.get': { grant: 'converse' },
  'team.save': { grant: 'converse' },
  'resume.now': { grant: 'converse' },
  'resume.cancel': { grant: 'converse' },
  send: { grant: 'converse', checksCeiling: true },
  stop: { grant: 'converse', checksCeiling: true },
  decide: { grant: 'approve', checksCeiling: true },
  answer: { grant: 'approve', checksCeiling: true },
  steer: { grant: 'converse', checksCeiling: true },
  queue: { grant: 'converse', checksCeiling: true },
  unqueue: { grant: 'converse' },
  'queue.send': { grant: 'converse', checksCeiling: true },
} as const satisfies Record<string, { grant: Grant; checksCeiling?: boolean }>

export type Operation = keyof typeof OPERATIONS

export type Authorization = { ok: true } | { ok: false; code: ErrorCode; message: string }

/**
 * Checks one operation on one project. `capability` is the effective
 * capability of the turn the operation starts or acts on: a device may stop,
 * steer or answer a turn only if it could have started it.
 */
export function authorize(principal: Principal, grants: DeviceGrants | undefined, op: string, workspaceId: string | undefined, capability?: EffectiveCapability): Authorization {
  const rule = (OPERATIONS as Record<string, { grant: Grant; checksCeiling?: boolean }>)[op]
  if (!rule) return { ok: false, code: 'forbidden', message: `Unknown operation ${op}` }
  // The person at the computer can do anything the computer's user can.
  if (principal.kind === 'desktop') return { ok: true }
  if (principal.kind !== 'device' || !grants) return { ok: false, code: 'forbidden', message: 'This device is not paired' }
  if (workspaceId !== undefined && !grants.projects.includes(workspaceId)) return { ok: false, code: 'forbidden', message: 'This device may not use that project' }
  if (!grants[rule.grant]) return { ok: false, code: 'forbidden', message: `This device may not ${rule.grant === 'converse' ? 'work with agents' : rule.grant === 'approve' ? 'answer agents' : rule.grant}` }
  if (rule.checksCeiling) {
    if (!capability) return { ok: false, code: 'ceiling', message: 'What this would let the agent do is not known, so it is refused' }
    if (!within(capability, grants.ceiling)) {
      return { ok: false, code: 'ceiling', message: `This would let the agent do more than this device allows (${capability}; the limit is ${grants.ceiling}). Raise the limit on the computer to allow it.` }
    }
  }
  return { ok: true }
}
