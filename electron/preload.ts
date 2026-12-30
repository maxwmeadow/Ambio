import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { MapBackup, ProjectConfig, TrashedProject, WsMessage } from '../src/shared/types'
import type { AppSettings } from '../src/shared/appSettings'
import type { CloneProgress } from '../src/shared/projectClone'
import type { ToolServerConfig, ToolServerList, ToolServerScope, ToolServerStatus } from '../src/shared/toolServers'
import type { CommandId, SystemRole, NativeTextFieldMenu } from '../src/shared/appMenu'
import type { TerminalBridge, TerminalEvent, TerminalStart } from '../src/shared/terminal'
import type { BrowserBounds, BrowserBridge, BrowserEvent } from '../src/shared/browser'
import type { AgentToolSetup, DeliveryEvent, DeliveryHost, DeliveryRequest, DeliveryResult, DeliveryRun, ModelOption } from '../src/shared/agentDelivery'
import type { ResumeState } from '../src/shared/agentResume'
import type { RemoteGrantChange, RemotePairing, RemoteStatus, RemoteWay } from '../src/shared/remote/settings'
import type { EffectiveCapability } from '../src/shared/remote/changes'
import type { MemoryNoteText, MemorySaveResult, MemoryView } from '../src/shared/memory'
import type { AgentPreferences, PreferencesPatch } from '../src/shared/remote/preferences'
import type { AgentTeam, TeamSession } from '../src/shared/agentTeams'
import type { SessionLink } from '../src/shared/agentSessions'
import type { PinnedQuestion } from '../src/shared/agentQuestions'
import type { AgentVersion } from '../src/shared/agentVersions'
import type { AgentSignInHost, AgentSignInState } from '../src/shared/agentSignIn'
import type { AgentFileStep } from '../src/shared/agentFileActivity'
import type { Attachment } from '../src/shared/attachments'
import type { AgentCommand, AgentCommandScope } from '../src/shared/agentCommands'
import type { DictationBridge } from '../src/shared/dictation'
import type { ClientUsage } from '../src/shared/agentUsage'
import type { EditorDirectoryEntry, EditorFile, EditorOpenRequest, FileSource, SaveSourceResult } from '../src/shared/editorFiles'
import type { ScopeProgress } from './scopeDefaults'
import type { DesktopIntegrationStatus } from './desktopIntegration'
import type { ConnectionTestResult } from './agentConnectionTest'

export type { ConnectionCheck, ConnectionTestResult } from './agentConnectionTest'
import type { ChatProvider, ChatProviderInput, ChatConnectionTest, ChatConversation, ChatSnapshot, ChatSendInput } from '../src/shared/agentChat'
import type { ChatGPTState, ChatGPTModel } from '../src/shared/chatgpt'
import type { ChangedFile, HistoryFileVersions, HistoryList, HistorySource } from '../src/shared/changeHistory'

// Expose a safe API to the renderer process
contextBridge.exposeInMainWorld('ambio', {
  dictation: {
    begin: id => ipcRenderer.invoke('dictation:begin', id),
    captured: id => ipcRenderer.invoke('dictation:captured', id),
    preview: (id, samples, vocabulary) => ipcRenderer.invoke('dictation:preview', id, samples, vocabulary),
    transcribe: (id, samples, vocabulary) => ipcRenderer.invoke('dictation:transcribe', id, samples, vocabulary),
    cancel: id => ipcRenderer.invoke('dictation:cancel', id),
  } satisfies DictationBridge,
  terminal: {
    profiles: () => ipcRenderer.invoke('terminal:profiles'),
    locateProfile: () => ipcRenderer.invoke('terminal:locate-profile'),
    readClipboard: () => ipcRenderer.invoke('terminal:read-clipboard'),
    start: (input: TerminalStart) => ipcRenderer.invoke('terminal:start', input),
    write: (id: string, data: string) => ipcRenderer.send('terminal:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('terminal:resize', id, cols, rows),
    acknowledge: (id: string, count: number) => ipcRenderer.send('terminal:acknowledge', id, count),
    stop: (id: string) => ipcRenderer.invoke('terminal:stop', id),
    onEvent: (listener: (event: TerminalEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: TerminalEvent) => listener(value)
      ipcRenderer.on('terminal:event', handler)
      return () => ipcRenderer.removeListener('terminal:event', handler)
    },
  } satisfies TerminalBridge,
  browser: {
    navigate: (id: string, url: string) => ipcRenderer.invoke('browser:navigate', id, url),
    back: (id: string) => ipcRenderer.send('browser:back', id),
    forward: (id: string) => ipcRenderer.send('browser:forward', id),
    reload: (id: string) => ipcRenderer.send('browser:reload', id),
    stop: (id: string) => ipcRenderer.send('browser:stop', id),
    show: (id: string, bounds: BrowserBounds | null) => ipcRenderer.send('browser:show', id, bounds),
    focus: (id: string) => ipcRenderer.send('browser:focus', id),
    capture: (id: string) => ipcRenderer.invoke('browser:capture', id),
    openExternal: (id: string) => ipcRenderer.send('browser:open-external', id),
    find: (id: string, text: string, forward?: boolean, findNext?: boolean) => ipcRenderer.send('browser:find', id, text, forward, findNext),
    zoom: (id: string, direction: 'in' | 'out' | 'reset') => ipcRenderer.send('browser:zoom', id, direction),
    suggest: (text: string) => ipcRenderer.invoke('browser:suggest', text),
    localServers: () => ipcRenderer.invoke('browser:local-servers'),
    showDownload: (downloadId: string) => ipcRenderer.send('browser:show-download', downloadId),
    cancelDownload: (downloadId: string) => ipcRenderer.send('browser:cancel-download', downloadId),
    clearData: () => ipcRenderer.invoke('browser:clear-data'),
    close: (id: string) => ipcRenderer.invoke('browser:close', id),
    onEvent: (listener: (event: BrowserEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BrowserEvent) => listener(value)
      ipcRenderer.on('browser:event', handler)
      return () => ipcRenderer.removeListener('browser:event', handler)
    },
    onOpenRequest: (listener: (url: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, url: string) => listener(url)
      ipcRenderer.on('browser:open-request', handler)
      return () => ipcRenderer.removeListener('browser:open-request', handler)
    },
    openRequestUnhandled: (url: string) => ipcRenderer.send('browser:open-request-unhandled', url),
    onAgentTab: (listener: (tab: { id: string; agent: boolean }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, tab: { id: string; agent: boolean }) => listener(tab)
      ipcRenderer.on('browser:agent-tab', handler)
      return () => ipcRenderer.removeListener('browser:agent-tab', handler)
    },
    agentTabShown: (id: string, shown: boolean) => ipcRenderer.send('browser:agent-tab-shown', id, shown),
    setControl: (id: string, control: 'agent' | 'person') => ipcRenderer.send('browser:set-control', id, control),
    resetEmulation: (id: string) => ipcRenderer.send('browser:reset-emulation', id),
    pick: (id: string) => ipcRenderer.invoke('browser:pick', id),
    cancelPick: (id: string) => ipcRenderer.send('browser:cancel-pick', id),
    answerDialog: (id: string, ok: boolean, text?: string, block?: boolean) => ipcRenderer.send('browser:answer-dialog', id, ok, text, block),
    openPage: (file: string) => ipcRenderer.invoke('browser:open-page', file).then(() => undefined),
  } satisfies BrowserBridge,
  agentSignIn: {
    status: (hostId: AgentSignInHost): Promise<AgentSignInState> => ipcRenderer.invoke('agent-sign-in:status', hostId),
    start: (hostId: AgentSignInHost, method?: 'device-code'): Promise<AgentSignInState> => ipcRenderer.invoke('agent-sign-in:start', hostId, method),
    submitCode: (hostId: AgentSignInHost, code: string): Promise<void> => ipcRenderer.invoke('agent-sign-in:submit-code', hostId, code),
    cancel: (hostId: AgentSignInHost): Promise<void> => ipcRenderer.invoke('agent-sign-in:cancel', hostId),
    signOut: (hostId: AgentSignInHost): Promise<void> => ipcRenderer.invoke('agent-sign-in:sign-out', hostId),
    onChanged: (callback: (state: AgentSignInState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: AgentSignInState) => callback(state)
      ipcRenderer.on('agent-sign-in:changed', listener)
      return () => ipcRenderer.removeListener('agent-sign-in:changed', listener)
    },
  },
  getChatGPTState: (): Promise<ChatGPTState> => ipcRenderer.invoke('chatgpt:state'),
  signInChatGPT: (id?: string): Promise<ChatGPTState> => ipcRenderer.invoke('chatgpt:sign-in', id),
  cancelChatGPTSignIn: (): Promise<void> => ipcRenderer.invoke('chatgpt:cancel-sign-in'),
  selectChatGPTProfile: (id: string): Promise<ChatGPTState> => ipcRenderer.invoke('chatgpt:select-profile', id),
  signOutChatGPT: (): Promise<{ state: ChatGPTState; detail: string }> => ipcRenderer.invoke('chatgpt:sign-out'),
  listChatGPTModels: (): Promise<ChatGPTModel[]> => ipcRenderer.invoke('chatgpt:models'),
  selectChatGPTModel: (slug: string): Promise<ChatGPTState> => ipcRenderer.invoke('chatgpt:select-model', slug),
  manageChatGPTUsage: (): Promise<void> => ipcRenderer.invoke('chatgpt:usage'),
  chatProviders: (): Promise<ChatProvider[]> => ipcRenderer.invoke('chat:providers'),
  saveChatProvider: (input: ChatProviderInput): Promise<ChatProvider> => ipcRenderer.invoke('chat:provider-save', input),
  testChatProvider: (input: ChatProviderInput): Promise<ChatConnectionTest> => ipcRenderer.invoke('chat:provider-test', input),
  removeChatProvider: (id: string): Promise<void> => ipcRenderer.invoke('chat:provider-remove', id),
  changeHistory: (workspaceId: string): Promise<HistoryList> => ipcRenderer.invoke('history:list', workspaceId),
  onChangeHistory: (callback: (workspaceId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, workspaceId: string) => callback(workspaceId)
    ipcRenderer.on('history:changed', listener)
    return () => ipcRenderer.removeListener('history:changed', listener)
  },
  changeHistoryFiles: (workspaceId: string, source: HistorySource): Promise<ChangedFile[]> => ipcRenderer.invoke('history:files', workspaceId, source),
  changeHistoryVersions: (workspaceId: string, source: HistorySource, path: string, previousPath?: string): Promise<HistoryFileVersions> => ipcRenderer.invoke('history:versions', workspaceId, source, path, previousPath),
  conversationTitles: (workspaceId: string): Promise<Record<string, string>> => ipcRenderer.invoke('agent:conversation-titles', workspaceId),
  personTitles: (workspaceId: string): Promise<Record<string, string>> => ipcRenderer.invoke('agent:person-titles', workspaceId),
  renameConversation: (workspaceId: string, conversationId: string, title: string): Promise<void> => ipcRenderer.invoke('agent:rename-conversation', workspaceId, conversationId, title),
  onConversationTitles: (callback: (workspaceId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, workspaceId: string) => callback(workspaceId)
    ipcRenderer.on('agent:conversation-titles', listener)
    return () => ipcRenderer.removeListener('agent:conversation-titles', listener)
  },
  deleteChat: (id: string): Promise<void> => ipcRenderer.invoke('chat:delete', id),
  chatConversations: (workspaceId: string, mappingAttemptId?: string): Promise<ChatConversation[]> => ipcRenderer.invoke('chat:list', workspaceId, mappingAttemptId),
  createChat: (workspaceId: string, providerId: string, model?: string, mappingAttemptId?: string): Promise<ChatConversation> => ipcRenderer.invoke('chat:create', workspaceId, providerId, model, mappingAttemptId),
  chatSnapshot: (id: string): Promise<ChatSnapshot> => ipcRenderer.invoke('chat:snapshot', id),
  cachedChat: (id: string): Promise<ChatSnapshot> => ipcRenderer.invoke('chat:cached', id),
  searchConversations: (workspaceIds: string[], query: string, limit?: number): Promise<import('../src/shared/conversationSearch').ConversationHit[]> => ipcRenderer.invoke('conversations:search', workspaceIds, query, limit),
  forgetConversation: (conversationId: string): Promise<void> => ipcRenderer.invoke('conversations:forget', conversationId),
  onAgentFileStep: (callback: (step: AgentFileStep) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, step: AgentFileStep) => callback(step)
    ipcRenderer.on('agent:file-step', listener)
    return () => ipcRenderer.removeListener('agent:file-step', listener)
  },
  sendChat: (input: ChatSendInput): Promise<void> => ipcRenderer.invoke('chat:send', input),
  listChatCommands: (workspaceId: string): Promise<AgentCommand[]> => ipcRenderer.invoke('chat:commands', workspaceId),
  stopChat: (id: string): Promise<void> => ipcRenderer.invoke('chat:stop', id),
  approveChat: (id: string, requestId: string, allow: boolean): Promise<void> => ipcRenderer.invoke('chat:approve', id, requestId, allow),
  answerChat: (id: string, requestId: string, answers: string[][] | null): Promise<void> => ipcRenderer.invoke('chat:answer', id, requestId, answers),
  // Project management
  openProjectDialog: (): Promise<ProjectConfig | null> =>
    ipcRenderer.invoke('project:open-dialog'),

  cloneProject: async (remoteUrl: string, parentDir: string, onProgress: (progress: CloneProgress) => void): Promise<ProjectConfig> => {
    const requestId = crypto.randomUUID()
    const handler = (_event: Electron.IpcRendererEvent, id: string, progress: CloneProgress) => {
      if (id === requestId) onProgress(progress)
    }
    ipcRenderer.on('project:clone-progress', handler)
    try {
      return await ipcRenderer.invoke('project:clone', remoteUrl, parentDir, requestId)
    } finally {
      ipcRenderer.removeListener('project:clone-progress', handler)
    }
  },

  openProject: (config: ProjectConfig): Promise<ProjectConfig> =>
    ipcRenderer.invoke('project:open', config),

  chooseDirectory: (purpose?: 'clone'): Promise<string | null> =>
    ipcRenderer.invoke('dialog:choose-directory', purpose),

  createProject: (parentDir: string, name: string): Promise<ProjectConfig> =>
    ipcRenderer.invoke('project:create', { parentDir, name }),

  listRecentProjects: (): Promise<ProjectConfig[]> =>
    ipcRenderer.invoke('project:list-recent'),
  getRecentProject: (id: string): Promise<ProjectConfig | null> => ipcRenderer.invoke('project:get-recent', id),

  removeProject: (projectId: string): Promise<void> =>
    ipcRenderer.invoke('project:remove', projectId),

  /** Ask for a moved project's new folder; null when the user cancels. */
  relocateProject: (projectId: string): Promise<ProjectConfig | null> =>
    ipcRenderer.invoke('project:relocate', projectId),
  listTrash: (): Promise<TrashedProject[]> => ipcRenderer.invoke('project:list-trash'),
  restoreTrash: (trashId: string): Promise<ProjectConfig> => ipcRenderer.invoke('project:restore-trash', trashId),
  purgeTrash: (trashId: string): Promise<void> => ipcRenderer.invoke('project:purge-trash', trashId),
  listBackups: (projectId: string): Promise<MapBackup[]> => ipcRenderer.invoke('project:list-backups', projectId),
  restoreBackup: (projectId: string, name: string): Promise<boolean> => ipcRenderer.invoke('project:restore-backup', projectId, name),
  exportMap: (projectId: string): Promise<string | null> => ipcRenderer.invoke('project:export', projectId),
  importMap: (): Promise<ProjectConfig | null> => ipcRenderer.invoke('project:import'),
  /** The Getting Started tutorial project, installed on first use; fresh starts it over. */
  openTutorial: (fresh?: boolean): Promise<{ project: ProjectConfig; installed: boolean }> => ipcRenderer.invoke('tutorial:open', fresh),

  setProjectHidden: (projectId: string, hidden: boolean): Promise<ProjectConfig> =>
    ipcRenderer.invoke('project:set-hidden', projectId, hidden),

  updateProject: (projectId: string, patch: Partial<Pick<ProjectConfig, 'name' | 'ignoredPaths' | 'sourceBoundariesReviewedAt'>>): Promise<ProjectConfig> =>
    ipcRenderer.invoke('project:update', projectId, patch),

  getResumeProjectId: (): Promise<string | null> => ipcRenderer.invoke('project:get-resume-id'),
  setResumeProjectId: (projectId: string | null): Promise<void> => ipcRenderer.invoke('project:set-resume-id', projectId),
  completeProjectLifecycle: (projectId: string, milestone: 'agentSetupCompletedAt' | 'reviewCompletedAt'): Promise<ProjectConfig> =>
    ipcRenderer.invoke('project:complete-lifecycle', projectId, milestone),

  // Mutations
  sendMutationIntent: (intent: unknown) =>
    ipcRenderer.invoke('mutation:intent', intent),

  // Node positions
  saveNodePosition: (id: string, x: number, y: number, projectId: string) =>
    ipcRenderer.invoke('node:save-position', { id, x, y, projectId }),

  // Filesystem helpers
  listDir: (dirPath: string): Promise<Array<{ name: string; isDirectory: boolean; path: string }>> =>
    ipcRenderer.invoke('fs:list-dir', dirPath),

  // Shell
  showInFolder: (filePath: string) =>
    ipcRenderer.invoke('shell:show-item', filePath),

  listEditors: (): Promise<Array<{ id: string; label: string }>> => ipcRenderer.invoke('editors:list'),
  estimateScope: (rootPath: string, ignored: string[], included?: string[]): Promise<ScopeEstimate | null> =>
    ipcRenderer.invoke('fs:estimate-scope', rootPath, ignored, included),
  skipReasons: (rootPath: string, dirPath: string): Promise<Record<string, string>> =>
    ipcRenderer.invoke('fs:skip-reasons', rootPath, dirPath),
  onScopeProgress: (callback: (rootPath: string, progress: ScopeProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, rootPath: string, progress: ScopeProgress) => callback(rootPath, progress)
    ipcRenderer.on('fs:scope-progress', listener)
    return () => { ipcRenderer.removeListener('fs:scope-progress', listener) }
  },

  openFile: (filePath: string): Promise<{ ok: boolean; detail: string }> =>
    ipcRenderer.invoke('shell:open-file', filePath),
  openCheckout: (projectId: string, rootId: string, how: 'reveal' | 'editor', repository?: string): Promise<{ ok: boolean; detail: string }> =>
    ipcRenderer.invoke('checkout:open', projectId, rootId, how, repository),

  // App info
  getAppInfo: (): Promise<{ version: string; dataDir: string; platform: string; mcpPath: string; archdApiUrl: string; archdWsUrl: string; isPackaged: boolean }> =>
    ipcRenderer.invoke('app:info'),

  // How an agent connects to this install (stdio server entry, not a URL)
  getAgentConnection: (): Promise<AgentConnection> =>
    ipcRenderer.invoke('agent:connection'),

  // Which agents are on this machine
  listAgentHosts: (projectRoot?: string): Promise<AgentHostInfo[]> =>
    ipcRenderer.invoke('agent:hosts', projectRoot),
  requiredAgentToolSetup: (hostId: string, projectRoot?: string): Promise<AgentToolSetup | undefined> =>
    ipcRenderer.invoke('agent:required-tool-setup', hostId, projectRoot),

  listDeliveryHosts: (): Promise<DeliveryHost[]> => ipcRenderer.invoke('agent:delivery-hosts'),
  locateAgentExecutable: (hostId: string): Promise<AgentOverrideResult> => ipcRenderer.invoke('agent:locate-executable', hostId),
  clearAgentExecutableOverride: (hostId: string): Promise<AgentOverrideResult> => ipcRenderer.invoke('agent:clear-executable', hostId),
  mappingBrief: (): Promise<string> => ipcRenderer.invoke('agent:mapping-brief'),
  agentModels: (hostId: string): Promise<ModelOption[]> => ipcRenderer.invoke('agent:models', hostId),
  agentPreferences: {
    get: (): Promise<AgentPreferences | null> => ipcRenderer.invoke('agent:preferences'),
    set: (patch: PreferencesPatch): Promise<AgentPreferences | null> => ipcRenderer.invoke('agent:set-preferences', patch),
    onChanged: (callback: (preferences: AgentPreferences) => void) => {
      const handler = (_event: unknown, preferences: AgentPreferences) => callback(preferences)
      ipcRenderer.on('agent:preferences-changed', handler)
      return () => { ipcRenderer.removeListener('agent:preferences-changed', handler) }
    },
  },
  refreshAgentModels: (hostId: string): Promise<ModelOption[]> => ipcRenderer.invoke('agent:refresh-models', hostId),
  /** The installed and newest version of each CLI Ambio runs; `check` asks again now. */
  agentVersions: (check?: boolean): Promise<AgentVersion[]> => ipcRenderer.invoke('agent:versions', check),
  updateAgent: (hostId: string): Promise<AgentVersion> => ipcRenderer.invoke('agent:update', hostId),
  onAgentVersionsChanged: (callback: (versions: AgentVersion[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, versions: AgentVersion[]) => callback(versions)
    ipcRenderer.on('agent:versions-changed', listener)
    return () => { ipcRenderer.removeListener('agent:versions-changed', listener) }
  },
  onAgentModelsChanged: (callback: (hostId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, hostId: string) => callback(hostId)
    ipcRenderer.on('agent:models-changed', handler)
    return () => { ipcRenderer.removeListener('agent:models-changed', handler) }
  },
  deliverWorkOrder: (request: DeliveryRequest): Promise<DeliveryResult> => ipcRenderer.invoke('agent:deliver', request),
  listDeliveryRuns: (workspaceId: string): Promise<DeliveryRun[]> => ipcRenderer.invoke('agent:delivery-runs', workspaceId),
  resumeState: (workspaceId?: string): Promise<ResumeState> => ipcRenderer.invoke('resume:state', workspaceId),
  remote: {
    status: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:status'),
    setEnabled: (enabled: boolean): Promise<RemoteStatus> => ipcRenderer.invoke('remote:set-enabled', enabled),
    setKeepAwakeWhilePluggedIn: (enabled: boolean): Promise<RemoteStatus> => ipcRenderer.invoke('remote:set-keep-awake', enabled),
    connect: (way: RemoteWay, url?: string): Promise<RemoteStatus> => ipcRenderer.invoke('remote:connect', way, url),
    signIn: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-sign-in'),
    signOut: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-sign-out'),
    cancelSignIn: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-cancel'),
    refreshAccount: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-refresh'),
    buyPro: (interval: 'monthly' | 'yearly'): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-buy-pro', interval),
    managePro: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-manage-pro'),
    deleteAccount: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-delete'),
    addSignIn: (provider: 'apple' | 'google' | 'github'): Promise<RemoteStatus> => ipcRenderer.invoke('remote:account-add-sign-in', provider),
    pair: (projects?: string[], ceiling?: EffectiveCapability): Promise<RemotePairing> => ipcRenderer.invoke('remote:pair', projects, ceiling),
    revoke: (deviceId: string): Promise<RemoteStatus> => ipcRenderer.invoke('remote:revoke', deviceId),
    setGrants: (deviceId: string, change: RemoteGrantChange): Promise<RemoteStatus> => ipcRenderer.invoke('remote:set-grants', deviceId, change),
    onChanged: (callback: () => void) => {
      const listener = () => callback()
      ipcRenderer.on('remote:changed', listener)
      return () => ipcRenderer.removeListener('remote:changed', listener)
    },
  },
  setResumeEnabled: (enabled: boolean): Promise<void> => ipcRenderer.invoke('resume:set-enabled', enabled),
  resumeNow: (id: string): Promise<void> => ipcRenderer.invoke('resume:now', id),
  cancelResume: (id: string): Promise<void> => ipcRenderer.invoke('resume:cancel', id),
  onResumeChanged: (callback: (state: ResumeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: ResumeState) => callback(state)
    ipcRenderer.on('resume:changed', listener)
    return () => { ipcRenderer.removeListener('resume:changed', listener) }
  },
  listTeams: (): Promise<AgentTeam[]> => ipcRenderer.invoke('teams:list'),
  saveTeam: (team: AgentTeam, memberAccess?: DeliveryRequest['teamAccess']): Promise<AgentTeam> => ipcRenderer.invoke('teams:save', team, memberAccess),
  removeTeam: (id: string): Promise<void> => ipcRenderer.invoke('teams:remove', id),
  onTeamsChanged: (callback: (teams: AgentTeam[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, teams: AgentTeam[]) => callback(teams)
    ipcRenderer.on('teams:changed', listener)
    return () => { ipcRenderer.removeListener('teams:changed', listener) }
  },
  teamSessions: (workspaceId: string): Promise<TeamSession[]> => ipcRenderer.invoke('team-sessions:list', workspaceId),
  onTeamSessionsChanged: (callback: (change: { workspaceId: string; sessions: TeamSession[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: { workspaceId: string; sessions: TeamSession[] }) => callback(change)
    ipcRenderer.on('team-sessions:changed', listener)
    return () => { ipcRenderer.removeListener('team-sessions:changed', listener) }
  },
  /** Which session started which (src/shared/agentSessions.ts). */
  sessionLinks: (workspaceId: string): Promise<SessionLink[]> => ipcRenderer.invoke('session-links:list', workspaceId),
  onSessionLinksChanged: (callback: (change: { workspaceId: string; links: SessionLink[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: { workspaceId: string; links: SessionLink[] }) => callback(change)
    ipcRenderer.on('session-links:changed', listener)
    return () => { ipcRenderer.removeListener('session-links:changed', listener) }
  },
  /** What waits on the person in any project (src/shared/projectNews.ts), and news of it and of turns that ended. */
  projectNews: (): Promise<import('../src/shared/projectNews').ProjectNewsItem[]> => ipcRenderer.invoke('project-news:waiting'),
  onProjectNews: (callback: (news: import('../src/shared/projectNews').ProjectNews) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, news: import('../src/shared/projectNews').ProjectNews) => callback(news)
    ipcRenderer.on('project-news:changed', listener)
    return () => { ipcRenderer.removeListener('project-news:changed', listener) }
  },
  /** Questions agents pinned and carry on from (src/shared/agentQuestions.ts). A blank answer leaves it to the agent. */
  agentQuestions: (workspaceId: string): Promise<PinnedQuestion[]> => ipcRenderer.invoke('agent-questions:list', workspaceId),
  answerAgentQuestion: (workspaceId: string, id: string, answer: string): Promise<void> => ipcRenderer.invoke('agent-questions:answer', workspaceId, id, answer),
  onAgentQuestionsChanged: (callback: (change: { workspaceId: string; questions: PinnedQuestion[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: { workspaceId: string; questions: PinnedQuestion[] }) => callback(change)
    ipcRenderer.on('agent-questions:changed', listener)
    return () => { ipcRenderer.removeListener('agent-questions:changed', listener) }
  },
  cancelTeamTask: (sessionId: string, taskId: string): Promise<unknown> => ipcRenderer.invoke('team-task:cancel', sessionId, taskId),
  sendTeamTask: (sessionId: string, taskId: string, message: string): Promise<unknown> => ipcRenderer.invoke('team-task:send', sessionId, taskId, message),
  stopDeliveryRun: (workspaceId: string, key: string): Promise<void> => ipcRenderer.invoke('agent:delivery-stop', workspaceId, key),
  steerDeliveryRun: (workspaceId: string, key: string, text: string): Promise<void> => ipcRenderer.invoke('agent:delivery-steer', workspaceId, key, text),
  stopBackgroundTask: (workspaceId: string, key: string, taskId: string): Promise<void> => ipcRenderer.invoke('agent:task-stop', workspaceId, key, taskId),
  backgroundTaskOutput: (workspaceId: string, key: string, taskId: string): Promise<string> => ipcRenderer.invoke('agent:task-output', workspaceId, key, taskId),
  continueMapping: (workspaceId: string, key: string): Promise<void> => ipcRenderer.invoke('agent:mapping-continue', workspaceId, key),
  listDeliveryEvents: (workspaceId: string, key: string, after = 0): Promise<DeliveryEvent[]> => ipcRenderer.invoke('agent:delivery-events', workspaceId, key, after),
  onDeliveryUpdated: (callback: (update: { workspaceId: string; key: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: { workspaceId: string; key: string }) => callback(update)
    ipcRenderer.on('agent:delivery-updated', listener)
    return () => ipcRenderer.removeListener('agent:delivery-updated', listener)
  },

  // Install Ambio into one agent - server entry and slash command
  installAgent: (hostId: string, projectRoot?: string): Promise<AgentInstallResult> =>
    ipcRenderer.invoke('agent:install', hostId, projectRoot),

  locateAgentHost: (hostId: string): Promise<AgentOverrideResult> =>
    ipcRenderer.invoke('agent:locate', hostId),
  clearAgentHostOverride: (hostId: string): Promise<AgentOverrideResult> =>
    ipcRenderer.invoke('agent:clear-override', hostId),
  testAgentConnection: (hostId: string, projectRoot?: string): Promise<ConnectionTestResult> =>
    ipcRenderer.invoke('agent:test', hostId, projectRoot),

  // Platform & window controls
  platform: process.platform as 'darwin' | 'win32' | 'linux',
  minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
  maximize: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
  close: (): Promise<void> => ipcRenderer.invoke('window:close'),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  setTitleBarHeight: (height: number): Promise<void> =>
    ipcRenderer.invoke('window:set-title-bar-height', height),
  setTitleBarDimmed: (dimmed: boolean): Promise<void> =>
    ipcRenderer.invoke('window:set-title-bar-dimmed', dimmed),
  onMaximizedChange: (callback: (maximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, max: boolean) => callback(max)
    ipcRenderer.on('window:maximized-change', handler)
    return () => {
      ipcRenderer.removeListener('window:maximized-change', handler)
    }
  },

  // Listen for messages from archd (forwarded by main process)
  restartArchd: (): Promise<void> => ipcRenderer.invoke('archd:restart'),

  uninstallAgent: (hostId: string, projectRoot?: string): Promise<AgentInstallResult> =>
    ipcRenderer.invoke('agent:uninstall', hostId, projectRoot),
  onAgentConfigurationChanged: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('agent:configuration-changed', handler)
    return () => { ipcRenderer.removeListener('agent:configuration-changed', handler) }
  },
  uninstallAllAgents: (projectRoot?: string): Promise<AgentInstallResult> =>
    ipcRenderer.invoke('agent:uninstall-all', projectRoot),

  // Updates from GitHub Releases.
  getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:get-status'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('update:install'),
  checkForUpdates: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('update:check'),

  // Ambio tools: MCP servers added once for every agent.
  listToolServers: (): Promise<ToolServerList> => ipcRenderer.invoke('tools:list'),
  saveToolServer: (scopes: ToolServerScope[], name: string, config: ToolServerConfig, previous?: { scopes: ToolServerScope[]; name: string }): Promise<{ statuses: ToolServerStatus[]; agents: string[] }> =>
    ipcRenderer.invoke('tools:save', scopes, name, config, previous),
  removeToolServer: (scopes: ToolServerScope[], name: string): Promise<void> => ipcRenderer.invoke('tools:remove', scopes, name),
  restartToolServer: (scopes: ToolServerScope[], name: string): Promise<void> => ipcRenderer.invoke('tools:restart', scopes, name),
  onToolServersChanged: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('tools:changed', handler)
    return () => { ipcRenderer.removeListener('tools:changed', handler) }
  },

  // Settings
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: Partial<AppSettings>): Promise<AppSettings> => ipcRenderer.invoke('settings:set', patch),
  onSettingsChanged: (callback: (settings: AppSettings) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, settings: AppSettings) => callback(settings)
    ipcRenderer.on('settings:changed', handler)
    return () => { ipcRenderer.removeListener('settings:changed', handler) }
  },

  clearRecentProjects: (): Promise<void> => ipcRenderer.invoke('project:clear-recent'),
  onOpenRecent: (callback: (projectId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, projectId: string) => callback(projectId)
    ipcRenderer.on('menu:open-recent', handler)
    return () => { ipcRenderer.removeListener('menu:open-recent', handler) }
  },
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  /** Puts a picture, given as PNG, on the clipboard. */
  copyImage: (png: Uint8Array): Promise<void> => ipcRenderer.invoke('clipboard:write-image', png),
  // Pastes into whatever has focus, as the keyboard shortcut would; the
  // clipboard's contents never pass through the renderer.
  pasteIntoFocus: (): Promise<void> => ipcRenderer.invoke('clipboard:paste'),

  // Opening from outside: `ambio .`, dock drops, links, dropped folders.
  takeOpenRequest: (): Promise<EditorOpenRequest[]> => ipcRenderer.invoke('app:take-open-request'),
  onOpenRequest: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('app:open-request', handler)
    return () => { ipcRenderer.removeListener('app:open-request', handler) }
  },
  openEditorFiles: (): Promise<void> => ipcRenderer.invoke('editor:open-dialog'),
  openDroppedFiles: (files: File[]): Promise<void> => ipcRenderer.invoke('editor:open-dropped', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  listEditorDirectory: (workspaceId: string, directory: string): Promise<EditorDirectoryEntry[]> => ipcRenderer.invoke('editor:list', workspaceId, directory),
  readEditorFile: (workspaceId: string, file: EditorFile): Promise<FileSource> => ipcRenderer.invoke('editor:read', workspaceId, file),
  memory: {
    list: (workspaceId: string, conversationId?: string): Promise<MemoryView> => ipcRenderer.invoke('memory:list', workspaceId, conversationId),
    note: (workspaceId: string, clientId: string, id: string): Promise<MemoryNoteText | null> => ipcRenderer.invoke('memory:note', workspaceId, clientId, id),
    create: (workspaceId: string, clientId: string, title: string, text: string): Promise<MemoryNoteText> => ipcRenderer.invoke('memory:create', workspaceId, clientId, title, text),
    save: (workspaceId: string, clientId: string, id: string, title: string, text: string, hash: string): Promise<MemorySaveResult> => ipcRenderer.invoke('memory:save', workspaceId, clientId, id, title, text, hash),
    remove: (workspaceId: string, clientId: string, id: string): Promise<{ restore: string }> => ipcRenderer.invoke('memory:delete', workspaceId, clientId, id),
    restore: (token: string): Promise<void> => ipcRenderer.invoke('memory:restore', token),
    undo: (workspaceId: string, run: string, id: string): Promise<void> => ipcRenderer.invoke('memory:undo', workspaceId, run, id),
    openFile: (workspaceId: string, id: string): Promise<EditorFile> => ipcRenderer.invoke('memory:open-file', workspaceId, id),
  },
  saveEditorFile: (workspaceId: string, file: EditorFile, content: string, hash: string): Promise<SaveSourceResult> => ipcRenderer.invoke('editor:save', workspaceId, file, content, hash),
  /** The filesystem path of a dropped File (Electron no longer puts it on File). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  saveAttachment: (workspaceId: string, input: { kind: 'text'; text: string } | { kind: 'image'; bytes: Uint8Array; type: string; name?: string }): Promise<Attachment> =>
    ipcRenderer.invoke('attachments:save', workspaceId, input),
  describeAttachments: (paths: string[]): Promise<Attachment[]> => ipcRenderer.invoke('attachments:describe', paths),
  pickAttachments: (kind: 'files' | 'folder'): Promise<Attachment[]> => ipcRenderer.invoke('attachments:pick', kind),
  openAttachment: (path: string): Promise<void> => ipcRenderer.invoke('attachments:open', path),
  openLinkedFile: (path: string): Promise<boolean> => ipcRenderer.invoke('linked-file:open', path),
  revealLinkedFile: (path: string): Promise<boolean> => ipcRenderer.invoke('linked-file:reveal', path),
  previewAttachment: (path: string): Promise<string> => ipcRenderer.invoke('attachments:preview', path),
  listAgentCommands: (workspaceId: string, hostId: string, scope?: AgentCommandScope): Promise<AgentCommand[]> => ipcRenderer.invoke('agent:commands', workspaceId, hostId, scope),
  onAgentCommandsChanged: (callback: (scope: { workspaceId: string; hostId: string; threadId: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, scope: Parameters<typeof callback>[0]) => callback(scope)
    ipcRenderer.on('agent:commands-updated', handler)
    return () => { ipcRenderer.removeListener('agent:commands-updated', handler) }
  },
  listAgentUsage: (hostId?: string): Promise<ClientUsage[]> => ipcRenderer.invoke('agent:usage', hostId),
  installCli: (): Promise<{ ok: boolean; path?: string; manual?: string; detail: string }> => ipcRenderer.invoke('cli:install'),
  desktopIntegration: (enabled?: boolean): Promise<DesktopIntegrationStatus> => ipcRenderer.invoke('app:desktop-integration', enabled),
  takeWhatsNew: (): Promise<{ version: string; notes: string } | null> => ipcRenderer.invoke('app:take-whats-new'),
  whatsNew: (): Promise<{ version: string; notes: string } | null> => ipcRenderer.invoke('app:whats-new'),
  clearAllData: (): Promise<boolean> => ipcRenderer.invoke('app:clear-all-data'),
  /** A system notification (if the setting allows); clicking it brings Ambio forward. */
  notify: (notice: { title: string; body: string; tag: string; workspaceId?: string; threadId?: string }): Promise<boolean> => ipcRenderer.invoke('app:notify', notice),

  confirmConversation: (ticket: string) => ipcRenderer.send('app:conversation-opened', ticket),
  onOpenConversation: (callback: (target: import('../src/shared/remote/explorer').DesktopTarget) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, target: import('../src/shared/remote/explorer').DesktopTarget) => callback(target)
    ipcRenderer.on('app:open-conversation', handler)
    return () => ipcRenderer.removeListener('app:open-conversation', handler)
  },
  /** The `screen` tool's calls, which this window answers. */
  onAgentScreen: (callback: (request: import('../src/shared/agentScreen').ScreenRequest) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, request: import('../src/shared/agentScreen').ScreenRequest) => callback(request)
    ipcRenderer.on('agent-screen:request', handler)
    return () => { ipcRenderer.removeListener('agent-screen:request', handler) }
  },
  answerAgentScreen: (ticket: string, reply: import('../src/shared/agentScreen').ScreenReply) => ipcRenderer.send('agent-screen:reply', ticket, reply),
  // Menus and commands
  setMenuState: (state: { projectOpen: boolean }): Promise<void> => ipcRenderer.invoke('menu:state', state),
  runMenuRole: (role: SystemRole): Promise<void> => ipcRenderer.invoke('menu:role', role),
  onTextFieldMenu: (callback: (menu: NativeTextFieldMenu) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, menu: NativeTextFieldMenu) => callback(menu)
    ipcRenderer.on('text-menu:open', handler)
    return () => { ipcRenderer.removeListener('text-menu:open', handler) }
  },
  applySpelling: (id: number, suggestion?: string): Promise<void> => ipcRenderer.invoke('text-menu:spelling', id, suggestion),
  developerMenuEnabled: (): Promise<boolean> => ipcRenderer.invoke('menu:developer'),
  onMenuCommand: (callback: (id: CommandId) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: CommandId) => callback(id)
    ipcRenderer.on('menu:command', handler)
    return () => { ipcRenderer.removeListener('menu:command', handler) }
  },
  zoom: (action: 'in' | 'out' | 'reset'): Promise<number> => ipcRenderer.invoke('window:zoom', action),
  toggleFullScreen: (): Promise<void> => ipcRenderer.invoke('window:toggle-fullscreen'),
  openHelp: (topic: 'docs' | 'privacy' | 'license' | 'releases' | 'source' | 'feedback'): Promise<void> => ipcRenderer.invoke('help:open', topic),
  thirdPartyNotices: (): Promise<string> => ipcRenderer.invoke('app:third-party-notices'),
  getAppPaths: (): Promise<{ config: string; data: string; logs: string }> => ipcRenderer.invoke('app:paths'),
  openAppPath: (which: 'config' | 'data' | 'logs'): Promise<string> => ipcRenderer.invoke('shell:open-path', which),
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => callback(status)
    ipcRenderer.on('update:status', handler)
    return () => { ipcRenderer.removeListener('update:status', handler) }
  },

  // Diagnostics: always user-initiated, never sent automatically.
  copyDiagnostics: (): Promise<string> => ipcRenderer.invoke('diagnostics:copy'),
  openLogsFolder: (): Promise<string> => ipcRenderer.invoke('diagnostics:open-logs'),
  reportBug: (): Promise<void> => ipcRenderer.invoke('diagnostics:report-bug'),

  // archd's ports: read once at startup, then pushed when they change.
  archdPortsSync: (): { api: number; ws: number; runtime: number } => ipcRenderer.sendSync('archd:ports-sync'),
  waitForArchdPorts: (): Promise<{ api: number; ws: number; runtime: number } | null> => ipcRenderer.invoke('archd:ports-ready'),
  onArchdPorts: (callback: (ports: { api: number; ws: number; runtime: number }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ports: { api: number; ws: number; runtime: number }) => callback(ports)
    ipcRenderer.on('archd:ports', handler)
    return () => { ipcRenderer.removeListener('archd:ports', handler) }
  },

  /** archd restarts, recovery, and giving up. Returns an unsubscribe. */
  onArchdStatus: (callback: (status: ArchdStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: ArchdStatus) => callback(status)
    ipcRenderer.on('archd:status', handler)
    return () => { ipcRenderer.removeListener('archd:status', handler) }
  },

  onArchdMessage: (callback: (msg: WsMessage) => void) => {
    ipcRenderer.on('archd:message', (_event, msg) => callback(msg))
  },

  removeArchdListener: (callback: (msg: WsMessage) => void) => {
    ipcRenderer.removeListener('archd:message', (_event: Electron.IpcRendererEvent, msg: WsMessage) => callback(msg))
  },
})

export interface AgentHostInfo {
  id: string
  label: string
  familyId: string
  familyLabel: string
  modality: 'cli' | 'vscode' | 'desktop' | 'editor'
  modalityLabel: string
  /** Other surfaces covered by this same configuration file. */
  sharedSurfaces: { id: string; label: string }[]
  /** Whether this agent looks installed on this machine. */
  detected: boolean
  /** Shared app routes use the installer's existing configuration and host identity. */
  connectionHostId?: string
  detectionEvidence?: string[]
  detectionError?: string
  /** Whether any user or project configuration contains an Ambio MCP entry. */
  configured: boolean
  configuredPaths: string[]
  inheritedPaths?: string[]
  unreadablePaths: string[]
  /** Entries that are there and will not start Ambio. */
  problems?: Array<{ path: string; kind: 'disabled' | 'malformed' | 'missing' | 'absent'; detail: string }>
  workflowInstalled: boolean
  workflowPath: string | null
  configPath: string
  /** Set when the user pointed Ambio at this file themselves. */
  configOverride: string | null
  command: string | null
  triggerKind: 'slash command' | 'skill command' | 'instruction' | 'chat prompt'
  promptText?: string
  restartAction: string
  restartDetail: string
}

export interface AgentOverrideResult {
  ok: boolean
  detail: string
  path?: string
}

export interface AgentInstallResult {
  ok: boolean
  detail: string
  paths: string[]
}

export interface AgentConnection {
  command: string
  args: string[]
  /** False when this install has no MCP entry point on disk. */
  available: boolean
  path: string
  /** A ready-to-paste `mcpServers` entry for this machine. */
  config: string
}

export interface ScopeEstimate {
  sourceFiles: number
  documents: number
  /** Source files under each folder, by absolute path. */
  folders: Record<string, number>
  truncated: boolean
  largest: Array<{ path: string; name: string; sourceFiles: number }>
  /** Folders and files setup's defaults left out below the tree, when asked to apply them. */
  skippedFolders: string[]
  skippedFiles: string[]
  /** Source files archd skips for their generator's header. */
  generatedFiles: number
}

export type UpdateCheckResult = 'up-to-date' | 'available' | 'unavailable' | 'failed'

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'available'; version: string; manual: boolean }
  | { state: 'ready'; version: string }

export type ArchdStatus =
  | { state: 'restarting'; attempt: number }
  | { state: 'running' }
  | { state: 'failed'; reason: string; detail: string }

// Type declaration for the renderer
declare global {
  interface Window {
    ambio: {
      terminal: TerminalBridge
      browser: BrowserBridge
      agentSignIn: {
        status(hostId: AgentSignInHost): Promise<AgentSignInState>
        start(hostId: AgentSignInHost, method?: 'device-code'): Promise<AgentSignInState>
        submitCode(hostId: AgentSignInHost, code: string): Promise<void>
        cancel(hostId: AgentSignInHost): Promise<void>
        signOut(hostId: AgentSignInHost): Promise<void>
        onChanged(callback: (state: AgentSignInState) => void): () => void
      }
      getChatGPTState: () => Promise<ChatGPTState>
      signInChatGPT: (id?: string) => Promise<ChatGPTState>
      cancelChatGPTSignIn: () => Promise<void>
      selectChatGPTProfile: (id: string) => Promise<ChatGPTState>
      signOutChatGPT: () => Promise<{ state: ChatGPTState; detail: string }>
      listChatGPTModels: () => Promise<ChatGPTModel[]>
      selectChatGPTModel: (slug: string) => Promise<ChatGPTState>
      manageChatGPTUsage: () => Promise<void>
      chatProviders: () => Promise<ChatProvider[]>
      dictation: DictationBridge
      saveChatProvider: (input: ChatProviderInput) => Promise<ChatProvider>
      testChatProvider: (input: ChatProviderInput) => Promise<ChatConnectionTest>
      removeChatProvider: (id: string) => Promise<void>
      /** Review Changes: agent turns, commits and uncommitted work in the Floor's checkout. */
      changeHistory: (workspaceId: string) => Promise<HistoryList>
      /** An agent turn started or ended in this project. */
      onChangeHistory: (callback: (workspaceId: string) => void) => () => void
      changeHistoryFiles: (workspaceId: string, source: HistorySource) => Promise<ChangedFile[]>
      changeHistoryVersions: (workspaceId: string, source: HistorySource, path: string, previousPath?: string) => Promise<HistoryFileVersions>
      /** What agents named this project's conversations, by conversation id. */
      conversationTitles: (workspaceId: string) => Promise<Record<string, string>>
      personTitles: (workspaceId: string) => Promise<Record<string, string>>
      renameConversation: (workspaceId: string, conversationId: string, title: string) => Promise<void>
      /** An agent named one of this project's conversations. */
      onConversationTitles: (callback: (workspaceId: string) => void) => () => void
      deleteChat: (id: string) => Promise<void>
      chatConversations: (workspaceId: string, mappingAttemptId?: string) => Promise<ChatConversation[]>
      createChat: (workspaceId: string, providerId: string, model?: string, mappingAttemptId?: string) => Promise<ChatConversation>
      chatSnapshot: (id: string) => Promise<ChatSnapshot>
      onAgentFileStep: (callback: (step: AgentFileStep) => void) => () => void
      cachedChat: (id: string) => Promise<ChatSnapshot>
      /** Conversations that match, one hit each, best first. */
      searchConversations: (workspaceIds: string[], query: string, limit?: number) => Promise<import('../src/shared/conversationSearch').ConversationHit[]>
      /** A deleted conversation (an Ambio chat is `chat:<id>`) leaves search too. */
      forgetConversation: (conversationId: string) => Promise<void>
      sendChat: (input: ChatSendInput) => Promise<void>
      listChatCommands: (workspaceId: string) => Promise<AgentCommand[]>
      stopChat: (id: string) => Promise<void>
      approveChat: (id: string, requestId: string, allow: boolean) => Promise<void>
      answerChat: (id: string, requestId: string, answers: string[][] | null) => Promise<void>
      openProjectDialog: () => Promise<ProjectConfig | null>
      cloneProject: (remoteUrl: string, parentDir: string, onProgress: (progress: CloneProgress) => void) => Promise<ProjectConfig>
      openProject: (config: ProjectConfig) => Promise<ProjectConfig>
      chooseDirectory: (purpose?: 'clone') => Promise<string | null>
      createProject: (parentDir: string, name: string) => Promise<ProjectConfig>
      listRecentProjects: () => Promise<ProjectConfig[]>
      getRecentProject: (id: string) => Promise<ProjectConfig | null>
      removeProject: (projectId: string) => Promise<void>
      relocateProject: (projectId: string) => Promise<ProjectConfig | null>
      listTrash: () => Promise<TrashedProject[]>
      restoreTrash: (trashId: string) => Promise<ProjectConfig>
      purgeTrash: (trashId: string) => Promise<void>
      listBackups: (projectId: string) => Promise<MapBackup[]>
      restoreBackup: (projectId: string, name: string) => Promise<boolean>
      exportMap: (projectId: string) => Promise<string | null>
      importMap: () => Promise<ProjectConfig | null>
      openTutorial: (fresh?: boolean) => Promise<{ project: ProjectConfig; installed: boolean }>
      setProjectHidden: (projectId: string, hidden: boolean) => Promise<ProjectConfig>
      updateProject: (projectId: string, patch: Partial<Pick<ProjectConfig, 'name' | 'ignoredPaths' | 'sourceBoundariesReviewedAt'>>) => Promise<ProjectConfig>
      getResumeProjectId: () => Promise<string | null>
      setResumeProjectId: (projectId: string | null) => Promise<void>
      completeProjectLifecycle: (projectId: string, milestone: 'agentSetupCompletedAt' | 'reviewCompletedAt') => Promise<ProjectConfig>
      sendMutationIntent: (intent: unknown) => void
      saveNodePosition: (id: string, x: number, y: number, projectId: string) => void
      listDir: (dirPath: string) => Promise<Array<{ name: string; isDirectory: boolean; path: string }>>
      showInFolder: (filePath: string) => void
      openFile: (filePath: string) => Promise<{ ok: boolean; detail: string }>
      openCheckout: (projectId: string, rootId: string, how: 'reveal' | 'editor', repository?: string) => Promise<{ ok: boolean; detail: string }>
      listEditors: () => Promise<Array<{ id: string; label: string }>>
      estimateScope: (rootPath: string, ignored: string[], included?: string[]) => Promise<ScopeEstimate | null>
      skipReasons: (rootPath: string, dirPath: string) => Promise<Record<string, string>>
      onScopeProgress: (callback: (rootPath: string, progress: ScopeProgress) => void) => () => void
      getAppInfo: () => Promise<{ version: string; dataDir: string; platform: string; mcpPath: string; archdApiUrl: string; archdWsUrl: string; isPackaged: boolean }>
      getAgentConnection: () => Promise<AgentConnection>
      listAgentHosts: (projectRoot?: string) => Promise<AgentHostInfo[]>
      requiredAgentToolSetup: (hostId: string, projectRoot?: string) => Promise<AgentToolSetup | undefined>
      listDeliveryHosts: () => Promise<DeliveryHost[]>
      locateAgentExecutable: (hostId: string) => Promise<AgentOverrideResult>
      clearAgentExecutableOverride: (hostId: string) => Promise<AgentOverrideResult>
      mappingBrief: () => Promise<string>
      agentModels: (hostId: string) => Promise<ModelOption[]>
      agentPreferences: {
        get: () => Promise<AgentPreferences | null>
        set: (patch: PreferencesPatch) => Promise<AgentPreferences | null>
        onChanged: (callback: (preferences: AgentPreferences) => void) => () => void
      }
      refreshAgentModels: (hostId: string) => Promise<ModelOption[]>
      agentVersions: (check?: boolean) => Promise<AgentVersion[]>
      updateAgent: (hostId: string) => Promise<AgentVersion>
      onAgentVersionsChanged: (callback: (versions: AgentVersion[]) => void) => () => void
      onAgentModelsChanged: (callback: (hostId: string) => void) => () => void
      deliverWorkOrder: (request: DeliveryRequest) => Promise<DeliveryResult>
      listDeliveryRuns: (workspaceId: string) => Promise<DeliveryRun[]>
      resumeState: (workspaceId?: string) => Promise<ResumeState>
      remote: {
        status: () => Promise<RemoteStatus>
        setEnabled: (enabled: boolean) => Promise<RemoteStatus>
        setKeepAwakeWhilePluggedIn: (enabled: boolean) => Promise<RemoteStatus>
        /** Chooses how phones reach this computer and turns remote access on; `url` is for a relay of one's own. */
        connect: (way: RemoteWay, url?: string) => Promise<RemoteStatus>
        /** Ambio account: only Ambio's hosted relay needs it. Signs in through the browser. */
        signIn: () => Promise<RemoteStatus>
        signOut: () => Promise<RemoteStatus>
        cancelSignIn: () => Promise<RemoteStatus>
        refreshAccount: () => Promise<RemoteStatus>
        buyPro: (interval: 'monthly' | 'yearly') => Promise<RemoteStatus>
        managePro: () => Promise<RemoteStatus>
        deleteAccount: () => Promise<RemoteStatus>
        addSignIn: (provider: 'apple' | 'google' | 'github') => Promise<RemoteStatus>
        pair: (projects?: string[], ceiling?: EffectiveCapability) => Promise<RemotePairing>
        revoke: (deviceId: string) => Promise<RemoteStatus>
        setGrants: (deviceId: string, change: RemoteGrantChange) => Promise<RemoteStatus>
        onChanged: (callback: () => void) => () => void
      }
      setResumeEnabled: (enabled: boolean) => Promise<void>
      resumeNow: (id: string) => Promise<void>
      cancelResume: (id: string) => Promise<void>
      onResumeChanged: (callback: (state: ResumeState) => void) => () => void
      listTeams: () => Promise<AgentTeam[]>
      saveTeam: (team: AgentTeam, memberAccess?: DeliveryRequest['teamAccess']) => Promise<AgentTeam>
      removeTeam: (id: string) => Promise<void>
      onTeamsChanged: (callback: (teams: AgentTeam[]) => void) => () => void
      teamSessions: (workspaceId: string) => Promise<TeamSession[]>
      onTeamSessionsChanged: (callback: (change: { workspaceId: string; sessions: TeamSession[] }) => void) => () => void
      projectNews: () => Promise<import('../src/shared/projectNews').ProjectNewsItem[]>
      onProjectNews: (callback: (news: import('../src/shared/projectNews').ProjectNews) => void) => () => void
      sessionLinks: (workspaceId: string) => Promise<SessionLink[]>
      agentQuestions: (workspaceId: string) => Promise<PinnedQuestion[]>
      answerAgentQuestion: (workspaceId: string, id: string, answer: string) => Promise<void>
      onAgentQuestionsChanged: (callback: (change: { workspaceId: string; questions: PinnedQuestion[] }) => void) => () => void
      onSessionLinksChanged: (callback: (change: { workspaceId: string; links: SessionLink[] }) => void) => () => void
      cancelTeamTask: (sessionId: string, taskId: string) => Promise<unknown>
      sendTeamTask: (sessionId: string, taskId: string, message: string) => Promise<unknown>
      stopDeliveryRun: (workspaceId: string, key: string) => Promise<void>
      steerDeliveryRun: (workspaceId: string, key: string, text: string) => Promise<void>
      stopBackgroundTask: (workspaceId: string, key: string, taskId: string) => Promise<void>
      backgroundTaskOutput: (workspaceId: string, key: string, taskId: string) => Promise<string>
      continueMapping: (workspaceId: string, key: string) => Promise<void>
      listDeliveryEvents: (workspaceId: string, key: string, after?: number) => Promise<DeliveryEvent[]>
      onDeliveryUpdated: (callback: (update: { workspaceId: string; key: string }) => void) => () => void
      installAgent: (hostId: string, projectRoot?: string) => Promise<AgentInstallResult>
      locateAgentHost: (hostId: string) => Promise<AgentOverrideResult>
      clearAgentHostOverride: (hostId: string) => Promise<AgentOverrideResult>
      testAgentConnection: (hostId: string, projectRoot?: string) => Promise<ConnectionTestResult>
      platform: 'darwin' | 'win32' | 'linux'
      minimize: () => Promise<void>
      maximize: () => Promise<void>
      close: () => Promise<void>
      isMaximized: () => Promise<boolean>
      setTitleBarHeight: (height: number) => Promise<void>
      setTitleBarDimmed: (dimmed: boolean) => Promise<void>
      onMaximizedChange: (callback: (maximized: boolean) => void) => () => void
      onArchdStatus: (callback: (status: ArchdStatus) => void) => () => void
      archdPortsSync: () => { api: number; ws: number; runtime: number }
      waitForArchdPorts: () => Promise<{ api: number; ws: number; runtime: number } | null>
      onArchdPorts: (callback: (ports: { api: number; ws: number; runtime: number }) => void) => () => void
      restartArchd: () => Promise<void>
      uninstallAgent: (hostId: string, projectRoot?: string) => Promise<AgentInstallResult>
      onAgentConfigurationChanged: (callback: () => void) => () => void
      uninstallAllAgents: (projectRoot?: string) => Promise<AgentInstallResult>
      getUpdateStatus: () => Promise<UpdateStatus>
      installUpdate: () => Promise<void>
      checkForUpdates: () => Promise<UpdateCheckResult>
      listToolServers: () => Promise<ToolServerList>
      saveToolServer: (scopes: ToolServerScope[], name: string, config: ToolServerConfig, previous?: { scopes: ToolServerScope[]; name: string }) => Promise<{ statuses: ToolServerStatus[]; agents: string[] }>
      removeToolServer: (scopes: ToolServerScope[], name: string) => Promise<void>
      restartToolServer: (scopes: ToolServerScope[], name: string) => Promise<void>
      onToolServersChanged: (callback: () => void) => () => void
      getSettings: () => Promise<AppSettings>
      setSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
      onSettingsChanged: (callback: (settings: AppSettings) => void) => () => void
      clearRecentProjects: () => Promise<void>
      onOpenRecent: (callback: (projectId: string) => void) => () => void
      copyText: (text: string) => Promise<void>
      copyImage: (png: Uint8Array) => Promise<void>
      pasteIntoFocus: () => Promise<void>
      takeOpenRequest: () => Promise<EditorOpenRequest[]>
      onOpenRequest: (callback: () => void) => () => void
      openEditorFiles: () => Promise<void>
      openDroppedFiles: (files: File[]) => Promise<void>
      listEditorDirectory: (workspaceId: string, directory: string) => Promise<EditorDirectoryEntry[]>
      readEditorFile: (workspaceId: string, file: EditorFile) => Promise<FileSource>
      memory: {
        list: (workspaceId: string, conversationId?: string) => Promise<MemoryView>
        note: (workspaceId: string, clientId: string, id: string) => Promise<MemoryNoteText | null>
        create: (workspaceId: string, clientId: string, title: string, text: string) => Promise<MemoryNoteText>
        save: (workspaceId: string, clientId: string, id: string, title: string, text: string, hash: string) => Promise<MemorySaveResult>
        remove: (workspaceId: string, clientId: string, id: string) => Promise<{ restore: string }>
        restore: (token: string) => Promise<void>
        undo: (workspaceId: string, run: string, id: string) => Promise<void>
        openFile: (workspaceId: string, id: string) => Promise<EditorFile>
      }
      saveEditorFile: (workspaceId: string, file: EditorFile, content: string, hash: string) => Promise<SaveSourceResult>
      pathForFile: (file: File) => string
      saveAttachment: (workspaceId: string, input: { kind: 'text'; text: string } | { kind: 'image'; bytes: Uint8Array; type: string; name?: string }) => Promise<Attachment>
      describeAttachments: (paths: string[]) => Promise<Attachment[]>
      pickAttachments: (kind: 'files' | 'folder') => Promise<Attachment[]>
      openAttachment: (path: string) => Promise<void>
      /** Opens a file an agent linked in its own app, or shows it in its folder when opening it could run it. False when it is gone. */
      openLinkedFile: (path: string) => Promise<boolean>
      revealLinkedFile: (path: string) => Promise<boolean>
      previewAttachment: (path: string) => Promise<string>
      listAgentCommands: (workspaceId: string, hostId: string, scope?: AgentCommandScope) => Promise<AgentCommand[]>
      onAgentCommandsChanged: (callback: (scope: { workspaceId: string; hostId: string; threadId: string }) => void) => () => void
      listAgentUsage: (hostId?: string) => Promise<ClientUsage[]>
      installCli: () => Promise<{ ok: boolean; path?: string; manual?: string; detail: string }>
      desktopIntegration: (enabled?: boolean) => Promise<DesktopIntegrationStatus>
      takeWhatsNew: () => Promise<{ version: string; notes: string } | null>
      whatsNew: () => Promise<{ version: string; notes: string } | null>
      clearAllData: () => Promise<boolean>
      notify: (notice: { title: string; body: string; tag: string; workspaceId?: string; threadId?: string }) => Promise<boolean>
      setMenuState: (state: { projectOpen: boolean }) => Promise<void>
      runMenuRole: (role: SystemRole) => Promise<void>
      onTextFieldMenu: (callback: (menu: NativeTextFieldMenu) => void) => () => void
      applySpelling: (id: number, suggestion?: string) => Promise<void>
      developerMenuEnabled: () => Promise<boolean>
      confirmConversation: (ticket: string) => void
      onOpenConversation: (callback: (target: import('../src/shared/remote/explorer').DesktopTarget) => void) => () => void
      onAgentScreen: (callback: (request: import('../src/shared/agentScreen').ScreenRequest) => void) => () => void
      answerAgentScreen: (ticket: string, reply: import('../src/shared/agentScreen').ScreenReply) => void
      onMenuCommand: (callback: (id: CommandId) => void) => () => void
      zoom: (action: 'in' | 'out' | 'reset') => Promise<number>
      toggleFullScreen: () => Promise<void>
      openHelp: (topic: 'docs' | 'privacy' | 'license' | 'releases' | 'source' | 'feedback') => Promise<void>
      thirdPartyNotices: () => Promise<string>
      getAppPaths: () => Promise<{ config: string; data: string; logs: string }>
      openAppPath: (which: 'config' | 'data' | 'logs') => Promise<string>
      onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void
      copyDiagnostics: () => Promise<string>
      openLogsFolder: () => Promise<string>
      reportBug: () => Promise<void>
      onArchdMessage: (callback: (msg: WsMessage) => void) => void
      removeArchdListener: (callback: (msg: WsMessage) => void) => void
    }
  }
}
