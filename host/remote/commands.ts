/**
 * The entry point for remote principals (docs/REMOTE_AND_MOBILE_PLAN.md §7.7):
 * each operation is authorized against the device's grants and the effective
 * capability of the turn it touches, then run, then recorded in the audit log.
 * The effective capability of a new turn is computed here from its route,
 * never taken from the client.
 */
import { deskConversationId, type CommittedChange, type ConversationDelegation, type ConversationSummary, type Principal } from '../../src/shared/remote/changes.ts'
import type { InstructionFileText, InstructionSaveResult, MemoryNoteText, MemorySaveResult, MemoryView, TurnSavedNotes } from '../../src/shared/memory.ts'
import type { Delegation } from '../../src/shared/teamTasks.ts'
import { MAX_HOST_FRAME_BYTES, type ErrorCode } from '../../src/shared/remote/protocol.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import type { HostCommand } from '../conversations/decide.ts'
import { authorize, mayAddProjects, OPERATIONS, type DeviceGrants, type Operation } from '../policy/authorization.ts'
import { CAPABILITY_ORDER, effectiveCapability, route, ROUTES, startsRemotely, within, type AgentRouteView } from '../../src/shared/remote/routes.ts'
import { AGENT_ACCESS, CHAT_DELIVERY, clientLabel, type ModelOption } from '../../src/shared/agentDelivery.ts'
import type { CommandReceipt, OpenResult, PageLimits } from '../store/hostStore.ts'
import type { AuditLog } from './audit.ts'
import type { ArchdCall } from '../engines/deliveryEngine.ts'
import { readReview, readReviewFile, type ReviewHistory } from './review.ts'
import type { AgentPreferenceStore } from '../preferences/agentPreferences.ts'
import { parsePreferencesPatch } from '../../src/shared/remote/preferences.ts'
import { sentAttachment } from '../../src/shared/remote/attachments.ts'
import { attachmentReference } from '../../src/shared/attachments.ts'
import { clashBranch, clashBrief, clashLabel, waitingClashes, type MapClash } from '../../src/shared/mapClash.ts'
import { parseChunk, UploadProblem, type AttachmentUploads } from './uploads.ts'
import { REPLY_BATCH } from '../../src/shared/remote/client/replyFiles.ts'
import { ProjectExplorer } from './explorer.ts'
import type { DesktopTarget } from '../../src/shared/remote/explorer.ts'
import { FileReferences } from './fileReferences.ts'
import { codexGeneratedImages, readReplyImage, ReplyImageProblem } from './replyImages.ts'
import { PlanProblem, Plans } from './plans.ts'
import type { ChatEngine } from '../engines/chatEngine.ts'
import { CHAT_CONTEXT_MARK, chatRouteModelParts } from '../../src/shared/agentChat.ts'
import { createHash } from 'node:crypto'
import { chatRouteModel } from '../../src/shared/agentChat.ts'
import { AMBIO_CHAT_CLIENT, canTakeOver, isTeamChoice, TEAM_WORKING, teamClientIds, teamClients, teamIdOf, type AgentTeam, type TeamMember } from '../../src/shared/agentTeams.ts'
import { conversationSeat, takesBack, teamForEditing, teamFromDraft, type TeamDraft, type TeamStateView } from '../../src/shared/remote/teams.ts'
import type { AgentAccess } from '../../src/shared/agentDelivery.ts'
import type { BackgroundTask } from '../../src/shared/backgroundTasks.ts'
import type { AgentTodoList } from '../../src/shared/agentTodos.ts'
import type { EffectiveCapability } from '../../src/shared/remote/changes.ts'
import { MESSAGE_LIMIT } from '../../src/shared/messageLimits.ts'
import type { ClientUsage } from '../../src/shared/agentUsage.ts'
import type { ResumeEntry } from '../../src/shared/agentResume.ts'
import type { AddedProject, FolderPage } from '../../src/shared/remote/projects.ts'
import { SEARCH_QUERY_MAX, type ConversationHit } from '../../src/shared/conversationSearch.ts'
import { commandToken, validCommandCall, type AgentCommand, type AgentCommandView, type CommandCall } from '../../src/shared/agentCommands.ts'

/** What a phone gets of a conversation at once: about a second over a slow connection. */
export const PHONE_PAGE: PageLimits = { bytes: 384 * 1024, turnBytes: 384 * 1024, tailBytes: 2 * 1024 * 1024 }
/** For a reader that cannot ask for older turns: as much as is sure to fit in one frame. */
export const WHOLE_ANSWER: PageLimits = { bytes: MAX_HOST_FRAME_BYTES / 2, turnBytes: MAX_HOST_FRAME_BYTES / 2, tailBytes: Infinity }

export type RemoteResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: ErrorCode; message: string } }

/**
 * What the host reads from the computer for remote clients. These may take a
 * moment, so the operations that use them answer with a promise; commands
 * never wait on them and stay serialized (conversationService.ts).
 */
export interface ComputerReads {
  handoff?: (target: DesktopTarget) => Promise<boolean>
  /** The models the desktop's model menu offers for an agent. */
  models?: (client: string) => Promise<ModelOption[]>
  /** The desktop's change history, for reviews. */
  history?: ReviewHistory
  /** archd, for the map's half of a review. */
  archd?: ArchdCall
  /** Whether this computer can run an agent now (installed, found). Default: every route. */
  available?: (client: string) => boolean
  /** A project's folder on this computer, for images its replies name (`image.read`). */
  projectRoot?: (workspaceId: string) => string | undefined
  /** Adding projects from another device (electron/projectFolders.ts). Each throws why it cannot be done. */
  addProjects?: {
    folders(path?: string): Promise<FolderPage>
    open(path: string): Promise<AddedProject>
    create(parent: string, name: string): Promise<AddedProject>
  }
  /** Where Codex keeps the images it generates; default codexGeneratedImages(). */
  codexImages?: string
  /** Where photos and files from phones are kept until a message names them. */
  uploads?: AttachmentUploads
  /** Keeps the name the person gave a conversation (by its desktop id); empty clears it. Every client hears it. */
  rename?: (workspaceId: string, conversationId: string, title: string) => void
  /** The agent's own slash commands and skills for a project (and conversation, by its desktop id). */
  commands?: (workspaceId: string, client: string, conversationId?: string) => Promise<AgentCommand[]>
  /** How much of each agent's plan limits is used (the desktop's /usage). */
  usage?: () => Promise<ClientUsage[]>
  /** Conversations waiting for their usage to reset (electron/resumeScheduler.ts). */
  resume?: { list: () => ResumeEntry[]; now: (id: string) => Promise<void>; cancel: (id: string) => void }
  /** Ambio chat, which sends through AgentChat rather than the decider (host/engines/chatEngine.ts). */
  chat?: Pick<ChatEngine, 'send'>
  /** Conversations in these projects that say something, best first (host/search). */
  search?: (workspaceIds: string[], query: string, limit: number) => Promise<ConversationHit[]>
  /** Reads back a conversation from before the host kept them; undefined when there is none. */
  recall?: (conversationId: string) => { workspaceId: string; read: () => Promise<void> } | undefined
  /** Agent teams (docs/AGENT_TEAMS_PLAN.md): the saved ones, a conversation's team, and stopping a task. */
  /** What a conversation's agent runs in the background now, and stopping one of them. */
  tasks?: {
    /** Running tasks, or with `all` the ended ones too. */
    list(workspaceId: string, conversationId: string, all?: boolean): BackgroundTask[]
    stop(workspaceId: string, conversationId: string, taskId: string): Promise<void>
    /** What a task has printed so far, or what a subagent is doing. */
    output?(workspaceId: string, conversationId: string, taskId: string): Promise<string>
  }
  /** The agent's own to-do list, when the conversation shows one now. */
  todos?(workspaceId: string, conversationId: string): AgentTodoList | undefined
  /** What each client remembers and which files instruct it (electron/clientMemory.ts), in the checkout the conversation works in. */
  memory?: {
    list(workspaceId: string, conversationId?: string): Promise<MemoryView>
    saved(workspaceId: string, conversationId: string): TurnSavedNotes[]
    note(workspaceId: string, clientId: string, noteId: string, conversationId?: string): Promise<MemoryNoteText | null>
    file(workspaceId: string, fileId: string, conversationId?: string): Promise<InstructionFileText>
    save(workspaceId: string, clientId: string, noteId: string, title: string, text: string, hash: string, conversationId?: string): Promise<MemorySaveResult>
    create(workspaceId: string, clientId: string, title: string, text: string, conversationId?: string): Promise<MemoryNoteText>
    remove(workspaceId: string, clientId: string, noteId: string, conversationId?: string): Promise<unknown>
    undo(workspaceId: string, run: string, noteId: string): Promise<void>
    saveFile(workspaceId: string, fileId: string, text: string, hash: string, conversationId?: string): Promise<InstructionSaveResult>
  }
  /** The session that started a conversation, by host ids. */
  startedBy?: (workspaceId: string, conversationId: string) => string | undefined
  teams?: {
    list(): TeamOffer[]
    /** The team a conversation (by its desktop id) leads. */
    session(workspaceId: string, conversationId: string): TeamStateView | undefined
    /** The team that leads a conversation (by its host id), with who leads it now and the levels its members were given. */
    leading?(workspaceId: string, conversationId: string): LeadingTeam | undefined
    stop(sessionId: string, taskId: string): Promise<unknown>
    /** Every lead conversation in a project, with each conversation its tasks ran in (host ids). */
    leads(workspaceId: string): Array<{ conversationId: string; tasks: LeadTask[] }>
    /** A saved team in full, to change it from another device. */
    get?(id: string): AgentTeam | undefined
    /**
     * Saves a new or changed team, checked as the desktop's editor checks it; throws why it cannot be saved.
     * `access`: the level each member would run at from this device, for one new to an open conversation.
     */
    save?(team: AgentTeam, access?: Record<string, AgentAccess>): TeamOffer
  }
}

/** A conversation a team's task ran in: the task, and whether it went on in another one. */
export type LeadTask = Delegation & { conversationId: string; moved?: boolean }

/** The team that leads a conversation now. */
export interface LeadingTeam {
  id: string
  lead: TeamMember
  /** Every member's team client id. */
  clients: string[]
  /** Tasks under way, so no single agent can take the conversation back. */
  working: boolean
  /** The levels its members were given. */
  access: Record<string, AgentAccess>
}

/** A saved team as the computer offers it now. */
export interface TeamOffer {
  id: string
  name: string
  /** Who would lead a new conversation now; unset when none of its leads can run. */
  lead?: TeamMember
  leadName: string
  roles: string[]
  /** Every member's team client id, lead first. */
  clients: string[]
}


/** What a client sends for `send`: the host decides `effective`, and resolves the uploads it names. */
export type SendArgs = Omit<Extract<HostCommand, { op: 'send' }>, 'op' | 'effective' | 'attachments' | 'command'> & { attachments?: string[]; command?: unknown
  /** Map clashes to go with it, as references (src/shared/mapClash.ts). */
  clashes?: string[] }

export class RemoteCommands {
  private readonly service: ConversationService
  private readonly audit: AuditLog
  private readonly grantsFor: (principal: Principal) => DeviceGrants | undefined
  private readonly computer: ComputerReads
  private readonly preferences: AgentPreferenceStore | undefined
  /** The commands last listed per project and agent, so a send names one without its path. */
  private readonly listed = new Map<string, AgentCommand[]>()
  private readonly explorer: ProjectExplorer | undefined
  private readonly files: FileReferences | undefined
  private readonly plans: Plans | undefined
  /** Ambio chat sends under way or answered, by principal and request, so a repeat gets the same answer. */
  private readonly chatSends = new Map<string, Promise<RemoteResult>>()

  constructor(service: ConversationService, audit: AuditLog, grantsFor: (principal: Principal) => DeviceGrants | undefined, computer: ComputerReads = {}, preferences?: AgentPreferenceStore) {
    this.service = service
    this.audit = audit
    this.grantsFor = grantsFor
    this.computer = computer
    this.preferences = preferences
    this.explorer = computer.archd ? new ProjectExplorer(computer.archd) : undefined
    this.files = computer.archd ? new FileReferences(computer.archd) : undefined
    this.plans = computer.archd ? new Plans(computer.archd) : undefined
    // A conversation that went idle sends the first message queued in it.
    this.service.subscribe(committed => {
      const idle = new Set(committed.filter(item => item.change.kind === 'conversation.updated' && item.change.patch.status === 'idle'
        && !!this.service.store.summary(item.conversationId)?.queued?.length).map(item => item.conversationId))
      if (idle.size) setImmediate(() => { for (const id of idle) this.dispatchQueued(id) })
    })
  }

  /**
   * Runs one operation for a principal. `requestId` is the idempotency key for
   * commands. Commands and stored reads answer at once; reads that ask the
   * computer answer with a promise.
   */
  run(principal: Principal, requestId: string, op: string, args: unknown): RemoteResult | Promise<RemoteResult> {
    if (!(op in OPERATIONS)) return { ok: false, error: { code: 'invalid', message: `Unknown operation ${op}` } }
    const operation = op as Operation
    const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    try {
      switch (operation) {
        case 'routes.list': {
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          return this.agentRoutes(this.grantsFor(principal)?.ceiling).then(result => ({ ok: true as const, result }))
        }
        case 'preferences.get':
          if (!this.preferences) return refused('unavailable', 'This computer keeps no agent choices')
          return this.read(principal, operation, undefined, () => this.preferences!.get())
        case 'preferences.set': {
          const preferences = this.preferences
          if (!preferences) return refused('unavailable', 'This computer keeps no agent choices')
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          let patch
          try { patch = parsePreferencesPatch(input.patch) } catch (error) { return refused('invalid', error instanceof Error ? error.message : 'Those choices cannot be read') }
          // A device may remember only a level it could start a turn at: the same limit as send.
          const ceiling = this.grantsFor(principal)?.ceiling
          if (principal.kind !== 'desktop' && ceiling) {
            for (const [client, level] of Object.entries(patch.access ?? {})) {
              if (level && !within(effectiveCapability(client, level), ceiling)) {
                const message = `This device may not choose ${level} for ${clientLabel(client)}; its limit is ${ceiling}. Raise the limit on the computer to allow it.`
                this.record(principal, operation, undefined, undefined, client, 'refused', message)
                return refused('ceiling', message)
              }
            }
          }
          const result = preferences.set(patch)
          this.record(principal, operation, undefined, undefined, undefined, 'accepted', Object.keys(patch).join(', '))
          return { ok: true, result }
        }
        case 'conversations.list': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          return this.read(principal, operation, workspaceId, () => this.withUnread(principal, this.service.store.listConversations(workspaceId)))
        }
        case 'conversation.read': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          return this.read(principal, operation, summary.workspaceId, () => {
            // Seen as it stands: what ended until now, never a turn that ends later.
            const until = summary.lastEndedAt ?? summary.updatedAt
            const at = typeof input.endedAt === 'number' && Number.isSafeInteger(input.endedAt) ? Math.min(until, input.endedAt) : until
            this.service.store.markSeen(ownerOf(principal), conversationId, at)
            return {}
          })
        }
        case 'conversation.search': {
          const query = text(input.query, 'query', SEARCH_QUERY_MAX)
          const grants = this.grantsFor(principal)
          const allowed = authorize(principal, grants, operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          if (!this.computer.search) return refused('unavailable', 'This computer cannot search conversations')
          return this.computer.search(grants?.projects ?? [], query, 40).then(hits => ({ ok: true as const, result: { hits } }))
        }
        case 'conversation.earlier':
        case 'conversation.item': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const result = operation === 'conversation.earlier'
            ? this.service.store.page(conversationId, PHONE_PAGE, text(input.before, 'before'))
            : this.service.store.item(conversationId, text(input.turnId, 'turnId'), text(input.itemId, 'itemId'))
          return result ? { ok: true, result } : refused('not-found', 'This is no longer in the conversation')
        }
        case 'conversation.open':
          return this.open(principal, text(input.conversationId, 'conversationId'), input.afterRev === undefined ? undefined : Number(input.afterRev))
        case 'review.open':
        case 'review.file': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const history = this.computer.history
          if (!history) return refused('unavailable', 'This computer keeps no change history')
          if (operation === 'review.open') {
            const turnIds = new Set((this.service.store.snapshot(conversationId)?.turns ?? []).map(turn => turn.id))
            return readReview(history, this.computer.archd, summary.workspaceId, conversationId, turnIds).then(result => ({ ok: true as const, result }))
          }
          const path = text(input.path, 'path', 4096)
          const previousPath = input.previousPath === undefined ? undefined : text(input.previousPath, 'previousPath', 4096)
          return readReviewFile(history, summary.workspaceId, conversationId, path, previousPath)
            .then(result => ({ ok: true as const, result }), error => refused('not-found', error instanceof Error ? error.message : 'That file could not be read'))
        }
        case 'map.clashes':
        case 'map.settle': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const archd = this.computer.archd
          if (!archd) return refused('unavailable', 'This computer cannot read the map')
          if (operation === 'map.clashes') {
            return this.clashes(workspaceId).then(clashes => ({ ok: true as const, result: { clashes } }), () => refused('unavailable', 'The map could not be read'))
          }
          // Each pick names the clash as it was shown; archd refuses one that has changed since.
          const into = text(input.into, 'into')
          if (!Array.isArray(input.choices) || !input.choices.length || input.choices.length > 500) throw new InvalidInput('choices must name the clashes to settle')
          const choices = (input.choices as unknown[]).map(value => {
            const item = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
            return { keys: list(item.keys, 'keys', 4200), revision: text(item.revision, 'revision'), choice: oneOf(item.choice, ['ours', 'theirs'] as const, 'choice') }
          })
          return archd('/api/branch-maps/resolve', { method: 'POST', body: JSON.stringify({ workspaceId, into, actor: { kind: 'human' }, choices }) }).then(answer => {
            const ok = answer.status === 200
            const message = ok ? '' : typeof answer.body?.error === 'string' ? answer.body.error : 'The map could not be changed'
            this.record(principal, operation, workspaceId, undefined, into, ok ? 'accepted' : 'rejected', ok ? `${choices.length} settled` : message)
            return ok ? { ok: true as const, result: {} } : refused('conflict', message)
          })
        }
        case 'commands.list': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const client = text(input.client, 'client')
          const conversationId = input.conversationId === undefined ? undefined : text(input.conversationId, 'conversationId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const list = this.computer.commands
          if (!list) return { ok: true, result: [] }
          return list(workspaceId, client, conversationId && deskConversationId(conversationId)).then(commands => {
            const key = JSON.stringify([workspaceId, client])
            this.listed.set(key, [...commands, ...(this.listed.get(key) ?? []).filter(old => !commands.some(item => item.name === old.name))])
            return { ok: true as const, result: commands.map((command): AgentCommandView => { const { path: _path, ...view } = command; return { ...view, token: commandToken(command, client) } }) }
          }, () => ({ ok: true as const, result: [] }))
        }
        case 'explorer.list':
        case 'explorer.read':
        case 'explorer.search': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const root = this.computer.projectRoot?.(workspaceId)
          if (!root || !this.explorer) return refused('unavailable', 'Open the project in Ambio on your computer first.')
          return this.explorer.run(operation, workspaceId, root, input).then(result => ({ ok: true as const, result }),
            () => refused('unavailable', operation === 'explorer.read' ? 'Can’t open this file. Choose an indexed text file up to 1 MB.' : 'Can’t read this project right now.'))
        }
        case 'conversation.handoff': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const { workspaceId } = summary
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const handoff = this.computer.handoff
          const root = this.computer.projectRoot?.(workspaceId)
          if (!root || !handoff) return refused('unavailable', 'Open Ambio on your computer first.')
          const target: DesktopTarget = { workspaceId, threadId: deskConversationId(conversationId) }
          const send = async (): Promise<RemoteResult> => {
            if (input.file !== undefined) {
              const read = authorize(principal, this.grantsFor(principal), 'explorer.read', workspaceId)
              if (!read.ok) return refused(read.code, read.message)
              if (!this.explorer || !input.file || typeof input.file !== 'object') return refused('invalid', 'Select a project file.')
              const file = await this.explorer.run(operation, workspaceId, root, input.file as Record<string, unknown>)
              if (!('fileId' in file)) return refused('invalid', 'No such file')
              target.file = file
            }
            const opened = await handoff(target)
            this.record(principal, operation, workspaceId, conversationId, undefined, opened ? 'accepted' : 'rejected')
            return opened ? { ok: true, result: {} } : refused('unavailable', 'Desktop didn’t confirm. Check Ambio on your computer.')
          }
          return send().catch(() => refused('unavailable', 'Check the project and file on your computer and try again.'))
        }
        case 'files.resolve': {
          const conversationId = text(input.conversationId, 'conversationId')
          const reply = text(input.text, 'text', 200_000)
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const more = input.more ?? []
          if (!Array.isArray(more) || more.length >= REPLY_BATCH || more.some(id => typeof id !== 'string' || !id || id.length > 512)) {
            return refused('invalid', 'Invalid reply list')
          }
          const files = this.files
          if (!files) return { ok: true, result: { paths: [], ...(more.length ? { more: more.map(() => []) } : {}) } }
          const turns = this.service.store.snapshot(conversationId)?.turns ?? []
          const rootPath = turns.findLast(turn => turn.rootPath)?.rootPath
          const first = files.resolve(summary.workspaceId, reply, rootPath)
          if (!more.length) return first.then(paths => ({ ok: true as const, result: { paths } }))
          // Only look up turns in this authorized conversation. A path that is
          // ambiguous in one reply must never become a link via another.
          const byId = new Map(turns.map(turn => [turn.id, turn]))
          const rest = more.map(id => {
            const turn = byId.get(id)
            const answer = turn?.ended?.answer
            return answer && answer.length <= 200_000 ? files.resolve(summary.workspaceId, answer, turn?.rootPath ?? rootPath) : []
          })
          return Promise.all([first, ...rest]).then(([paths, ...more]) => ({ ok: true as const, result: { paths, more } }))
        }
        case 'usage.read': {
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const usage = this.computer.usage
          return usage ? usage().then(result => ({ ok: true as const, result }), () => ({ ok: true as const, result: [] })) : { ok: true, result: [] }
        }
        case 'plans.list': {
          const plans = this.plans
          if (!plans) return refused('unavailable', 'This computer cannot show plans')
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          // Only the projects this device may see.
          const projects = this.grantsFor(principal)?.projects ?? []
          return plans.list(projects).then(result => ({ ok: true as const, result }), () => refused('unavailable', 'The plans could not be read'))
        }
        case 'plan.open':
        case 'plan.decide': {
          const plans = this.plans
          if (!plans) return refused('unavailable', 'This computer cannot show plans')
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const sheetId = text(input.sheetId, 'sheetId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) {
            if (operation === 'plan.decide') this.record(principal, operation, workspaceId, undefined, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          const answer = (run: Promise<unknown>) => run.then(result => ({ ok: true as const, result }), error => {
            const problem = error instanceof PlanProblem ? error : new PlanProblem('The plan could not be read', 'unavailable')
            if (operation === 'plan.decide') this.record(principal, operation, workspaceId, undefined, undefined, 'rejected', problem.message)
            return refused(problem.code, problem.message)
          })
          if (operation === 'plan.open') return answer(plans.open(workspaceId, sheetId))
          const keys = list(input.keys, 'keys').map(key => text(key, 'keys'))
          const decision = oneOf(input.decision, ['approved', 'rejected'] as const, 'decision')
          if (typeof input.revision !== 'number') throw new InvalidInput('revision must be the plan revision reviewed')
          if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 2000)) throw new InvalidInput('reason must be up to 2000 characters')
          return answer(plans.decide(workspaceId, sheetId, input.revision, keys, decision, input.reason as string | undefined).then(view => {
            this.record(principal, operation, workspaceId, undefined, undefined, 'accepted')
            return view
          }))
        }
        case 'team.state': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          return this.read(principal, operation, workspaceId, () => {
            const session = this.computer.teams?.session(workspaceId, conversationId)
            if (!session) return null
            // What each task waits on, as its own conversation says.
            return { ...session, tasks: session.tasks.map(task => {
              const waiting = task.conversationId ? this.service.store.summary(task.conversationId)?.waiting ?? 0 : 0
              return waiting ? { ...task, waiting } : task
            }) }
          })
        }
        case 'team.stop': {
          const teams = this.computer.teams
          if (!teams) return refused('unavailable', 'This computer has no teams')
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          const taskId = text(input.taskId, 'taskId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) {
            this.record(principal, operation, workspaceId, conversationId, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          const session = teams.session(workspaceId, conversationId)
          if (!session?.tasks.some(task => task.id === taskId)) return refused('not-found', 'No such task in this team')
          this.record(principal, operation, workspaceId, conversationId, undefined, 'accepted')
          return teams.stop(session.sessionId, taskId).then(() => ({ ok: true as const, result: {} }), error => refused('conflict', error instanceof Error ? error.message : 'The task could not be stopped'))
        }
        case 'task.list': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          return this.read(principal, operation, workspaceId, () => this.computer.tasks?.list(workspaceId, conversationId, input.all === true) ?? [])
        }
        case 'todo.list': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          return this.read(principal, operation, workspaceId, () => this.computer.todos?.(workspaceId, conversationId) ?? null)
        }
        case 'task.output': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          const taskId = text(input.taskId, 'taskId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const output = this.computer.tasks?.output
          if (!output) return { ok: true, result: { output: '' } }
          return output(workspaceId, conversationId, taskId).then(text => ({ ok: true as const, result: { output: text } }), () => ({ ok: true as const, result: { output: '' } }))
        }
        case 'task.stop': {
          const tasks = this.computer.tasks
          if (!tasks) return refused('unavailable', 'This computer does not follow background tasks')
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const conversationId = text(input.conversationId, 'conversationId')
          const taskId = text(input.taskId, 'taskId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) {
            this.record(principal, operation, workspaceId, conversationId, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          if (!tasks.list(workspaceId, conversationId).some(task => task.id === taskId)) return refused('not-found', 'That task has already ended')
          this.record(principal, operation, workspaceId, conversationId, undefined, 'accepted')
          return tasks.stop(workspaceId, conversationId, taskId).then(() => ({ ok: true as const, result: {} }), error => refused('conflict', error instanceof Error ? error.message : 'The task could not be stopped'))
        }
        case 'memory.list':
        case 'memory.saved':
        case 'memory.note':
        case 'memory.file': {
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const memory = this.computer.memory
          if (!memory) return refused('unavailable', 'This computer does not share its agents’ memory')
          const conversationId = input.conversationId === undefined ? undefined : text(input.conversationId, 'conversationId')
          const reading: Promise<unknown> = operation === 'memory.list' ? memory.list(workspaceId, conversationId)
            : operation === 'memory.saved' ? Promise.resolve(memory.saved(workspaceId, text(input.conversationId, 'conversationId')))
              : operation === 'memory.note' ? memory.note(workspaceId, text(input.clientId, 'clientId'), text(input.noteId, 'noteId', 1024), conversationId)
                : memory.file(workspaceId, text(input.fileId, 'fileId', 4096), conversationId)
          return reading.then(result => result === null ? refused('not-found', 'That note is gone') : { ok: true as const, result },
            error => refused('unavailable', error instanceof Error ? error.message : 'The memory could not be read'))
        }
        case 'memory.save':
        case 'memory.create':
        case 'memory.delete':
        case 'memory.undo':
        case 'memory.saveFile': {
          const memory = this.computer.memory
          if (!memory) return refused('unavailable', 'This computer does not share its agents’ memory')
          const workspaceId = text(input.workspaceId, 'workspaceId')
          const allowed = authorize(principal, this.grantsFor(principal), operation, workspaceId, 'edits')
          if (!allowed.ok) {
            this.record(principal, operation, workspaceId, undefined, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          const body = () => { if (typeof input.text !== 'string') throw new InvalidInput('text must be a string'); return input.text }
          const note = () => [text(input.clientId, 'clientId'), text(input.noteId, 'noteId', 1024)] as const
          const conversationId = input.conversationId === undefined ? undefined : text(input.conversationId, 'conversationId')
          const writing: Promise<unknown> = operation === 'memory.save' ? memory.save(workspaceId, ...note(), text(input.title, 'title'), body(), text(input.hash, 'hash'), conversationId)
            : operation === 'memory.create' ? memory.create(workspaceId, text(input.clientId, 'clientId'), text(input.title, 'title'), body(), conversationId)
              : operation === 'memory.delete' ? memory.remove(workspaceId, ...note(), conversationId).then(() => ({}))
                : operation === 'memory.undo' ? memory.undo(workspaceId, text(input.run, 'run'), text(input.noteId, 'noteId', 1024)).then(() => ({}))
                  : memory.saveFile(workspaceId, text(input.fileId, 'fileId', 4096), body(), text(input.hash, 'hash'), conversationId)
          this.record(principal, operation, workspaceId, undefined, undefined, 'accepted')
          return writing.then(result => ({ ok: true as const, result }), error => refused('conflict', error instanceof Error ? error.message : 'The memory could not be changed'))
        }
        case 'folders.list':
        case 'project.open':
        case 'project.create': {
          const adding = this.computer.addProjects
          if (!adding) return refused('unavailable', 'This computer cannot add projects from another device. Update Ambio on it.')
          const grants = this.grantsFor(principal)
          const allowed = authorize(principal, grants, operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          if (!mayAddProjects(grants)) return refused('forbidden', 'This phone may use only some projects, or has limited access. Pair it again on the computer to add projects.')
          const failed = (error: unknown) => {
            const message = error instanceof Error ? error.message : 'That could not be done on the computer'
            if (operation !== 'folders.list') this.record(principal, operation, undefined, undefined, undefined, 'refused', message)
            return refused('invalid', message)
          }
          if (operation === 'folders.list') {
            // An empty path is the list of drives.
            const path = input.path === undefined || input.path === '' ? input.path : text(input.path, 'path', 4096)
            return adding.folders(path).then(result => ({ ok: true as const, result }), failed)
          }
          const made = operation === 'project.open' ? adding.open(text(input.path, 'path', 4096)) : adding.create(text(input.parent, 'parent', 4096), text(input.name, 'name', 120))
          return made.then(result => {
            this.record(principal, operation, result.id, undefined, undefined, 'accepted')
            return { ok: true as const, result }
          }, failed)
        }
        case 'team.get': {
          const teams = this.computer.teams
          if (!teams?.get) return refused('unavailable', 'This computer cannot change teams from another device. Update Ambio on it.')
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const team = this.editableTeam(principal, text(input.teamId, 'teamId'))
          return team ? { ok: true, result: teamForEditing(team) } : refused('not-found', 'This team is no longer on the computer.')
        }
        case 'team.save': {
          const teams = this.computer.teams
          if (!teams?.save) return refused('unavailable', 'This computer cannot make teams from another device. Update Ambio on it.')
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const draft = input.team as Partial<TeamDraft> | undefined
          const saved = draft?.id === undefined ? undefined : this.editableTeam(principal, text(draft.id, 'team.id'))
          if (draft?.id !== undefined && !saved) return refused('not-found', 'This team is no longer on the computer.')
          if (saved && saved.updatedAt !== draft?.updatedAt) return refused('conflict', 'This team changed on the computer. Go back and open it again.')
          const team = teamFromDraft(input.team, saved)
          if (typeof team === 'string') return refused('invalid', team)
          // Its open conversations follow the change, so it may not bring in more than this device may start.
          const ceiling = this.grantsFor(principal)?.ceiling
          const before = saved && teamClients(saved)
          if (before && !this.teamLevels(teamClients(team).filter(client => !before.includes(client)), ceiling)) return refused('ceiling', 'One of these agents can do more than this device allows. Choose another, or raise the limit on the computer, in Settings, Devices.')
          try {
            const offer = teams.save(team, this.teamLevels(teamClientIds(team), ceiling)?.teamAccess)
            this.record(principal, operation, undefined, undefined, `team:${offer.id}`, 'accepted')
            // Whether this device can start it: a lead that runs now, every member within its limit (as routes.list).
            const startable = !!offer.lead && !!this.teamLevels(offer.clients, this.grantsFor(principal)?.ceiling)
            return { ok: true, result: { ...offer, startable } }
          } catch (error) {
            const message = error instanceof Error ? error.message : 'The team could not be saved'
            this.record(principal, operation, undefined, undefined, undefined, 'refused', message)
            return refused('invalid', message)
          }
        }
        case 'resume.list': {
          const allowed = authorize(principal, this.grantsFor(principal), operation, undefined)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          // Only the projects this device may see; the error text stays on the computer.
          const projects = this.grantsFor(principal)?.projects ?? []
          const entries = (this.computer.resume?.list() ?? []).filter(entry => projects.includes(entry.workspaceId))
          return { ok: true, result: entries.map(({ lastError: _error, ...entry }) => entry) }
        }
        case 'resume.now':
        case 'resume.cancel': {
          const resume = this.computer.resume
          if (!resume) return refused('unavailable', 'This computer does not continue conversations by itself')
          const id = text(input.id, 'id')
          const entry = resume.list().find(item => item.id === id)
          if (!entry) return refused('not-found', 'That conversation is no longer waiting')
          const allowed = authorize(principal, this.grantsFor(principal), operation, entry.workspaceId)
          if (!allowed.ok) {
            this.record(principal, operation, entry.workspaceId, entry.threadId, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          this.record(principal, operation, entry.workspaceId, entry.threadId, undefined, 'accepted')
          if (operation === 'resume.cancel') { resume.cancel(id); return { ok: true, result: {} } }
          return resume.now(id).then(() => ({ ok: true as const, result: {} }), error => refused('unavailable', error instanceof Error ? error.message : 'It could not continue'))
        }
        case 'conversation.rename': {
          const conversationId = text(input.conversationId, 'conversationId')
          if (typeof input.title !== 'string' || input.title.length > 200) throw new InvalidInput('title must be a name of up to 200 characters, or empty to clear it')
          const rename = this.computer.rename
          if (!rename) return refused('unavailable', 'This computer cannot rename conversations')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) {
            this.record(principal, operation, summary.workspaceId, conversationId, undefined, 'refused', allowed.message)
            return refused(allowed.code, allowed.message)
          }
          rename(summary.workspaceId, deskConversationId(conversationId), input.title)
          this.record(principal, operation, summary.workspaceId, conversationId, undefined, 'accepted')
          return { ok: true, result: {} }
        }
        case 'attachment.read': {
          const conversationId = text(input.conversationId, 'conversationId')
          const turnId = text(input.turnId, 'turnId')
          const { position, index } = input
          if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0 ||
              typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) throw new InvalidInput('Invalid attachment or part number')
          const store = this.service.store
          const summary = store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const sent = store.turn(conversationId, turnId)?.request.attachments?.[position]
          const saved = store.savedRequest(conversationId, turnId) as Extract<HostCommand, { op: 'send' }> | undefined
          const attachment = saved?.attachments?.[position]
          if (!sent || !attachment || saved?.workspaceId !== summary.workspaceId || sent.label !== attachment.label ||
              sent.kind !== attachment.kind) return refused('not-found', 'No such attachment on this message')
          const result = this.computer.uploads?.read(summary.workspaceId, attachment, index)
          if (!result) return refused('not-found', 'This attachment is no longer available on your computer.')
          if (index === 0) this.record(principal, operation, summary.workspaceId, conversationId, undefined, 'accepted', `${result.size} bytes`)
          return { ok: true, result }
        }
        case 'attachment.put': {
          const uploads = this.computer.uploads
          if (!uploads) return refused('unavailable', 'This computer cannot take attachments')
          const chunk = parseChunk(input)
          const allowed = authorize(principal, this.grantsFor(principal), operation, chunk.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const result = uploads.put(ownerOf(principal), chunk)
          if (result.done) this.record(principal, operation, chunk.workspaceId, undefined, chunk.uploadId, 'accepted', `${chunk.size} bytes`)
          return { ok: true, result }
        }
        case 'image.read': {
          const conversationId = text(input.conversationId, 'conversationId')
          const turnId = text(input.turnId, 'turnId')
          const src = text(input.src, 'src', 4096)
          const index = input.index === undefined ? 0 : input.index
          if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) throw new InvalidInput('index must be a chunk number from 0')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const allowed = authorize(principal, this.grantsFor(principal), operation, summary.workspaceId)
          if (!allowed.ok) return refused(allowed.code, allowed.message)
          const turns = this.service.store.snapshot(conversationId)?.turns ?? []
          const turn = turns.find(item => item.id === turnId)
          if (!turn) return refused('not-found', 'No such turn')
          const projectRoot = this.computer.projectRoot?.(summary.workspaceId)
          // The project, every folder this conversation's agents worked in (worktrees), and Codex's own images.
          const roots = [projectRoot, ...turns.map(item => item.rootPath), this.computer.codexImages ?? codexGeneratedImages()].filter((root): root is string => !!root)
          const texts = [...turn.items.filter(item => item.kind === 'text').map(item => item.text), ...(turn.ended?.answer ? [turn.ended.answer] : [])]
          try {
            const result = readReplyImage({ texts, rootPath: turn.rootPath ?? projectRoot, roots }, src, index)
            if (index === 0) this.record(principal, operation, summary.workspaceId, conversationId, undefined, 'accepted', `${result.size} bytes`)
            return { ok: true, result }
          } catch (error) {
            if (!(error instanceof ReplyImageProblem)) throw error
            if (error.code === 'forbidden') this.record(principal, operation, summary.workspaceId, conversationId, undefined, 'refused', error.message)
            return refused(error.code, error.message)
          }
        }
        case 'send': {
          const command = this.sendCommand(principal, input as unknown as SendArgs)
          if (command.leaveTeam && this.leadingTeam(command.conversationId)?.working) return refused('conflict', TEAM_WORKING)
          if (command.client === CHAT_DELIVERY) return this.chatSend(principal, requestId, command)
          return this.command(principal, requestId, command, command.workspaceId, command.effective)
        }
        case 'steer': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          if (summary.status !== 'running') return refused('conflict', 'The agent is not working now; send the message instead')
          return this.command(principal, requestId, { op: 'steer', conversationId, text: text(input.text, 'text', MESSAGE_LIMIT) }, summary.workspaceId, this.turnCapability(summary))
        }
        case 'queue': {
          const send = this.sendCommand(principal, input as unknown as SendArgs)
          const conversationId = send.conversationId
          if (!conversationId) throw new InvalidInput('conversationId names the conversation to queue in')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          if (summary.client !== send.client && !send.team && !send.leaveTeam) throw new InvalidInput('A conversation continues with the agent it started with')
          const queued = this.command(principal, requestId, {
            op: 'queue', conversationId, text: send.text, ...(send.plan ? { plan: true } : {}),
            ...(send.attachments?.length ? { attachments: send.attachments.map(sentAttachment) } : {}),
          }, summary.workspaceId, send.effective)
          // What the turn will need, paths included, stays on the computer.
          const queueId = queued.ok ? (queued.result as { queueId?: string } | undefined)?.queueId : undefined
          if (queueId) this.service.store.setMeta(queueKey(queueId), JSON.stringify({ ...send, ...(send.team && this.leadingTeam(conversationId)?.id !== send.team ? { joinsTeam: true } : {}) } satisfies KeptSend))
          return queued
        }
        case 'unqueue': {
          const conversationId = text(input.conversationId, 'conversationId')
          const queueId = text(input.queueId, 'queueId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const removed = this.command(principal, requestId, { op: 'unqueue', conversationId, queueId }, summary.workspaceId, undefined)
          if (removed.ok) this.service.store.deleteMeta(queueKey(queueId))
          return removed
        }
        case 'queue.send': {
          // Now, not when the turn ends: into the running turn where the agent takes one, else as the next turn.
          const conversationId = text(input.conversationId, 'conversationId')
          const queueId = text(input.queueId, 'queueId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const item = summary.queued?.find(queued => queued.id === queueId)
          if (!item) return refused('conflict', 'That message has left the queue')
          if (summary.status === 'idle') return this.sendQueued(principal, requestId, conversationId, queueId)
          if (item.attachments?.length) return refused('conflict', 'A message with attachments waits for the turn to end')
          const steered = this.command(principal, requestId, { op: 'steer', conversationId, text: item.text }, summary.workspaceId, this.turnCapability(summary))
          if (!steered.ok) return steered
          this.service.execute(principal, `${requestId}:unqueue`, { op: 'unqueue', conversationId, queueId })
          this.service.store.deleteMeta(queueKey(queueId))
          return steered
        }
        case 'stop':
        case 'decide':
        case 'answer': {
          const conversationId = text(input.conversationId, 'conversationId')
          const summary = this.service.store.summary(conversationId)
          if (!summary) return refused('not-found', 'No such conversation')
          const command: HostCommand = operation === 'stop'
            ? { op: 'stop', conversationId }
            : operation === 'decide'
              ? { op: 'decide', conversationId, attentionId: text(input.attentionId, 'attentionId'), allow: input.allow === true, ...(input.requestHash !== undefined ? { requestHash: text(input.requestHash, 'requestHash') } : {}) }
              : { op: 'answer', conversationId, attentionId: text(input.attentionId, 'attentionId'), answers: answers(input.answers) }
          // A request that belongs to the conversation waits on after its turn, and says itself what allowing it opens.
          const asked = command.op === 'stop' ? undefined : this.service.store.openAttention(conversationId).find(item => item.id === command.attentionId)
          if (asked?.reads) {
            const other = authorize(principal, this.grantsFor(principal), 'conversation.open', asked.reads)
            if (!other.ok) {
              this.record(principal, operation, summary.workspaceId, conversationId, asked.id, 'refused', other.message)
              return refused(other.code, 'This would let the agent read a project this device may not use. Answer it on your computer.')
            }
          }
          return this.command(principal, requestId, command, summary.workspaceId, asked?.standing ? asked.allows : this.turnCapability(summary))
        }
      }
    } catch (error) {
      if (error instanceof InvalidInput || error instanceof UploadProblem) return refused('invalid', error.message)
      throw error
    }
  }

  /** Reads back an old conversation a search found, so it can be opened. Undefined when there is nothing to read. */
  recall(principal: Principal, conversationId: string): Promise<void> | undefined {
    if (this.service.store.summary(conversationId)) return undefined
    const found = this.computer.recall?.(conversationId)
    return found && authorize(principal, this.grantsFor(principal), 'conversation.open', found.workspaceId).ok ? found.read() : undefined
  }

  /** A conversation's snapshot, or its changes after a cursor: read from the store, so it answers at once. */
  open(principal: Principal, conversationId: string, afterRev?: number, limits: PageLimits = WHOLE_ANSWER): RemoteResult {
    const summary = this.service.store.summary(conversationId)
    if (!summary) return refused('not-found', 'No such conversation')
    return this.read(principal, 'conversation.open', summary.workspaceId, () => this.service.open(conversationId, afterRev !== undefined && Number.isFinite(afterRev) ? afterRev : undefined, limits) as OpenResult)
  }

  /** The agents a principal may start, with what the composer offers for each: only levels within its limit. */
  private async agentRoutes(ceiling: DeviceGrants['ceiling'] | undefined): Promise<AgentRouteView[]> {
    const available = this.computer.available ?? (() => true)
    const routes = ROUTES.filter(route => startsRemotely(route) && available(route.client))
    const views = await Promise.all(routes.map(async (route): Promise<AgentRouteView | undefined> => {
      const access = AGENT_ACCESS
        .map(level => ({ id: level.id, label: level.label, effective: effectiveCapability(route.client, level.id) }))
        .filter(level => route.levels[level.id] && (!ceiling || within(level.effective, ceiling)))
      // A route that offers no levels runs as it always does, which must be within the limit.
      const offered = Object.keys(route.levels).length > 0
      if (offered ? !access.length : ceiling && !within(route.unset, ceiling)) return undefined
      let models: ModelOption[] = []
      try { models = await this.computer.models?.(route.client) ?? [] } catch { /* the agent's default model */ }
      return { client: route.client, label: clientLabel(route.client), models, access, ...(offered ? {} : { unset: route.unset }), canSteer: route.canSteer }
    }))
    const agents = views.filter((view): view is AgentRouteView => !!view)
    // Teams this device may start: a lead that can run now, every member within the limit.
    const teams = (this.computer.teams?.list() ?? []).flatMap((team): AgentRouteView[] => {
      const levels = team.lead ? this.teamLevels(team.clients, ceiling) : undefined
      if (!levels) return []
      return [{ client: `team:${team.id}`, label: team.name, models: [], access: [], unset: levels.effective, canSteer: false, team: { lead: team.leadName, roles: team.roles, clients: team.clients, leadSeat: { client: team.lead!.client, ...(team.lead!.connection ? { connection: team.lead!.connection } : {}) } } }]
    })
    return [...agents, ...teams]
  }

  /** A saved team this device may change: one whose members all stay within its limit, as it is offered. */
  private editableTeam(principal: Principal, id: string): AgentTeam | undefined {
    const teams = this.computer.teams
    const offer = teams?.list().find(item => item.id === id)
    return offer && this.teamLevels(offer.clients, this.grantsFor(principal)?.ceiling) ? teams?.get?.(id) : undefined
  }

  /**
   * The level each member of a team runs at when a device starts it: the one
   * the person set for that agent (else the highest it offers), lowered to fit
   * the device's limit. undefined when a member cannot fit it.
   */
  private teamLevels(clients: string[], ceiling: EffectiveCapability | undefined, given: Record<string, AgentAccess> = {}): { teamAccess: Record<string, AgentAccess>; effective: EffectiveCapability } | undefined {
    const saved = this.preferences?.get().access ?? {}
    const teamAccess: Record<string, AgentAccess> = {}
    let effective: EffectiveCapability = 'read-only'
    for (const client of clients) {
      const delivery = client === AMBIO_CHAT_CLIENT ? CHAT_DELIVERY : client
      const offered = Object.keys(route(delivery)?.levels ?? {})
      let reach: EffectiveCapability
      if (offered.length) {
        const top = AGENT_ACCESS.findIndex(level => level.id === (given[client] ?? saved[delivery] ?? 'full'))
        const level = AGENT_ACCESS.slice(0, top + 1).reverse().map(item => item.id)
          .find(id => offered.includes(id) && (!ceiling || within(effectiveCapability(delivery, id), ceiling)))
        if (!level) return undefined
        teamAccess[client] = level
        reach = effectiveCapability(delivery, level)
      } else {
        reach = effectiveCapability(delivery)
        if (ceiling && !within(reach, ceiling)) return undefined
      }
      if (CAPABILITY_ORDER.indexOf(reach) > CAPABILITY_ORDER.indexOf(effective)) effective = reach
    }
    return { teamAccess, effective }
  }

  /** Where a conversation runs now, for whether a team can take it over. */
  private seatOf({ id, client }: ConversationSummary) {
    return conversationSeat(client, client === CHAT_DELIVERY ? this.service.store.snapshot(id)?.turns.findLast(turn => turn.model)?.model : undefined)
  }

  /**
   * A message to a team goes to its lead, with the team and each member's
   * level. It starts a conversation, takes over one that a single agent or
   * (when `leaves`) another team had, or continues the one the team already leads.
   */
  private teamCommand(principal: Principal, command: Extract<HostCommand, { op: 'send' }>, leaves: boolean): Extract<HostCommand, { op: 'send' }> {
    const id = teamIdOf(command.client)
    const ceiling = this.grantsFor(principal)?.ceiling
    const summary = command.conversationId === undefined ? undefined : this.service.store.summary(command.conversationId)
    const leading = this.leadingTeam(command.conversationId)
    // The team that leads it goes on, even if it was deleted since.
    if (leading?.id === id) return this.toLeading(principal, command, leading)
    // Only a person choosing it moves a conversation to another team: a device that has not heard who leads now does not.
    if (leading && !leaves) throw new InvalidInput('Another team leads this conversation now. Choose the team again to use it')
    const team = this.computer.teams?.list().find(item => item.id === id)
    if (!team) throw new InvalidInput('That team is not on this computer any more')
    if (!team.lead) throw new InvalidInput(`None of ${team.name}’s leads can run on the computer now`)
    if (summary && !canTakeOver(team.lead, this.seatOf(summary))) throw new InvalidInput(`${team.name}’s lead cannot continue this conversation; start a new one with the team`)
    return this.toLead(command, id, team.lead, this.teamLevels(team.clients, ceiling))
  }

  private leadingTeam(conversationId: string | undefined): LeadingTeam | undefined {
    const summary = conversationId === undefined ? undefined : this.service.store.summary(conversationId)
    return summary && this.computer.teams?.leading?.(summary.workspaceId, summary.id)
  }

  /** To the lead of the team a conversation already has. A member an edit just added gets its level here, within the device's limit. */
  private toLeading(principal: Principal, command: Extract<HostCommand, { op: 'send' }>, leading: LeadingTeam) {
    const added = leading.clients.filter(client => !leading.access[client] && Object.keys(route(client === AMBIO_CHAT_CLIENT ? CHAT_DELIVERY : client)?.levels ?? {}).length)
    return this.toLead(command, leading.id, leading.lead, this.teamLevels([...new Set([leading.lead.client, ...added])], this.grantsFor(principal)?.ceiling, leading.access))
  }

  /** One agent takes the conversation back from the team that leads it. */
  private leaveTeam(command: Extract<HostCommand, { op: 'send' }>): Extract<HostCommand, { op: 'send' }> {
    const summary = command.conversationId === undefined ? undefined : this.service.store.summary(command.conversationId)
    if (!summary || !this.leadingTeam(summary.id)) return command
    if (!takesBack(command.client, summary.client)) throw new InvalidInput(`${clientLabel(command.client)} cannot continue this conversation; start a new one with it`)
    return { ...command, leaveTeam: true }
  }

  private toLead(command: Extract<HostCommand, { op: 'send' }>, team: string, lead: TeamMember, levels: { teamAccess: Record<string, AgentAccess>; effective: EffectiveCapability } | undefined): Extract<HostCommand, { op: 'send' }> {
    const client = lead.client === AMBIO_CHAT_CLIENT ? CHAT_DELIVERY : lead.client
    const access = levels?.teamAccess[lead.client]
    const { model: _model, thinking: _thinking, access: _access, ...rest } = command
    return {
      ...rest, client, team, teamAccess: levels?.teamAccess ?? {},
      ...(client === CHAT_DELIVERY
        ? { ...(lead.connection ? { connection: lead.connection } : {}), ...(lead.connection && lead.model ? { model: chatRouteModel(lead.connection, lead.model) } : {}) }
        : lead.model ? { model: lead.model } : {}),
      ...(lead.thinking ? { thinking: lead.thinking } : {}), ...(access ? { access } : {}),
      // A member that cannot fit the limit makes the whole team too much for this device.
      effective: levels?.effective ?? 'full',
    }
  }

  /** A command a phone sends, with the path the host listed for it: a device never names one. */
  private commandFor(workspaceId: string, client: string, value: unknown): CommandCall {
    const call = validCommandCall(value)
    if (!call || (call.hostId && call.hostId !== client)) throw new InvalidInput('command must be one of the agent’s commands')
    const known = this.listed.get(JSON.stringify([workspaceId, client]))?.find(item => item.name === call.name)
    if (!known) throw new InvalidInput(`/${call.name} is not one of this agent’s commands here; open the command list again`)
    const { path: _path, ...rest } = call
    return { ...rest, hostId: client, ...(known.path ? { path: known.path } : {}) }
  }

  /** What merges left to settle on a project's map. */
  private async clashes(workspaceId: string): Promise<MapClash[]> {
    const answer = await this.computer.archd!(`/api/branch-maps?workspace=${encodeURIComponent(workspaceId)}`)
    if (answer.status !== 200) throw new Error('The map could not be read')
    return waitingClashes(answer.body)
  }

  private attachments(principal: Principal, workspaceId: string, uploadIds: string[]) {
    const uploads = this.computer.uploads
    if (!uploads) throw new UploadProblem('This computer cannot take attachments')
    return uploads.resolve(ownerOf(principal), workspaceId, uploadIds)
  }

  /** Hears committed changes, for subscriptions. */
  subscribe(listener: (changes: CommittedChange[]) => void) {
    return this.service.subscribe(listener)
  }

  /** Marks what ended since the reader last looked; a device has seen everything from before it was paired. */
  withUnread(principal: Principal, summaries: ConversationSummary[]): ConversationSummary[] {
    const reader = ownerOf(principal)
    const seen = this.service.store.seen(reader)
    const floor = principal.kind === 'device' ? this.service.store.devicePairedAt(principal.deviceId) ?? 0 : 0
    // Per project: the tasks each lead handed out, and the task each conversation is.
    const projects = new Map<string, { led: Map<string, LeadTask[]>; delegations: Map<string, ConversationDelegation> }>()
    const teamsIn = (workspaceId: string) => {
      let found = projects.get(workspaceId)
      if (!found) {
        const leads = this.computer.teams?.leads(workspaceId) ?? []
        found = {
          led: new Map(leads.map(lead => [lead.conversationId, lead.tasks])),
          delegations: new Map(leads.flatMap(lead => lead.tasks.map(({ conversationId, ...task }) => [conversationId, { ...task, leadId: lead.conversationId }] as const))),
        }
        projects.set(workspaceId, found)
      }
      return found
    }
    return summaries.map(summary => {
      const ended = summary.lastEndedAt
      const { led, delegations } = teamsIn(summary.workspaceId)
      const delegation = delegations.get(summary.id)
      // A task's lead reports its result, so its end is not news of its own.
      const unread = !delegation && !!ended && summary.status === 'idle' && ended > Math.max(floor, seen.get(summary.id) ?? 0)
      const teamWaiting = (led.get(summary.id) ?? []).reduce((sum, task) => sum + (this.service.store.summary(task.conversationId)?.waiting ?? 0), 0)
      const parentId = this.computer.startedBy?.(summary.workspaceId, summary.id)
      return { ...summary, rev: this.service.store.rev(summary.id), ...(unread ? { unread } : {}), ...(teamWaiting ? { teamWaiting } : {}), ...(parentId ? { parentId } : {}), ...(delegation ? { delegation } : {}) }
    })
  }

  /** The lead conversation a team task's conversation belongs to, if any. */
  teamLeadOf(workspaceId: string, conversationId: string): string | undefined {
    return this.computer.teams?.leads(workspaceId).find(lead => lead.tasks.some(task => task.conversationId === conversationId))?.conversationId
  }

  /** Whether something other than the person started it: a team's task, or a session an agent started. */
  delegated(workspaceId: string, conversationId: string): boolean {
    return !!this.computer.startedBy?.(workspaceId, conversationId) || !!this.teamLeadOf(workspaceId, conversationId)
  }

  /** A send as a client asks for it: the uploads it names resolved, the command's path added, what the route can do decided. */
  private sendCommand(principal: Principal, send: SendArgs): Extract<HostCommand, { op: 'send' }> {
    const workspaceId = text(send.workspaceId, 'workspaceId')
    const uploadIds = send.attachments === undefined ? [] : list(send.attachments, 'attachments')
    // Names only this device's uploads in this project; authorization below still checks the project.
    const attachments = [
      ...(uploadIds.length ? this.attachments(principal, workspaceId, uploadIds) : []),
      ...(send.clashes === undefined ? [] : list(send.clashes, 'clashes', 2000)).map(reference => {
        const branch = clashBranch(reference)
        if (!branch) throw new InvalidInput('clashes must name map clashes')
        return { kind: 'clash' as const, path: branch, label: clashLabel(reference).slice(0, 80) }
      }),
    ]
    const command = {
      op: 'send', workspaceId, text: text(send.text, 'text', 100_000),
      ...(attachments.length ? { attachments } : {}),
      client: text(send.client, 'client'),
      ...(send.plan !== undefined ? { plan: flag(send.plan, 'plan') } : {}),
      ...(send.conversationId !== undefined ? { conversationId: text(send.conversationId, 'conversationId') } : {}),
      ...(send.model !== undefined ? { model: text(send.model, 'model') } : {}),
      ...(send.thinking !== undefined ? { thinking: text(send.thinking, 'thinking') } : {}),
      ...(send.access !== undefined ? { access: oneOf(send.access, AGENT_ACCESS.map(level => level.id), 'access') } : {}),
      ...(send.where !== undefined ? { where: oneOf(send.where, ['here', 'worktree'] as const, 'where') } : {}),
      effective: effectiveCapability(text(send.client, 'client'), send.access),
    } as Extract<HostCommand, { op: 'send' }>
    const leaves = send.leaveTeam !== undefined && flag(send.leaveTeam, 'leaveTeam')
    const resolved = isTeamChoice(command.client) ? this.teamCommand(principal, command, leaves) : leaves ? this.leaveTeam(command) : command
    // A command belongs to the agent that runs it: a team's is its lead's.
    return send.command === undefined ? resolved : { ...resolved, command: this.commandFor(workspaceId, resolved.client, send.command) }
  }

  /** Sends a queued message as the next turn, as `principal`, with what was kept for it. */
  private sendQueued(principal: Principal, requestId: string, conversationId: string, queueId: string): RemoteResult | Promise<RemoteResult> {
    const kept = this.service.store.meta(queueKey(queueId))
    if (!kept) return refused('not-found', 'This message can no longer be sent from the queue; write it again')
    const send = this.asItStands(principal, { ...JSON.parse(kept) as KeptSend, conversationId })
    if (send.leaveTeam && this.leadingTeam(conversationId)?.working) return refused('conflict', TEAM_WORKING)
    if (send.client === CHAT_DELIVERY) {
      // AgentChat sends it; the queue lets go of it once it went.
      return this.chatSend(principal, requestId, { ...send, conversationId }).then(sent => {
        if (sent.ok) {
          this.service.execute(principal, `${requestId}:unqueue`, { op: 'unqueue', conversationId, queueId })
          this.service.store.deleteMeta(queueKey(queueId))
        }
        return sent
      })
    }
    const sent = this.command(principal, requestId, { ...send, conversationId, fromQueue: queueId }, send.workspaceId, send.effective)
    if (sent.ok) this.service.store.deleteMeta(queueKey(queueId))
    return sent
  }

  /**
   * A message into Ambio chat: authorized and audited like any send, then
   * sent through the chat engine, which creates the conversation when it is
   * new and ingests the turn as the sender's. AgentChat's receipt, derived
   * from the request, keeps a repeat from sending twice.
   */
  private chatSend(principal: Principal, requestId: string, send: Extract<HostCommand, { op: 'send' }>): Promise<RemoteResult> {
    const key = JSON.stringify([ownerOf(principal), requestId])
    const earlier = this.chatSends.get(key)
    if (earlier) return earlier
    const run = async (): Promise<RemoteResult> => {
      const { workspaceId } = send
      const allowed = authorize(principal, this.grantsFor(principal), 'send', workspaceId, send.effective)
      if (!allowed.ok) {
        this.record(principal, 'send', workspaceId, send.conversationId, undefined, 'refused', allowed.message)
        return refused(allowed.code, allowed.message)
      }
      const chat = this.computer.chat
      if (!chat) return refused('unavailable', 'Ambio chat is not available on this computer')
      if (send.attachments?.some(item => item.kind !== 'clash')) return refused('invalid', 'Ambio chat takes no attachments from other devices yet')
      if (send.conversationId) {
        const summary = this.service.store.summary(send.conversationId)
        if (!summary || summary.client !== CHAT_DELIVERY) return refused('not-found', 'No such Ambio chat conversation')
        if (summary.status !== 'idle') return refused('conflict', 'A turn is already under way in this conversation')
      }
      // What a clash is about, as it stands now, goes with the words, as the desktop sends it.
      const clashed = send.attachments?.filter(item => item.kind === 'clash') ?? []
      const waiting = clashed.length ? await this.clashes(workspaceId).catch(() => []) : []
      const context = clashed.length ? `${CHAT_CONTEXT_MARK}${clashed.map(item => `${attachmentReference(item)}\n${clashBrief(waiting, item.path)}`).join('\n')}` : ''
      // The connection: the chosen model's, else the first that offers one.
      let choice = send.model ? chatRouteModelParts(send.model) : null
      if (send.model && !choice) return refused('invalid', 'Choose a model from the list')
      if (!choice && send.connection) choice = { providerId: send.connection, model: '' }
      if (!choice && !send.conversationId) {
        const first = (await this.computer.models?.(CHAT_DELIVERY).catch(() => []) ?? [])[0]
        choice = first ? chatRouteModelParts(first.id) : null
      }
      try {
        const { conversationId } = await chat.send(principal, {
          workspaceId, text: send.text + context, requestId: receiptId(key),
          ...(send.conversationId ? { conversationId: send.conversationId } : {}),
          ...(choice ? { providerId: choice.providerId, ...(send.model ? { model: choice.model } : {}) } : {}),
          ...(send.plan ? { plan: true } : {}), ...(send.thinking ? { thinking: send.thinking } : {}),
          ...(send.team ? { team: send.team, teamAccess: send.teamAccess ?? {} } : send.leaveTeam ? { leaveTeam: true as const } : {}),
        })
        this.record(principal, 'send', workspaceId, conversationId, undefined, 'accepted')
        return { ok: true, result: { conversationId } }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Ambio chat could not send this message'
        this.record(principal, 'send', workspaceId, send.conversationId, undefined, 'rejected', message)
        // A refused send may be sent again under the same request.
        this.chatSends.delete(key)
        return refused('conflict', message)
      }
    }
    const result = run()
    this.chatSends.set(key, result)
    for (const old of this.chatSends.keys()) { if (this.chatSends.size <= 500) break; this.chatSends.delete(old) }
    return result
  }

  /**
   * The first queued message, once its conversation is idle: sent as whoever
   * queued it, with their grants checked again now. A turn that did not
   * finish holds the queue, as does a send the policy refuses; the person
   * sends or removes it.
   */
  private async dispatchQueued(conversationId: string) {
    const summary = this.service.store.summary(conversationId)
    const first = summary?.queued?.[0]
    if (!summary || summary.status !== 'idle' || !first || first.held) return
    const hold = (why: string) => { this.service.execute({ kind: 'scheduler' }, `hold:${first.id}:${summary.updatedAt}`, { op: 'unqueue', conversationId, queueId: first.id, hold: why }) }
    if (summary.lastOutcome !== 'completed') return hold('The last turn did not finish, so this waits for you to send it')
    const sent = await this.sendQueued(first.by, `queue:${first.id}`, conversationId, first.id)
    if (!sent.ok) hold(sent.error.message)
  }

  /**
   * A queued message as its conversation stands now. The person's own change of
   * team or agent is kept; any other goes to whoever has the conversation when
   * it is sent, since a team may have been edited, replaced or left meanwhile.
   */
  private asItStands(principal: Principal, { joinsTeam, ...send }: KeptSend): Extract<HostCommand, { op: 'send' }> {
    const leading = this.leadingTeam(send.conversationId)
    if (!leading) {
      const { leaveTeam: _leave, ...rest } = send
      if (!rest.team || joinsTeam) return rest
      const { team: _team, teamAccess: _teamAccess, connection: _connection, ...own } = rest
      const client = this.service.store.summary(send.conversationId!)?.client ?? own.client
      if (client === own.client) return own
      const { model: _model, thinking: _thinking, access: _access, command: _command, ...plain } = own
      const access = this.teamLevels([client], this.grantsFor(principal)?.ceiling)?.teamAccess[client]
      return { ...plain, client, ...(access ? { access } : {}), effective: effectiveCapability(client, access) }
    }
    if (joinsTeam || send.leaveTeam || (send.command && send.client !== leading.lead.client)) return send
    return this.toLeading(principal, send, leading)
  }

  private turnCapability(summary: ConversationSummary) {
    const turnId = summary.activeTurnId
    return turnId ? this.service.store.turn(summary.id, turnId)?.effective : undefined
  }

  private read(principal: Principal, op: Operation, workspaceId: string | undefined, load: () => unknown): RemoteResult {
    const allowed = authorize(principal, this.grantsFor(principal), op, workspaceId)
    if (!allowed.ok) return refused(allowed.code, allowed.message)
    return { ok: true, result: load() }
  }

  private command(principal: Principal, requestId: string, command: HostCommand, workspaceId: string, capability: ReturnType<typeof effectiveCapability> | undefined): RemoteResult {
    const allowed = authorize(principal, this.grantsFor(principal), command.op, workspaceId, capability)
    const conversationId = 'conversationId' in command ? command.conversationId : undefined
    const target = command.op === 'decide' || command.op === 'answer' ? command.attentionId : undefined
    if (!allowed.ok) {
      this.record(principal, command.op, workspaceId, conversationId, target, 'refused', allowed.message)
      return refused(allowed.code, allowed.message)
    }
    const receipt: CommandReceipt = this.service.execute(principal, requestId, command)
    this.record(principal, command.op, workspaceId, receipt.conversationId ?? conversationId, target, receipt.outcome, receipt.error?.message)
    return receipt.outcome === 'accepted' ? { ok: true, result: receipt.result } : { ok: false, error: receipt.error! }
  }

  private record(principal: Principal, op: string, workspaceId: string | undefined, conversationId: string | undefined, target: string | undefined, outcome: 'accepted' | 'rejected' | 'conflict' | 'refused', detail?: string) {
    // The desktop's own actions are not remote; only remote principals are audited.
    if (principal.kind === 'desktop') return
    this.audit.append({
      at: Date.now(), principal: principal.kind, ...(principal.kind === 'device' ? { device: `${principal.name} (${principal.deviceId})` } : {}),
      op, ...(workspaceId ? { workspaceId } : {}), ...(conversationId ? { conversationId } : {}), ...(target ? { target } : {}), outcome, ...(detail ? { detail } : {}),
    })
  }
}

class InvalidInput extends Error {}

const refused = (code: ErrorCode, message: string): RemoteResult => ({ ok: false, error: { code, message } })

/** AgentChat's receipt for a request: a UUID-shaped digest, the same for the same request. */
function receiptId(key: string): string {
  const hex = createHash('sha256').update(key).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** A queued message's turn. `joinsTeam`: the person chose this team for the conversation with it. */
type KeptSend = Extract<HostCommand, { op: 'send' }> & { joinsTeam?: boolean }

/** Where a queued message's turn is kept until it is sent. */
const queueKey = (queueId: string) => `queue:${queueId}`

function text(value: unknown, name: string, max = 512): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new InvalidInput(`${name} must be a string of 1 to ${max} characters`)
  return value
}

function list(value: unknown, name: string, longest = 64): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item || item.length > longest)) throw new InvalidInput(`${name} must be a list of short texts`)
  return value as string[]
}

/** Whose uploads these are: one device's, never another's. */
function ownerOf(principal: Principal): string {
  return principal.kind === 'device' || principal.kind === 'member' ? `device:${principal.deviceId}` : principal.kind
}

function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new InvalidInput(`${name} must be true or false`)
  return value
}

function oneOf<T extends string>(value: unknown, options: readonly T[], name: string): T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw new InvalidInput(`${name} must be one of ${options.join(', ')}`)
  return value as T
}

function answers(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidInput('answers must map each question to an answer')
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length || entries.some(([key, item]) => typeof item !== 'string' || key.length > 2000 || item.length > 10_000)) throw new InvalidInput('answers must map each question to an answer')
  return Object.fromEntries(entries) as Record<string, string>
}
