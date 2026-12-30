/**
 * The host core, put together (docs/REMOTE_AND_MOBILE_PLAN.md §7.3): the store,
 * the conversation service, the effect worker and the delivery engine always
 * run; the gateway runs while remote access is on. Electron main creates one
 * and passes in what only it has (archd, the delivery runner, the key vault).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EffectiveCapability } from '../src/shared/remote/changes.ts'
import { relayUrlProblem, type RemoteGrantChange, type RemotePairing, type RemoteStatus, type RemoteWay } from '../src/shared/remote/settings.ts'
import { ConversationService } from './conversations/conversationService.ts'
import { EffectWorker } from './effects/effectWorker.ts'
import { ChatEngine, chatConversationId, type ChatEngineOptions, type ChatSource } from './engines/chatEngine.ts'
import { DeliveryEngine, type DeliveryEngineOptions } from './engines/deliveryEngine.ts'
import type { EffectHandler } from './effects/effectWorker.ts'
import type { EffectKind } from './store/hostStore.ts'
import { requestTitle } from '../src/shared/agentSessions.ts'
import { newsItem, type ProjectNews, type ProjectNewsItem } from '../src/shared/projectNews.ts'
import { deskConversationId, isChatConversation, type ConversationSummary } from '../src/shared/remote/changes.ts'
import { AuditLog } from './remote/audit.ts'
import { RemoteCommands, type ComputerReads } from './remote/commands.ts'
import { DeviceRegistry } from './remote/devices.ts'
import { AttachmentUploads } from './remote/uploads.ts'
import { asksPerson, ConversationNews } from './remote/conversationNews.ts'
import { RemoteGateway } from './remote/gateway.ts'
import type { RelayState } from './remote/relayLink.ts'
import { HostIdentity, type KeyVault } from './remote/identity.ts'
import { AmbioAccount } from './remote/ambioAccount.ts'
import { HOSTED_RELAY, allowanceNotice, isHostedRelay, type AllowanceNotice } from '../src/shared/remote/accounts.ts'
import { tailscaleAddresses } from './remote/tailscale.ts'
import { HostStore } from './store/hostStore.ts'
import { ConversationIndexer } from './search/conversationIndexer.ts'
import { SearchIndex } from './search/searchIndex.ts'
import type { ConversationHit } from '../src/shared/conversationSearch.ts'
import { AgentPreferenceStore } from './preferences/agentPreferences.ts'

export interface HostRuntimeOptions extends DeliveryEngineOptions, Omit<ComputerReads, 'archd' | 'uploads' | 'chat' | 'search' | 'recall'> {
  /** Where a project's attachments are kept (electron/attachments.ts); without it, phones cannot attach files. */
  attachmentsDirectory?: (workspaceId: string) => string
  /** Holds host.sqlite. */
  directory: string
  /** Every project Ambio knows, for devices paired with all projects. */
  projects?: () => string[]
  /** Shows a system notification about the relay allowance; each notice once (allowanceNotice). */
  notify?: (notice: AllowanceNotice) => void
  /** Holds the audit log. */
  auditDirectory: string
  vault: KeyVault
  projectName: (workspaceId: string) => string | undefined
  hostName?: string
  /** Where the gateway listens; default: this computer's Tailscale addresses. */
  addresses?: () => string[]
  port?: number
  /** What happened in the conversations of every project, whichever the desktop has open. */
  news?: (news: ProjectNews) => void
  /** Something about remote access changed (a device paired, the gateway started). */
  onChange?: () => void
  /** Opens a page in the browser: signing in to the Ambio account. */
  openUrl?: (url: string) => void
  /** Ambio chat, whose conversations are ingested like every other. */
  chat?: ChatSource
  /** Before another device sends into Ambio chat (ChatEngineOptions.sending). */
  chatSending?: (chatId?: string) => void
  /** A chat another device started with a team leads it (ChatEngineOptions.lead). */
  chatLead?: ChatEngineOptions['lead']
  /** One agent takes a chat back from its team (ChatEngineOptions.leave). */
  chatLeave?: ChatEngineOptions['leave']
}

/** Each effect goes to the engine that runs its conversation: AgentChat for `chat:` conversations, the delivery runner otherwise. */
function byConversation(delivery: Partial<Record<EffectKind, EffectHandler>>, chat: Partial<Record<EffectKind, EffectHandler>>): Partial<Record<EffectKind, EffectHandler>> {
  const kinds = new Set([...Object.keys(delivery), ...Object.keys(chat)] as EffectKind[])
  return Object.fromEntries([...kinds].map(kind => [kind, (effect: Parameters<EffectHandler>[0]) => {
    // A card of the conversation's own waits on archd's desk, whoever runs the conversation.
    const handler = (isChatConversation(effect.lane) && !(effect.input as { standing?: boolean }).standing ? chat : delivery)[kind]
    return handler ? handler(effect) : Promise.resolve({ status: 'failed' as const, error: `This conversation's agent cannot carry out ${kind}` })
  }]))
}

const ENABLED_KEY = 'remote-enabled'
const KEEP_AWAKE_KEY = 'remote-keep-awake-while-plugged-in'
const RELAY_KEY = 'remote-relay-url'
/** Set when Tailscale alone was chosen. */
const TAILSCALE_ONLY_KEY = 'remote-tailscale-only'

export class HostRuntime {
  readonly store: HostStore
  readonly service: ConversationService
  readonly engine: DeliveryEngine
  readonly chat: ChatEngine | undefined
  readonly worker: EffectWorker
  readonly devices: DeviceRegistry
  readonly audit: AuditLog
  readonly commands: RemoteCommands
  readonly preferences: AgentPreferenceStore
  readonly searchIndex: SearchIndex
  readonly indexer: ConversationIndexer
  /** Only Ambio's hosted relay needs it. */
  readonly account: AmbioAccount
  private readonly options: HostRuntimeOptions
  private gateway: RemoteGateway | undefined
  private identity: HostIdentity | undefined
  private problem: string | undefined
  /** Each team task's conversation, as devices last heard of it. */
  private readonly delegations = new Map<string, string>()

  private constructor(options: HostRuntimeOptions) {
    this.options = options
    fs.mkdirSync(options.directory, { recursive: true })
    this.store = new HostStore(path.join(options.directory, 'host.sqlite'))
    this.service = new ConversationService(this.store)
    this.engine = new DeliveryEngine(this.service, options)
    this.chat = options.chat ? new ChatEngine(this.service, { chat: options.chat, ...(options.title ? { title: options.title } : {}), ...(options.team ? { team: options.team } : {}), ...(options.workspaces ? { workspaces: options.workspaces } : {}), ...(options.now ? { now: options.now } : {}), ...(options.chatSending ? { sending: options.chatSending } : {}), ...(options.chatLead ? { lead: options.chatLead } : {}), ...(options.chatLeave ? { leave: options.chatLeave } : {}) }) : undefined
    this.worker = new EffectWorker(this.service, byConversation(this.engine.handlers(), this.chat?.handlers() ?? {}))
    this.searchIndex = new SearchIndex(path.join(options.directory, 'search.sqlite'))
    this.indexer = new ConversationIndexer(this.searchIndex, this.service, { archd: options.archd, runs: options.runs, ...(options.chat ? { chat: options.chat } : {}), ...(options.workspaces ? { workspaces: options.workspaces } : {}), ...(options.title ? { title: options.title } : {}) })
    this.devices = new DeviceRegistry(this.store, Date.now, () => this.options.projects?.() ?? [])
    this.audit = new AuditLog(options.auditDirectory)
    this.preferences = new AgentPreferenceStore(this.store)
    this.account = new AmbioAccount({ store: this.store, vault: options.vault, ...(options.openUrl ? { openUrl: options.openUrl } : {}), onChange: () => this.accountChanged() })
    // Everything the computer can read goes through whole, so a new kind cannot be left out here; attachments and chat become the host's own.
    const { chat: _source, ...reads } = options
    this.commands = new RemoteCommands(this.service, this.audit, this.devices.grantsFor, { ...reads, ...(options.attachmentsDirectory ? { uploads: new AttachmentUploads(options.attachmentsDirectory) } : {}), ...(this.chat ? { chat: this.chat } : {}),
      search: (workspaceIds, query, limit) => this.indexer.search(workspaceIds, query, limit, true), recall: conversationId => this.recall(conversationId) }, this.preferences)
  }

  private newsOf(event: Parameters<typeof newsItem>[0]): ProjectNewsItem[] {
    const { id, workspaceId } = event.summary
    const project = this.options.projectName(workspaceId)
    if (!project || this.indexer.isForgotten(id) || this.indexer.isForgotten(deskConversationId(id))) return []
    const title = this.options.title?.(workspaceId, deskConversationId(id)) ?? event.summary.title ?? requestTitle(this.store.snapshot(id)?.turns[0]?.request.text ?? '')
    return [newsItem({ ...event, summary: { ...event.summary, ...(title ? { title } : {}) } }, project)]
  }

  /** Every request that waits on the person now, in every project. */
  waiting(): ProjectNewsItem[] {
    return this.store.withAttention().flatMap(id => {
      const summary = this.store.summary(id)
      return summary ? this.store.openAttention(id).filter(asksPerson).flatMap(request => this.newsOf({ kind: 'waiting', id: request.id, at: request.askedAt, summary, request })) : []
    })
  }

  /** Tells the desktop what ended and what waits, once it has settled. */
  private startNews(tell: (news: ProjectNews) => void) {
    const news = new ConversationNews({
      store: this.store, delegated: (workspaceId, id) => this.commands.delegated(workspaceId, id), ...(this.options.now ? { now: this.options.now } : {}),
      settled: () => {
        const ended = news.current().filter(event => event.kind !== 'waiting').flatMap(event => this.newsOf(event))
        news.told()
        tell({ waiting: this.waiting(), ended })
      },
    })
    const stop = this.service.subscribe(changes => {
      for (const change of changes) {
        news.changed(change.conversationId, [change])
        if (change.change.kind.startsWith('attention.')) news.settle()
      }
    })
    this.stopNews = () => { stop(); news.clear() }
  }

  private stopNews?: () => void

  /**
   * The person renamed a conversation (desktop id: a chat's own id): every
   * client hears its new name, or the agent's again when the name was cleared.
   */
  retitle(workspaceId: string, conversationId: string) {
    const id = [conversationId, chatConversationId(conversationId)].find(candidate => this.store.summary(candidate)?.workspaceId === workspaceId)
    const title = id ? this.options.title?.(workspaceId, conversationId) : undefined
    if (id && title) this.service.report({ kind: 'engine.titled', conversationId: id, title })
  }

  /** A team took a conversation over or left it, or changed (host ids): every client hears who leads it, and how its tasks stand. */
  teamed(workspaceId: string, conversationId: string) {
    this.delegated(workspaceId, conversationId)
    const summary = this.store.summary(conversationId)
    if (summary?.workspaceId !== workspaceId) return
    const team = this.options.team?.(workspaceId, conversationId) ?? null
    // Learning who leads it is not activity: the conversation keeps its place in the lists.
    this.service.reportAll([{ kind: 'engine.teamed', conversationId, team }], summary.updatedAt)
  }

  /** How a task stands is the team's to know, not its conversation's: lists hear it from here, and its name. */
  private delegated(workspaceId: string, leadId: string) {
    for (const task of this.options.teams?.leads(workspaceId).find(lead => lead.conversationId === leadId)?.tasks ?? []) {
      const summary = this.store.summary(task.conversationId)
      if (summary?.workspaceId !== workspaceId) continue
      const stands = JSON.stringify(task)
      if (this.delegations.get(task.conversationId) === stands) continue
      this.delegations.set(task.conversationId, stands)
      const title = this.options.title?.(workspaceId, deskConversationId(task.conversationId))
      if (title && title !== summary.title) this.service.reportAll([{ kind: 'engine.titled', conversationId: task.conversationId, title }], summary.updatedAt)
      else this.gateway?.relist(task.conversationId)
    }
  }

  /** Conversations in these projects that match, for the desktop. */
  search(workspaceIds: string[], query: string, limit: number): Promise<ConversationHit[]> {
    return this.indexer.search(workspaceIds, query, limit)
  }

  /** A conversation as the host has it, read back from its saved run when it is older than the host's own record. */
  async find(conversationId: string): Promise<ConversationSummary | undefined> {
    if (!this.store.summary(conversationId)) await this.recall(conversationId)?.read()
    return this.store.summary(conversationId)
  }

  /** How to read back a conversation from before the host kept them, when it can be. */
  private recall(conversationId: string): { workspaceId: string; read: () => Promise<void> } | undefined {
    const workspaceId = this.indexer.recallable(conversationId)
    if (!workspaceId) return undefined
    return { workspaceId, read: async () => isChatConversation(conversationId) ? this.chat?.recall(conversationId) : this.engine.recall(workspaceId, conversationId) }
  }

  /** Opens the host and settles what the last run left unfinished. */
  static async open(options: HostRuntimeOptions): Promise<HostRuntime> {
    const runtime = new HostRuntime(options)
    // Turns whose agent ended while the host was away end with their real outcome first;
    // recovery then calls what is left interrupted.
    runtime.engine.settle()
    runtime.chat?.settle()
    runtime.worker.recover({
      engineAlive: (conversationId, turnId) => isChatConversation(conversationId) ? !!runtime.chat?.engineAlive(conversationId) : runtime.engine.engineAlive(conversationId, turnId),
    })
    runtime.engine.start()
    runtime.chat?.start()
    runtime.indexer.start()
    if (options.news) runtime.startNews(options.news)
    void runtime.worker.drain().catch(error => console.error('[host] effects failed', error))
    try { runtime.audit.prune() } catch { /* pruned next start */ }
    // Offline is fine: the account is fetched again before each relay connection.
    await runtime.account.open().catch(() => {})
    if (runtime.store.meta(ENABLED_KEY) === 'true') await runtime.startGateway()
    return runtime
  }

  get enabled() { return this.store.meta(ENABLED_KEY) === 'true' }

  status(): RemoteStatus {
    const connected = new Set(this.gateway?.connected() ?? [])
    const devices = this.devices.list().filter(device => !device.revokedAt && this.devices.active(device.id))
    const way = this.way(devices.length > 0)
    return {
      enabled: this.enabled,
      ...(way ? { way } : {}),
      keepAwakeWhilePluggedIn: this.store.meta(KEEP_AWAKE_KEY) === 'true',
      listening: !!this.gateway?.running,
      routes: this.gateway?.routes ?? [],
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.relayUrl ? { relay: { url: this.relayUrl, ...relayView(this.gateway?.relayState) } } : {}),
      account: this.account.view(),
      devices: devices.map(device => ({
        id: device.id, name: device.name, grants: this.devices.active(device.id)!.grants, pairedAt: device.pairedAt,
        ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}), connected: connected.has(device.id),
      })),
    }
  }

  async setEnabled(enabled: boolean): Promise<RemoteStatus> {
    this.store.transaction(() => this.store.setMeta(ENABLED_KEY, enabled ? 'true' : 'false'))
    if (enabled) await this.startGateway()
    else await this.stopGateway()
    this.options.onChange?.()
    return this.status()
  }

  get relayUrl(): string | undefined { return this.store.meta(RELAY_KEY) || undefined }

  /** A phone paired with no relay set, such as before the relay existed, connects over Tailscale. */
  private way(paired: boolean): RemoteWay | undefined {
    const relay = this.relayUrl
    if (relay) return isHostedRelay(relay) ? 'ambio' : 'custom'
    return paired || this.store.meta(TAILSCALE_ONLY_KEY) === 'true' ? 'tailscale' : undefined
  }

  /** Chooses how phones reach this computer and turns remote access on, starting it again to use that. */
  async connect(way: RemoteWay, url?: string): Promise<RemoteStatus> {
    const relay = way === 'ambio' ? HOSTED_RELAY : way === 'custom' ? (url ?? '').trim().replace(/\/+$/, '') : ''
    const problem = way === 'tailscale' ? undefined : relayUrlProblem(relay)
    if (problem) throw new Error(problem)
    this.store.transaction(() => {
      this.store.setMeta(RELAY_KEY, relay)
      this.store.setMeta(TAILSCALE_ONLY_KEY, String(way === 'tailscale'))
      this.store.setMeta(ENABLED_KEY, 'true')
    })
    await this.stopGateway()
    await this.startGateway()
    this.options.onChange?.()
    return this.status()
  }

  setKeepAwakeWhilePluggedIn(enabled: boolean): RemoteStatus {
    this.store.transaction(() => this.store.setMeta(KEEP_AWAKE_KEY, String(enabled)))
    this.options.onChange?.()
    return this.status()
  }

  /** A one-time pairing link for the QR code. */
  /**
   * A one-time pairing link. Without projects, the device may use every
   * project and choose each chat's access itself, up to full access.
   */
  pair(projects?: string[], ceiling: EffectiveCapability = 'full'): RemotePairing {
    if (!this.gateway?.running) throw new Error(this.problem ?? 'Turn remote access on before pairing a device.')
    const all = !projects
    const chosen = projects ?? this.options.projects?.() ?? []
    if (!chosen.length) throw new Error('Open a project in Ambio before pairing a phone.')
    const { link, url } = this.gateway.createPairing(chosen, { ceiling, ...(all ? { allProjects: true } : {}) })
    return { url, expiresAt: link.expiresAt }
  }

  revoke(deviceId: string): boolean {
    const revoked = this.gateway ? this.gateway.revoke(deviceId) : this.devices.revoke(deviceId)
    this.options.onChange?.()
    return revoked
  }

  /** A project was added, renamed or removed on this computer. */
  projectsChanged() { this.gateway?.projectsChanged() }

  /** Changes what a device may do; its connections close so it signs in under the new grants. */
  setGrants(deviceId: string, grants: RemoteGrantChange): RemoteStatus {
    const device = this.devices.active(deviceId)
    if (!device) throw new Error('That device is no longer paired.')
    const next = { ...device.grants, ...grants }
    if (!next.projects.length) throw new Error('A device needs at least one project.')
    this.devices.setGrants(deviceId, next)
    this.gateway?.disconnect(deviceId, 'What this device may do changed on the computer')
    this.options.onChange?.()
    return this.status()
  }

  /** Starts signing in to the Ambio account in the browser. */
  async signIn(): Promise<RemoteStatus> {
    await this.account.signIn()
    return this.status()
  }

  async signOut(): Promise<RemoteStatus> {
    await this.account.signOut()
    return this.status()
  }

  /** Adds a sign-in method to the account, in the browser. */
  async addSignIn(provider: string): Promise<RemoteStatus> {
    await this.account.addSignIn(provider)
    return this.status()
  }

  /** Deletes the Ambio account; the hosted relay stops reaching this computer. */
  async deleteAccount(): Promise<RemoteStatus> {
    await this.account.deleteAccount()
    return this.status()
  }

  /** Stops waiting for the browser sign-in. */
  cancelSignIn(): RemoteStatus {
    this.account.cancel()
    return this.status()
  }

  /** Opens Ambio Pro's checkout (Paddle) in the browser. */
  async buyPro(interval: 'monthly' | 'yearly'): Promise<RemoteStatus> {
    await this.account.buyPro(interval)
    return this.status()
  }

  /** Opens the page to change or cancel Ambio Pro bought on a computer. */
  async managePro(): Promise<RemoteStatus> {
    await this.account.managePro()
    return this.status()
  }

  /** The account's plan and usage, fetched again for Settings. */
  async refreshAccount(): Promise<RemoteStatus> {
    await this.account.refresh().catch(() => {})
    return this.status()
  }

  async close() {
    this.stopNews?.()
    this.account.close()
    this.engine.close()
    this.chat?.close()
    this.worker.close()
    await this.stopGateway()
    await this.indexer.close()
    this.searchIndex.close()
    this.store.close()
  }

  private async startGateway() {
    if (this.gateway?.running) return
    this.problem = undefined
    const addresses = (this.options.addresses ?? (() => tailscaleAddresses()))()
    const relay = this.relayUrl
    if (!addresses.length && !relay) {
      this.problem = 'Tailscale is not running on this computer. Install it and sign in, or set a relay, then turn remote access on again.'
      return
    }
    try {
      this.identity ??= await HostIdentity.load(this.store, this.options.vault)
    } catch (error) {
      this.problem = `Ambio could not open its remote access key: ${error instanceof Error ? error.message : String(error)}`
      return
    }
    const gateway = new RemoteGateway({
      service: this.service, commands: this.commands, devices: this.devices, identity: this.identity,
      hostName: this.options.hostName ?? os.hostname(), projectName: this.options.projectName,
      addresses, ...(this.options.port ? { port: this.options.port } : {}),
      ...(relay ? { relay, onRelayState: () => this.options.onChange?.() } : {}),
      // Ambio's hosted relay needs the account; other relays never see it.
      ...(relay && isHostedRelay(relay) ? { relayToken: () => this.account.entitlement() } : {}),
      onPaired: () => this.options.onChange?.(),
    })
    try {
      await gateway.start()
      this.gateway = gateway
    } catch (error) {
      this.problem = `Remote access could not start: ${error instanceof Error ? error.message : String(error)}`
      await gateway.stop().catch(() => {})
    }
  }

  /** Signed in or out: the hosted relay link starts again with the new account. */
  private accountChanged() {
    this.options.onChange?.()
    const notice = allowanceNotice(this.account.view())
    if (notice && this.options.notify && this.store.meta('relay-allowance-notice') !== notice.key) {
      this.store.setMeta('relay-allowance-notice', notice.key)
      this.options.notify(notice)
    }
    const relay = this.relayUrl
    const signedIn = this.account.view().signedIn
    if (signedIn === this.lastSignedIn) return
    this.lastSignedIn = signedIn
    if (this.gateway && relay && isHostedRelay(relay)) void this.stopGateway().then(() => this.startGateway()).then(() => this.options.onChange?.())
  }

  private lastSignedIn: boolean | undefined

  private async stopGateway() {
    const gateway = this.gateway
    this.gateway = undefined
    this.problem = undefined
    await gateway?.stop()
  }
}

function relayView(state: RelayState | undefined): { state: 'off' | 'connecting' | 'online' | 'offline'; error?: string; code?: number } {
  if (!state) return { state: 'off' }
  return state.kind === 'offline' && (state.error || state.code) ? { state: 'offline', ...(state.error ? { error: state.error } : {}), ...(state.code ? { code: state.code } : {}) } : { state: state.kind }
}
