import { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, session, clipboard, ClipboardItem, screen, crashReporter, Notification, safeStorage, net, systemPreferences, nativeTheme, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { Dictation } from './dictation'
import { AgentSignIn } from './agentSignIn'
import { ResumeScheduler } from './resumeScheduler'
import { TeamEngine, TeamEndpoint, type EndedTurn } from './agentTeams'
import { AgentSessions, cardAllows, type SessionCaller, type SessionClient } from './agentSessions'
import { AgentScreen } from './agentScreen'
import type { ScreenReply } from '../src/shared/agentScreen'
import { AgentQuestions } from './agentQuestions'
import { requestTitle } from '../src/shared/agentSessions'
import { nowDoing } from '../src/shared/agentActivity'
import { AMBIO_CHAT_CLIENT, delegationOf, taskPending, teamClientIds, teamClients, teamLead, type TeamMember, type TeamSession, type AgentTeam } from '../src/shared/agentTeams'
import { RESUME_MESSAGE, type ResumeEntry } from '../src/shared/agentResume'
import { clientMemories, codexMemoryRefused, createNote, grokMemoryRefused, deleteNote, instructionFiles, readInstructionFile, readNote, restoreNote, saveInstructionFile, saveNote } from './clientMemory'
import { memoryClientName, type MemoryView } from '../src/shared/memory'
import { taskRunning, taskWakeNote } from '../src/shared/backgroundTasks'
import { deskConversationId, isChatConversation, remoteTasks, type ConversationTeam } from '../src/shared/remote/changes'
import { chatTodoTurns, currentTodos } from '../src/shared/agentTodos'
import { randomUUID as resumeId } from 'node:crypto'
import { codexSignIn } from './codexSignIn'
import { ClaudeSignIn } from './claudeSignIn'
import { CopilotSignIn } from './copilotSignIn'
import { GrokSignIn } from './grokSignIn'
import { isAgentSignInHost, type AgentSignInHost } from '../src/shared/agentSignIn'
import { ChatGPTAuth } from './chatgptAuth'
import { CHATGPT_USAGE_URL } from '../src/shared/chatgpt'
import { brandImage } from './branding'
import { inSight, presenceSources } from './windowPresence'
import { Terminals } from './terminals'
import { BrowserTabs } from './browserTabs'
import { BrowserData } from './browserData'
import { BrowserAgent } from './browserAgent'
import { detectTerminalProfiles } from './terminalProfiles'
import type { TerminalStart } from '../src/shared/terminal'
import { isLocalUrl, type BrowserBounds } from '../src/shared/browser'
import { AgentVersions, findNpm } from './agentVersions'
import { listModels, validModel, codexAvailableAccess, codexAccessPending } from './agentModels'
import { antigravityChoice } from './antigravityTransport'
import { AntigravityCatalog } from './antigravityCatalog'
import { AntigravitySignIn } from './antigravitySignIn'
import type { AgentSignInPhase } from '../src/shared/agentSignIn'
import { AgentChat } from './agentChat'
import { ChatProviders } from './chatProviders'
import { ChatProviderProxy } from './chatProviderProxy'
import { chatProviderUsable, chatRouteModel, chatRouteModelParts, chatRouteModels, type ChatProviderInput, type ChatSendInput } from '../src/shared/agentChat'
import { readWindowState, restorableBounds, writeWindowState } from './windowState'
import { initUpdates } from './updates'
import { chooseEditor, detectEditors, isInside, opensAsDocument, safeForSystemOpen } from './fileAccess'
import { ScopeScanner } from './scopeScanner'
import type { ScopeProgress } from './scopeDefaults'
import { cloneCodebase } from './projectClone'
import { listFolders, parentFolder, projectFolder } from './projectFolders'
import { parseAmbioUrl, parseLaunchRequests, resolvePathLaunch, type LaunchRequest } from './launchRequests'
import { containsEditorPath, EditorFiles } from './editorFiles'
import type { EditorFile, EditorOpenRequest } from '../src/shared/editorFiles'
import { installCliLauncher } from './cliLauncher'
import { appImageDesktopIntegration } from './desktopIntegration'
import { changelogSection, shouldShowWhatsNew } from './whatsNew'
import { applyApplicationMenu, runMenuRole, type MenuState } from './appMenu'
import { clampZoom, normalizeSettings, patchSettings, UI_ZOOM_STEP, type AppSettings } from '../src/shared/appSettings'
import { windowAppearance } from '../src/shared/windowAppearance'
import type { SystemRole, NativeTextFieldMenu } from '../src/shared/appMenu'
import { createLogs, formatDiagnostics, installProcessLogging, isBrokenPipeError, timestamped } from './logging'
import { readDaemonToken, mappingAttemptState } from './daemonAuth'
import { startRemoteHost } from './remoteHost'
import type { HostRuntime } from '../host/hostRuntime'
import { parsePreferencesPatch, type AgentPreferences } from '../src/shared/remote/preferences'
import { openTutorialProject, TUTORIAL_PROJECT_ID } from './tutorialProject'
import { dirname, isAbsolute, join, normalize, relative } from 'path'
import { spawn, ChildProcess } from 'child_process'
import os from 'os'
import fs from 'fs'
import type { ProjectConfig, WsMessage } from '../src/shared/types'
import { completeSourceBoundaries, mergePersistedProjectConfig } from '../src/shared/projectLifecycle'
import { packagedLaunch, temporaryPlace, type AppPlace } from './agentLaunch'
import { buildHosts, configuredLaunch, detectHosts, inspectHostConfiguration, installToolsEntry, needsMigration, refreshAgentGuidance, refreshAmbioEntry } from './agentInstallers'
import { ToolsGateway } from './toolsGateway'
import { TOOLS_SERVER_NAME, type ToolServerConfig, type ToolServerScope } from '../src/shared/toolServers'
import { CHAT_DELIVERY, CLI_CLIENTS, currentClientId, RUN_NEEDS_INSTALL, SHARED_APP_CLIENTS, accessAtMost, installerHostId, isAgentAccess, toolSetupOf, type AgentToolSetup } from '../src/shared/agentDelivery'
import { attachmentsDirectory, describePaths, imagePreview, messageAttachments, saveAttachment } from './attachments'
import { mediaResponse } from './mediaProtocol'
import { BrowserPages } from './browserPages'
import { LOCAL_PAGE_SCHEME } from '../src/shared/browser'
import { LOCAL_MEDIA_SCHEME } from '../src/shared/agentMessageFormat'
import { listAgentCommands } from './agentCommands'
import { clientUsage } from './agentUsage'
import type { ClientUsage } from '../src/shared/agentUsage'
import { commandCall, commandConnection, commandInput, nativeMaintenance, validCommandCall, type AgentCommand, type AgentCommandScope } from '../src/shared/agentCommands'
import { discoverAppClients } from './agentClientDiscovery'
import { readExecutableOverrides, setExecutableOverride, clearExecutableOverride } from './agentExecutableOverrides'
import { removeLegacyServer, uninstallAll, uninstallHostEverywhere } from './agentUninstall'
import { resolveNodeCommand } from './platformPaths'
import { readOverrides, setOverride, clearOverride } from './agentOverrides'
import { configurationChecks, probeMcpServer, type ConnectionTestResult } from './agentConnectionTest'
import { DeliveryRunner, deliveryTargets, deliveryPlan, checkDeliveryMessage, type ConversationTitle } from './agentDelivery'
import { ChangeHistory } from './changeHistory'
import { ConversationTitles } from './conversationTitles'
import { TurnSessions } from './turnSessions'
import type { HistorySource } from '../src/shared/changeHistory'
import { agentDriver, mcpEnvironment, toolsServer } from './agentDrivers'
import { directTurnPrompt, turnAnswer, type TurnRequest } from './directTurn'
import { carriesClash, type MapClash } from '../src/shared/mapClash'
import type { AgentAccess, DeliveryEvent, DeliveryRequest, DeliveryRun, MappingBinding, ModelOption } from '../src/shared/agentDelivery'
import {
  createProjectId,
  exportManifest,
  findProjectByRoot,
  importedProjectConfig,
  listTrash,
  sameProjectRoot,
  migrateIndexedProjectLifecycle,
  purgeExpiredTrash,
  restoreTrash,
  trashEntryPath,
  writeTrashMeta,
  refreshProjectDiskState,
  relocateProjectConfig,
  readResumeProjectId,
  readRecentProjectDiskState,
  removeProjectData,
  writeResumeProjectId,
} from './projectRegistry'
import { removeTree } from './removeTree'

// electron-vite injects ELECTRON_RENDERER_URL in dev. The name matters: this
// used to read VITE_DEV_SERVER_URL, which is vite-plugin-electron's variable
// and one electron-vite never sets - so IS_DEV was always false and `npm run
// dev` silently served the last `npm run build` output from disk instead of
// the dev server. A stale out/renderer therefore rendered an arbitrarily old
// UI, and hot reload never worked at all.
const DEV_SERVER_URL = process.env.ELECTRON_RENDERER_URL
const IS_DEV = !!DEV_SERVER_URL
const IS_E2E = process.env.AMBIO_E2E === '1'
const IS_E2E_HOME = process.env.AMBIO_E2E_HOME === '1'  // route straight to the launcher for capture
const IS_E2E_EDITOR_OPEN = IS_E2E && process.env.AMBIO_E2E_OPEN_PATHS === '1'
const CONFIG_DIR = join(os.homedir(), '.ambio')
// The app was called Axiom until 2026-10: move its folder over once, before
// anything reads projects or settings (archd renames the map files inside).
try {
  const legacyDir = join(os.homedir(), '.axiom')
  if (!fs.existsSync(CONFIG_DIR) && fs.existsSync(legacyDir)) fs.renameSync(legacyDir, CONFIG_DIR)
} catch { /* left in place; the app starts with an empty project list */ }
const PROJECTS_FILE = join(CONFIG_DIR, 'projects.json')
const SETTINGS_FILE = join(CONFIG_DIR, 'settings.json')
const DATA_DIR = join(os.homedir(), '.ambio', 'data')
const LOG_DIR = join(CONFIG_DIR, 'logs')
// What agents named their conversations; the person's own names live in the renderer.
const conversationTitles = new ConversationTitles(join(CONFIG_DIR, 'conversation-titles'))
const deliveryRunner = new DeliveryRunner(join(CONFIG_DIR, 'delivery'), undefined, undefined, sendAgentFileStep, nameConversation,
  hostId => agentSignIn?.accountRejected(hostId), sendDeliveryUpdated)
let agentChat: AgentChat | undefined
/** Waits while an agent's program is being replaced by an update. */
let agentSettled: (hostId: string) => Promise<void> = async () => {}
/** Continues conversations by themselves when their usage resets (AGENT_TEAMS_PLAN §6.3). */
let resumeScheduler: ResumeScheduler | undefined
/** Teams: a lead that hands work to its agents (docs/AGENT_TEAMS_PLAN.md). */
let teamEngine: TeamEngine | undefined
let teamEndpoint: TeamEndpoint | undefined
let teamEndpointUrl = ''
let agentSessions: AgentSessions | undefined
/** Set by the team engine: resumes a team's lead or task its own way; undefined leaves it to the conversation. */
let teamResume: ((entry: ResumeEntry) => Promise<void> | undefined) | undefined
let agentSignIn: AgentSignIn | undefined
/** The host core: conversations a phone can follow and drive (docs/REMOTE_AND_MOBILE_PLAN.md). */
let hostRuntime: HostRuntime | undefined
let agentUsageFor: ((hostId?: string) => Promise<ClientUsage[]>) | undefined
let agentCommandsFor: ((workspaceId: string, hostId: string, scope?: AgentCommandScope) => Promise<AgentCommand[]>) | undefined
let hostStartup: Promise<void> | undefined
deliveryRunner.changed = (workspaceId, key) => hostRuntime?.engine.runChanged(workspaceId, key)
deliveryRunner.onCompacted = run => { if (run.threadId) teamEngine?.compacted(run.workspaceId, run.threadId) }
const WINDOW_STATE_FILE = join(CONFIG_DIR, 'window-state.json')
// Where "Report a Bug" leads. Update alongside the repository if it moves.
const ISSUES_URL = 'https://github.com/maxwmeadow/Ambio/issues/new'
// archd prefers these ports and falls back to free ones if another program
// holds them (-auto-ports). The ports actually in use come from daemon.json.
interface ArchdPorts { api: number; ws: number; runtime: number }
const PREFERRED_PORTS: ArchdPorts = { api: 7743, ws: 7744, runtime: 7745 }
let archdPorts: ArchdPorts = { ...PREFERRED_PORTS }
let archdPortsConfirmed = false
let archdStartup: Promise<void> | undefined
let archdPortPublication: Promise<void> | undefined

function setArchdPorts(next: ArchdPorts): void {
  archdPortsConfirmed = true
  if (next.api === archdPorts.api && next.ws === archdPorts.ws && next.runtime === archdPorts.runtime) return
  archdPorts = next
  console.log(`[main] archd ports: api ${next.api}, ws ${next.ws}, runtime ${next.runtime}`)
  mainWindow?.webContents.send('archd:ports', archdPorts)
}

// Everything the main process says also lands in ~/.ambio/logs, so a user
// who hits a problem has something to look at, or to attach to a report.
const logs = createLogs(LOG_DIR)

// Crashes are kept on this machine (Electron minidumps) and counted in
// diagnostics. Nothing is uploaded: an opt-in upload needs a destination
// Ambio does not have yet (see WORK.md).
crashReporter.start({ uploadToServer: false })
installProcessLogging(logs.main)

let mainWindow: BrowserWindow | null = null
/** Setup's folder scans, in a worker (scopeWorker.ts, built beside this file). */
const scopeScanner = new ScopeScanner(join(__dirname, 'scopeWorker.js'))
const dictation = new Dictation(app.isPackaged ? join(process.resourcesPath, 'dictation') : join(__dirname, '../dictation'))

function isMainRenderer(contents: Electron.WebContents | null, url: string | undefined, isMainFrame: boolean): boolean {
  if (contents !== mainWindow?.webContents || !isMainFrame || !url) return false
  const page = new URL(url)
  page.search = ''
  page.hash = ''
  return DEV_SERVER_URL
    ? page.origin === new URL(DEV_SERVER_URL).origin
    : page.href === pathToFileURL(join(__dirname, '../renderer/index.html')).href
}
let spellingMenuId = 0
let spellingMenu: { id: number; word: string; suggestions: string[] } | undefined
function sendAgentFileStep(step: import('../src/shared/agentFileActivity').AgentFileStep): void {
  const contents = mainWindow?.webContents
  if (contents && !contents.isDestroyed()) contents.send('agent:file-step', step)
  // A finished step's files are counted from the disk, so the numbers are right whatever changed them.
  const written = step.phase === 'running' || step.counts ? [] : step.work?.files.filter(file => file.operation === 'write') ?? []
  if (written.length && step.threadId && !step.mapping) void countTurnChanges?.(step.workspaceId, step.threadId, written).then(counts => {
    if (counts) sendAgentFileStep({ ...step, phase: undefined, work: undefined, targets: [], counts })
  })
}
/** Set once Review Changes keeps the turns to count against. */
let countTurnChanges: ChangeHistory['counts'] | undefined
function sendDeliveryUpdated(workspaceId: string, key: string): void {
  const contents = mainWindow?.webContents
  if (contents && !contents.isDestroyed()) contents.send('agent:delivery-updated', { workspaceId, key })
}
/**
 * Keeps the name the person gave a conversation, from the desktop or a phone,
 * and tells the window and the host, so every client shows it.
 */
function renameConversation(workspaceId: string, conversationId: string, title: string): void {
  if (!conversationTitles.rename(workspaceId, conversationId, title)) return
  hostRuntime?.retitle(workspaceId, conversationId)
  const contents = mainWindow?.webContents
  if (!contents || contents.isDestroyed()) return
  contents.send('agent:conversation-titles', workspaceId)
  contents.send('history:changed', workspaceId)
}
/** What a conversation is called: the person's name for it, a team task's title, or the agent's. */
const conversationTitle = (workspaceId: string, conversationId: string): string | undefined =>
  conversationTitles.people(workspaceId)[conversationId]
    ?? (teamEngine?.ofThread(workspaceId, conversationId) ?? teamEngine?.ofThread(workspaceId, `chat:${conversationId}`))?.task?.title
    ?? conversationTitles.get(workspaceId, conversationId)
/** Keeps a name an agent gave its conversation, and tells the window when one changes. */
function nameConversation({ workspaceId, threadId, title, source }: ConversationTitle): void {
  if (!conversationTitles.set(workspaceId, threadId, title, source)) return
  const contents = mainWindow?.webContents
  if (!contents || contents.isDestroyed()) return
  contents.send('agent:conversation-titles', workspaceId)
  contents.send('history:changed', workspaceId)
}
const terminals = new Terminals()
const browserData = new BrowserData(join(CONFIG_DIR, 'browser.json'))
const browserPages = new BrowserPages()
const browserTabs = new BrowserTabs(() => mainWindow, url => openExternalIfWeb(url), browserData, () => app.getPath('downloads'), join(__dirname, '../preload/browserPage.js'), browserPages, () => {
  const ports = [archdPorts.api, archdPorts.ws, archdPorts.runtime]
  if (DEV_SERVER_URL) ports.push(Number(new URL(DEV_SERVER_URL).port))
  return ports
})
// Agents reach the panel through the browser MCP tool. The workbench adopts an
// agent's tab and brings it on screen; with no project open it refuses.
const agentTabWaits = new Map<string, (shown: boolean) => void>()
const browserAgent = new BrowserAgent({
  tabs: browserTabs,
  access: () => readAppSettings().agentBrowser,
  confirm: async (message, detail, allow) => {
    const options = { type: 'question' as const, buttons: [allow, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, message, detail }
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
    return response === 0
  },
  screenshots: join(CONFIG_DIR, 'browser-screenshots'),
  discoveryFile: join(CONFIG_DIR, 'browser-endpoint.json'),
  pageAddress: file => browserPages.address(file),
  reveal: (id, agent) => new Promise(resolve => {
    const contents = mainWindow?.webContents
    if (!contents || contents.isDestroyed()) { resolve(false); return }
    const timer = setTimeout(() => finish(false), 5000)
    const finish = (shown: boolean) => {
      clearTimeout(timer)
      if (agentTabWaits.get(id) === finish) agentTabWaits.delete(id)
      if (shown) browserTabs.page(id)?.report()
      resolve(shown)
    }
    agentTabWaits.get(id)?.(false)
    agentTabWaits.set(id, finish)
    contents.send('browser:agent-tab', { id, agent })
  }),
})
let terminalGeneration = 0
let archdProcess: ChildProcess | null = null
let tray: Tray | null = null
// Set once the app is really leaving, so archd exiting then is expected.
let quitting = false
// The project the window has open, re-registered with archd after a restart
// so its file watchers come back without the user doing anything.
let activeProject: ProjectConfig | null = null
const archdRestarts: number[] = []
const ARCHD_RESTART_LIMIT = 5
const ARCHD_RESTART_WINDOW_MS = 60_000
let archdRecentStderr: string[] = []

// ─── Load/save recent projects ─────────────────────────────────────────────

function loadRecentProjects(): ProjectConfig[] {
  try {
    const data = fs.readFileSync(PROJECTS_FILE, 'utf8')
    const stored = JSON.parse(data) as ProjectConfig[]
    const migrated = stored.map(project => migrateIndexedProjectLifecycle(project, DATA_DIR))
    if (migrated.some((project, index) => project !== stored[index])) {
      try { saveRecentProjects(migrated) } catch { /* still return the readable registry */ }
    }
    return migrated
  } catch {
    return []
  }
}

function saveRecentProjects(projects: ProjectConfig[]): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const temp = `${PROJECTS_FILE}.tmp`
  fs.writeFileSync(temp, JSON.stringify(projects, null, 2))
  fs.renameSync(temp, PROJECTS_FILE)
  hostRuntime?.projectsChanged()
  // File → Open Recent mirrors the registry.
  if (app.isReady()) refreshApplicationMenu()
}

function userProjects(): ProjectConfig[] {
  return loadRecentProjects().filter(project => project.id !== TUTORIAL_PROJECT_ID)
}

function recentForMenu(): Array<{ id: string; name: string; rootPath: string }> {
  return userProjects()
    .filter(project => !project.hiddenFromRecents)
    .sort((left, right) => (right.openedAt ?? 0) - (left.openedAt ?? 0))
    .slice(0, 10)
    .map(project => ({ id: project.id, name: project.name, rootPath: project.rootPath }))
}

function refreshApplicationMenu(): void {
  const recent = recentForMenu()
  applyApplicationMenu(() => mainWindow, menuState, recent)
  // Recent projects where the OS keeps them: the dock menu on macOS, the
  // jump list on Windows (whose entries relaunch Ambio with the folder).
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setMenu(Menu.buildFromTemplate(recent.slice(0, 8).map(project => ({
      label: project.name,
      click: () => { handleLaunchRequests([{ kind: 'project', projectId: project.id }]) },
    }))))
  }
  if (process.platform === 'win32' && app.isPackaged) {
    try {
      app.setJumpList(recent.length === 0 ? null : [{
        type: 'custom',
        name: 'Recent Projects',
        items: recent.slice(0, 8).map(project => ({
          type: 'task' as const,
          title: project.name,
          description: project.rootPath,
          program: process.execPath,
          args: `"${project.rootPath}"`,
          iconPath: process.execPath,
          iconIndex: 0,
        })),
      }])
    } catch (error) {
      console.warn('[main] could not update the jump list:', error)
    }
  }
}

function upsertRecentProject(config: ProjectConfig): void {
  const projects = loadRecentProjects()
  const idx = projects.findIndex(p => p.id === config.id)
  if (idx >= 0) projects[idx] = mergePersistedProjectConfig(projects[idx], config)
  else projects.unshift(config)
  // No cap: every project is local, and dropping one from this registry used
  // to orphan its index in DATA_DIR with no way back to it. How many appear
  // as "recent" is the launcher's decision, not the registry's.
  saveRecentProjects(projects)
}

function updateRegistryProject(projectId: string, update: (project: ProjectConfig) => ProjectConfig): ProjectConfig {
  const projects = loadRecentProjects()
  const index = projects.findIndex(project => project.id === projectId)
  if (index < 0) throw new Error('Project is missing from the project registry.')
  projects[index] = update(projects[index])
  saveRecentProjects(projects)
  return projects[index]
}

// Turn a user-typed project name into a safe folder name: drop path-invalid
// characters, collapse whitespace to hyphens, and trim stray separators.
function sanitizeProjectName(name: string): string {
  return (name ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
}

function projectRoots(): string[] {
  return loadRecentProjects().map(project => project.rootPath)
}

/** Local pages (dev servers, previews) open in the workbench's Browser panel; other web pages in the default browser. */
function openLink(url: string): void {
  const contents = mainWindow?.webContents
  if (isLocalUrl(url) && contents && !contents.isDestroyed()) contents.send('browser:open-request', url)
  else openExternalIfWeb(url)
}

// Only web pages leave for the browser; file:, javascript:, custom schemes
// and anything else a document might link to are ignored.
function openExternalIfWeb(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(parsed.href).catch(() => {})
  } catch { /* not a URL */ }
}

/** A new empty folder that an agent (or the person) builds into, registered as a project. */
function createProject(parentDir: string, name: string): ProjectConfig {
  const safe = sanitizeProjectName(name)
  if (!safe) throw new Error('Project name is empty or contains only invalid characters.')
  if (!parentDir) throw new Error('No location was chosen for the project.')
  const rootPath = join(parentDir, safe)
  if (fs.existsSync(rootPath) && fs.readdirSync(rootPath).length > 0) {
    throw new Error(`A non-empty folder named "${safe}" already exists here.`)
  }
  fs.mkdirSync(rootPath, { recursive: true })
  const config: ProjectConfig = completeSourceBoundaries({
    id: createProjectId(),
    name: safe,
    rootPath,
    creationSource: 'new-project',
    rootIsEmpty: true,
    ignoredPaths: [],
    languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 },
    openedAt: Date.now(),
  }, [])
  upsertRecentProject(config)
  return config
}

/** The project for a folder chosen by the user, registering it if new. */
function registerFolder(rootPath: string): ProjectConfig {
  const existing = findProjectByRoot(loadRecentProjects(), rootPath)
  const id = existing?.id ?? createProjectId()
  const freshConfig: ProjectConfig = {
    id,
    name: existing?.name ?? rootPath.split(/[/\\]/).pop() ?? 'Project',
    rootPath,
    creationSource: 'open-codebase',
    rootIsEmpty: fs.readdirSync(rootPath).length === 0,
    ignoredPaths: [],
    languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 },
    openedAt: Date.now(),
  }
  let config = mergePersistedProjectConfig(existing, freshConfig)
  // An empty codebase has no source scope to choose, but it still follows the
  // Open Codebase journey because the launcher action is authoritative.
  if (config.rootIsEmpty) {
    config = completeSourceBoundaries(config, [])
  }
  upsertRecentProject(config)
  return config
}

// ─── Opening from outside the app ───────────────────────────────────────────
//
// `ambio .`, a folder dropped on the window or dock icon, the dock menu, the
// Windows jump list and ambio:// links all arrive here. A path inside a known
// project opens that project; a new folder is added like File → Open Folder.

const editorFiles = new EditorFiles()
const pendingOpen: EditorOpenRequest[] = []
let launchQueue = Promise.resolve()

function linuxDesktopIntegration(action?: 'enable' | 'disable' | 'refresh') {
  return appImageDesktopIntegration({
    executable: process.platform === 'linux' && app.isPackaged ? process.env.APPIMAGE : undefined,
    home: os.homedir(), dataHome: process.env.XDG_DATA_HOME,
    icon: join(process.resourcesPath, 'branding', 'icon.png'),
  }, action)
}

async function resolveLaunchRequest(request: LaunchRequest): Promise<EditorOpenRequest | null> {
  const projects = loadRecentProjects()
  if (request.kind === 'project') {
    const project = projects.find(entry => entry.id === request.projectId)
    return project ? { project } : null
  }
  let path: string
  let stat: fs.Stats
  try {
    path = await fs.promises.realpath(request.path)
    stat = await fs.promises.stat(path)
  } catch { return null }
  if (!stat.isDirectory() && !stat.isFile()) return null

  // Check active project containment first for files so nested registered
  // projects do not hijack tabs away from the open workspace.
  let owner: { project: ProjectConfig; root: string } | undefined
  if (stat.isFile() && activeProject?.rootPath) {
    if (containsEditorPath(activeProject.rootPath, request.path) || containsEditorPath(activeProject.rootPath, path)) {
      try {
        const root = await fs.promises.realpath(activeProject.rootPath)
        if (containsEditorPath(root, path)) owner = { project: activeProject, root }
      } catch { /* active project was moved or deleted */ }
    }
  }
  if (!owner) {
    for (const project of projects) {
      if (!project.rootPath) continue
      if (!containsEditorPath(project.rootPath, request.path) && !containsEditorPath(project.rootPath, path)) continue
      try {
        const root = await fs.promises.realpath(project.rootPath)
        if (!containsEditorPath(root, path)) continue
        if (!owner || root.length > owner.root.length) owner = { project, root }
      } catch { /* project was moved or deleted */ }
    }
  }
  const decision = resolvePathLaunch({
    kind: stat.isDirectory() ? 'directory' : 'file',
    ownerProjectId: owner?.project.id ?? null,
    activeProjectId: activeProject?.id ?? null,
    inWindow: request.inWindow,
  })
  if (request.fromLink && !owner && mainWindow) {
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['Open', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: stat.isDirectory() ? 'Open this folder in Ambio?' : 'Open this file in Ambio?',
      detail: path,
    })
    if (answer.response !== 0) return null
  }
  if (decision.mode === 'open-project') return { project: owner?.project ?? registerFolder(path) }
  if (decision.mode === 'project-file' && owner) {
    return { project: owner.project, file: { kind: 'project', path, relPath: relative(owner.root, path) } }
  }
  return { project: null, file: editorFiles.select(path) }
}

function handleLaunchRequests(requests: readonly LaunchRequest[]): void {
  if (!requests.length) return
  launchQueue = launchQueue.then(async () => {
    for (const request of requests) {
      const target = await resolveLaunchRequest(request)
      if (target) pendingOpen.push(target)
    }
    if (!pendingOpen.length) return
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    if (!IS_E2E) {
      if (mainWindow?.isMinimized()) mainWindow.restore()
      mainWindow?.show()
      mainWindow?.focus()
    }
    mainWindow?.webContents.send('app:open-request')
  }).catch(error => console.error('[main] could not open the launch target', error))
}

// ─── App settings ────────────────────────────────────────────────────────────

function readSettingsFile(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

function readAppSettings(): AppSettings {
  return normalizeSettings(readSettingsFile())
}

function writeAppSettings(patch: Partial<AppSettings>): AppSettings {
  const next = patchSettings(readAppSettings(), patch)
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  // settings.json also holds the resume marker; keep every key we don't own.
  const temp = `${SETTINGS_FILE}.tmp`
  fs.writeFileSync(temp, JSON.stringify({ ...readSettingsFile(), ...next }, null, 2))
  fs.renameSync(temp, SETTINGS_FILE)
  return next
}

// Chromium reads this switch once, at launch, so "always reduce motion"
// takes effect on the next start. The CSS already honours the OS setting.
if (readAppSettings().reduceMotion === 'always') {
  app.commandLine.appendSwitch('force-prefers-reduced-motion')
}

function writeSettingsKey(key: string, value: unknown): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const temp = `${SETTINGS_FILE}.tmp`
  fs.writeFileSync(temp, JSON.stringify({ ...readSettingsFile(), [key]: value }, null, 2))
  fs.renameSync(temp, SETTINGS_FILE)
}

function changelogPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'CHANGELOG.md') : join(__dirname, '..', '..', 'CHANGELOG.md')
}

function releaseNotes(version: string): string | null {
  try { return changelogSection(fs.readFileSync(changelogPath(), 'utf8'), version) } catch { return null }
}

// Decided once per launch: an update since the last run shows its notes.
let pendingWhatsNew: { version: string; notes: string } | null = null
function checkWhatsNew(): void {
  const current = app.getVersion()
  const raw = readSettingsFile().lastSeenVersion
  const lastSeen = typeof raw === 'string' ? raw : null
  if (shouldShowWhatsNew(current, lastSeen)) {
    const notes = releaseNotes(current)
    if (notes) pendingWhatsNew = { version: current, notes }
  }
  if (lastSeen !== current) {
    try { writeSettingsKey('lastSeenVersion', current) } catch { /* shown again next time */ }
  }
}

const menuState: MenuState = { projectOpen: false, developer: !app.isPackaged || readAppSettings().developerMenu }

// ─── archd daemon lifecycle ─────────────────────────────────────────────────

function archdBinaryPath(): string {
  if (app.isPackaged) {
    const ext = process.platform === 'win32' ? '.exe' : ''
    return join(process.resourcesPath, `archd${ext}`)
  }
  // Dev: binary lives at <project-root>/archd-go/archd[.exe]
  // __dirname = out/main/ so we go up two levels to reach the project root
  const ext = process.platform === 'win32' ? '.exe' : ''
  return join(__dirname, '..', '..', 'archd-go', 'archd' + ext)
}

function mcpServerPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp', 'ambio-mcp.mjs')
    : join(__dirname, '..', '..', 'mcp', 'ambio-mcp.ts')
}

/**
 * Use archd as the launcher so the MCP server can start the backend on demand.
 * Packaged installs run the bundle on Electron's Node. Development checkouts
 * use the developer's Node to run the TypeScript source.
 */
function mcpLaunchSpec(): { command: string; args: string[] } {
  const runtime = app.isPackaged ? process.execPath : resolveNodeCommand()
  return { command: archdBinaryPath(), args: ['mcp-run', runtime, mcpServerPath()] }
}

/** Where this copy of Ambio runs from, for commands other apps will keep. */
const appPlace = (): AppPlace => ({ packaged: app.isPackaged, platform: process.platform, execPath: process.execPath, resourcesPath: process.resourcesPath, env: process.env })
const LAUNCHER_DIR = join(os.homedir(), '.ambio', 'launcher')

/** The command written into another app's settings: it must work with Ambio closed. */
function clientLaunchSpec(): { command: string; args: string[] } {
  return app.isPackaged ? packagedLaunch(appPlace(), archdBinaryPath(), 'ambio-mcp.mjs', LAUNCHER_DIR) : mcpLaunchSpec()
}

/** Why Ambio cannot be added to another app right now, if it cannot. */
function clientLaunchProblem(): string | undefined {
  const mcpPath = mcpServerPath()
  return temporaryPlace(appPlace()) ?? (fs.existsSync(mcpPath) ? undefined : `This Ambio install has no MCP server at ${mcpPath}.`)
}

// ─── Ambio tools ─────────────────────────────────────────────────────────────
// The MCP servers a person adds in Settings, held once by the gateway here and
// offered to every agent through the `ambio-tools` entry beside `ambio`.

const toolsGateway = new ToolsGateway({
  configDir: CONFIG_DIR,
  onChange: () => mainWindow?.webContents.send('tools:changed'),
})

function toolsServerPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp', 'ambio-tools.mjs')
    : join(__dirname, '..', '..', 'mcp', 'ambio-tools.ts')
}

/** How an agent starts the Ambio tools bridge: the same way as Ambio's own server. */
function toolsLaunchSpec(): { command: string; args: string[] } {
  if (app.isPackaged) {
    return { command: archdBinaryPath(), args: ['mcp-run', process.execPath, toolsServerPath()] }
  }
  return { command: resolveNodeCommand(), args: [toolsServerPath()] }
}

/**
 * How an agent Ambio runs (or Ambio chat) launches Ambio tools. Always given
 * when this install has the bridge: a session can outlive the turn it started
 * in, and a server added later reaches it as a changed tool list. With no
 * servers the bridge offers no tools.
 */
function ambioToolsLaunch(): { command: string; args: string[] } | undefined {
  return fs.existsSync(toolsServerPath()) ? toolsLaunchSpec() : undefined
}

/**
 * Add the Ambio tools entry wherever Ambio is installed, once the person has
 * at least one server. Returns the agents that have it.
 */
function installAmbioTools(hosts = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR)), projectRoot?: string): string[] {
  if (toolsGateway.statuses().length === 0 || !fs.existsSync(toolsServerPath()) || clientLaunchProblem()) return []
  const launch = app.isPackaged ? packagedLaunch(appPlace(), archdBinaryPath(), 'ambio-tools.mjs', LAUNCHER_DIR) : toolsLaunchSpec()
  const reached: string[] = []
  for (const host of hosts) {
    try {
      installToolsEntry(host, launch.command, launch.args, projectRoot)
      if (inspectHostConfiguration(host, projectRoot).configured) reached.push(host.familyLabel)
    } catch (error) {
      console.warn(`[main] could not add Ambio tools to ${host.label}:`, error)
    }
  }
  return [...new Set(reached)]
}

function startArchd(): void {
  if (quitting || archdProcess) return
  archdPortsConfirmed = false

  const binary = archdBinaryPath()
  if (!fs.existsSync(binary)) {
    console.warn(`[main] archd binary not found at ${binary} - run: npm run build:archd`)
    return
  }

  fs.mkdirSync(DATA_DIR, { recursive: true })

  console.log('[main] spawning archd at:', binary)
  try {
    archdProcess = spawn(binary, [
      '-data', DATA_DIR,
      '-api-port', String(PREFERRED_PORTS.api),
      '-ws-port', String(PREFERRED_PORTS.ws),
      '-runtime-port', String(PREFERRED_PORTS.runtime),
      '-auto-ports',
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (error) {
    reportArchdLaunchError(binary, error)
    archdProcess = null
    return
  }

  archdRecentStderr = []
  archdProcess.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString()
    try {
      process.stderr.write('[archd] ' + text)
    } catch (error) {
      if (!isBrokenPipeError(error)) logs.main.write(timestamped('error', `[main] stderr write failed: ${String(error)}`))
    }
    const lines = text.split('\n').filter(Boolean)
    for (const line of lines) logs.archd.write(line)
    archdRecentStderr = [...archdRecentStderr, ...lines].slice(-40)
  })

  // Read newline-delimited JSON responses from archd stdout
  let buf = ''
  archdProcess.stdout?.on('data', (chunk: Buffer) => {
    buf += chunk.toString()
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const msg = JSON.parse(line)
        mainWindow?.webContents.send('archd:message', msg)
      } catch {
        console.error('[main] archd stdout parse error:', line)
      }
    }
  })

  archdProcess.on('error', (error) => {
    reportArchdLaunchError(binary, error)
    archdProcess = null
    archdPortsConfirmed = false
  })
  archdProcess.on('exit', (code, signal) => {
    console.log(`[main] archd exited with code ${code}${signal ? ` (${signal})` : ''}`)
    archdProcess = null
    archdPortsConfirmed = false
    if (quitting) return
    if (code !== 3) { handleArchdCrash(code); return }
    // Exit 3: another archd already holds this data folder. An agent can
    // start one headless in the moment between an old daemon stopping and
    // ours starting; that one is stopped and ours started again, a few times
    // at most. Anything else is used rather than treated as a crash. A
    // project opening meanwhile waits for this search (publishedArchdPorts).
    archdPortPublication = findRunningDaemon().then(async running => {
      if (quitting) return
      if (!running) { handleArchdCrash(code); return }
      if (running.headless && headlessTakeovers < 3) {
        headlessTakeovers++
        console.log(`[main] an agent's archd pid ${running.pid} took the data folder first; asking it to stop`)
        await stopRunningDaemon(running)
        startArchd()
        return
      }
      console.log(`[main] archd pid ${running.pid} already owns the data folder; attaching`)
      attachedDaemon = running
      setArchdPorts(running.ports)
      watchAttachedDaemon()
    })
  })

  console.log('[main] archd started, pid:', archdProcess.pid)
  archdPortPublication = adoptSpawnedPorts(archdProcess.pid)
}

// ─── Attaching to a daemon that is already running ─────────────────────────
//
// An agent can start archd headless while Ambio is closed (see daemonAuth.ts).
// When the app opens it asks that daemon to stop and runs its own, so the app
// always owns the daemon it works with; agents find the new one through
// daemon.json. A daemon from another Ambio version steps aside the same way.
// The app attaches only to a daemon another app process started.

interface RunningDaemon { pid: number; version: string; headless: boolean; ports: ArchdPorts }

let attachedDaemon: RunningDaemon | null = null
let headlessTakeovers = 0
let attachedWatch: ReturnType<typeof setInterval> | null = null

function readDaemonFile(): RunningDaemon | null {
  try {
    const info = JSON.parse(fs.readFileSync(join(DATA_DIR, 'daemon.json'), 'utf8')) as {
      pid?: unknown; version?: unknown; headless?: unknown; apiPort?: unknown; wsPort?: unknown; runtimePort?: unknown
    }
    const port = (value: unknown, fallback: number) => (typeof value === 'number' && value > 0 ? value : fallback)
    return typeof info.pid === 'number'
      ? {
        pid: info.pid,
        version: String(info.version ?? ''),
        headless: Boolean(info.headless),
        ports: {
          api: port(info.apiPort, PREFERRED_PORTS.api),
          ws: port(info.wsPort, PREFERRED_PORTS.ws),
          runtime: port(info.runtimePort, PREFERRED_PORTS.runtime),
        },
      }
      : null
  } catch { return null }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Ask a port which daemon answers there, as daemon.json would say. */
async function daemonAt(api: number): Promise<RunningDaemon | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${api}/api/daemon/info`, {
      headers: { Authorization: `Bearer ${readDaemonToken()}` },
      signal: AbortSignal.timeout(1500),
    })
    if (!response.ok) return null
    const info = await response.json() as { pid?: unknown; version?: unknown; headless?: unknown; apiPort?: unknown; wsPort?: unknown; runtimePort?: unknown }
    if (typeof info.pid !== 'number' || !processAlive(info.pid)) return null
    const port = (value: unknown, fallback: number) => (typeof value === 'number' && value > 0 ? value : fallback)
    return {
      pid: info.pid, version: String(info.version ?? ''), headless: Boolean(info.headless),
      ports: { api: port(info.apiPort, api), ws: port(info.wsPort, PREFERRED_PORTS.ws), runtime: port(info.runtimePort, PREFERRED_PORTS.runtime) },
    }
  } catch { return null }
}

/**
 * The daemon holding the data folder. Its daemon.json can be missing or name
 * a daemon that has gone (one that was killed, or a write that did not land);
 * archd writes it again within a couple of seconds, and meanwhile the daemon
 * usually answers on the default port.
 */
async function findRunningDaemon(timeoutMs = 6000): Promise<RunningDaemon | null> {
  const deadline = Date.now() + timeoutMs
  while (!quitting) {
    const published = readDaemonFile()
    if (published && processAlive(published.pid) && await daemonAnswers(published.ports)) return published
    const answering = await daemonAt(PREFERRED_PORTS.api)
    if (answering) return answering
    if (Date.now() >= deadline) return null
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return null
}

async function daemonAnswers(ports: ArchdPorts = archdPorts): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${ports.api}/api/daemon/info`, {
      headers: { Authorization: `Bearer ${readDaemonToken()}` },
      signal: AbortSignal.timeout(1500),
    })
    return response.ok
  } catch { return false }
}

async function startOrAttachArchd(): Promise<void> {
  const running = readDaemonFile()
  if (running && processAlive(running.pid) && await daemonAnswers(running.ports)) {
    if (running.version === app.getVersion() && !running.headless) {
      console.log(`[main] attaching to running archd pid ${running.pid}`)
      attachedDaemon = running
      setArchdPorts(running.ports)
      watchAttachedDaemon()
      return
    }
    console.log(running.headless
      ? `[main] an agent's archd pid ${running.pid} is running; asking it to stop`
      : `[main] archd ${running.version} is running; asking it to stop for ${app.getVersion()}`)
    await stopRunningDaemon(running)
  }
  startArchd()
}

/** Ask a daemon the app did not start to stop, and wait briefly for it to go. */
async function stopRunningDaemon(running: RunningDaemon): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${running.ports.api}/api/daemon/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${readDaemonToken()}` },
      signal: AbortSignal.timeout(2000),
    })
  } catch { /* it may already be going */ }
  const deadline = Date.now() + 5000
  while (processAlive(running.pid) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

// An attached daemon is not our child, so its exit is noticed by polling. If
// it goes away, start our own and bring the open project back.
function watchAttachedDaemon(): void {
  if (attachedWatch) clearInterval(attachedWatch)
  let misses = 0
  attachedWatch = setInterval(() => {
    void daemonAnswers().then(ok => {
      misses = ok ? 0 : misses + 1
      if (misses < 2 || quitting) return
      if (attachedWatch) clearInterval(attachedWatch)
      attachedWatch = null
      attachedDaemon = null
      console.warn('[main] attached archd stopped answering; starting our own')
      sendArchdStatus({ state: 'restarting', attempt: 1 })
      startArchd()
      void reattachActiveProject()
    })
  }, 5000)
}

// The daemon we just started publishes the ports it actually bound.
async function adoptSpawnedPorts(pid: number | undefined): Promise<void> {
  if (!pid) return
  const deadline = Date.now() + 10_000
  while (archdProcess?.pid === pid && Date.now() < deadline) {
    const running = readDaemonFile()
    if (running?.pid === pid) {
      setArchdPorts(running.ports)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

function reportArchdLaunchError(binary: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[main] archd launch failed at ${binary}:`, error)
  // Written for the person using Ambio. Only a development checkout gets the
  // build instruction, because only there is it something they can do.
  dialog.showErrorBox(
    'Ambio could not start its background service',
    app.isPackaged
      ? `${message}\n\nYour code is untouched. Reinstalling Ambio usually fixes this; if it keeps happening, please report it with "Report a bug" at the bottom of the Ambio launcher.`
      : `${message}\n\nBuild the daemon with:\nnpm run build:archd`,
  )
}

type ArchdStatus =
  | { state: 'restarting'; attempt: number }
  | { state: 'running' }
  | { state: 'failed'; reason: string; detail: string }

function sendArchdStatus(status: ArchdStatus): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('archd:status', status)
}

function archdFailureReason(): { reason: string; detail: string } {
  const log = archdRecentStderr.join('\n')
  if (/address already in use|only one usage of each socket address/i.test(log)) {
    return {
      reason: 'port-in-use',
      detail: `Another program is using Ambio's local ports (${PREFERRED_PORTS.api}/${PREFERRED_PORTS.ws}). ` +
        'Quit any other copy of Ambio, or the program holding those ports, then restart Ambio.',
    }
  }
  return {
    reason: 'crashed',
    detail: 'Ambio\'s background service stopped repeatedly. Your code is untouched. ' +
      'Restart Ambio; if it keeps happening, please report it with the diagnostics attached.',
  }
}

// archd owns indexing, watching and the MCP-facing API. When it dies the
// window used to keep showing a map that silently stopped updating. Restart it
// with backoff, and only give up - loudly - when it will not stay up.
function handleArchdCrash(code: number | null): void {
  if (IS_E2E) return
  const now = Date.now()
  while (archdRestarts.length > 0 && now - archdRestarts[0] > ARCHD_RESTART_WINDOW_MS) archdRestarts.shift()
  if (archdRestarts.length >= ARCHD_RESTART_LIMIT) {
    const failure = archdFailureReason()
    console.error(`[main] archd will not stay up (last exit ${code}); giving up: ${failure.reason}`)
    sendArchdStatus({ state: 'failed', ...failure })
    return
  }
  archdRestarts.push(now)
  const attempt = archdRestarts.length
  const delay = Math.min(500 * 2 ** (attempt - 1), 8000)
  sendArchdStatus({ state: 'restarting', attempt })
  setTimeout(() => {
    if (quitting) return
    startArchd()
    void reattachActiveProject()
  }, delay)
}

async function publishedArchdPorts(): Promise<ArchdPorts | null> {
  await archdStartup
  // The spawned daemon may step aside for one already running; the search for
  // that one replaces the publication being waited on.
  let waited: Promise<void> | undefined
  while (waited !== archdPortPublication) { waited = archdPortPublication; await waited }
  return archdPortsConfirmed ? archdPorts : null
}

async function reattachActiveProject(): Promise<void> {
  const ports = await publishedArchdPorts()
  if (!ports) return
  const project = activeProject
  if (project) {
    try {
      await fetch(`http://127.0.0.1:${ports.api}/api/workspace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readDaemonToken()}` },
        body: JSON.stringify({
          workspaceId: project.id,
          name: project.name,
          rootPath: project.rootPath,
          ignoredPaths: project.ignoredPaths,
          sourceBoundariesReviewedAt: project.sourceBoundariesReviewedAt,
        }),
      })
    } catch (error) {
      console.error('[main] could not reattach the open project after restarting archd:', error)
    }
  }
  sendArchdStatus({ state: 'running' })
}

function stopArchd(): void {
  if (archdProcess) {
    // SIGTERM is ignored on Windows; use taskkill to ensure the process tree is killed
    const pid = archdProcess.pid
    archdProcess.kill()
    if (pid && process.platform === 'win32') {
      require('child_process').spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { detached: true, stdio: 'ignore' })
    }
    archdProcess = null
  }
}

function sendToArchd(msg: unknown): void {
  if (!archdProcess?.stdin) return
  archdProcess.stdin.write(JSON.stringify(msg) + '\n')
}

// ─── Window creation ────────────────────────────────────────────────────────

let titleBarHeight = 32
let titleBarDimmed = false

function effectiveWindowAppearance() {
  return windowAppearance[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']
}

function titleBarAppearance(appearance: ReturnType<typeof effectiveWindowAppearance>) {
  return {
    color: titleBarDimmed ? appearance.dimmedTitleBar : appearance.titleBar,
    symbolColor: titleBarDimmed ? appearance.dimmedTitleBarInk : appearance.titleBarInk,
    height: titleBarHeight,
  }
}

function applyTitleBarOverlay() {
  if (!mainWindow || mainWindow.isDestroyed() || process.platform !== 'win32') return
  try {
    mainWindow.setTitleBarOverlay(titleBarAppearance(effectiveWindowAppearance()))
  } catch {
    // Some Windows configurations do not support native caption overlays.
  }
}

function applyWindowAppearance() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.setBackgroundColor(effectiveWindowAppearance().background)
  applyTitleBarOverlay()
}

function createWindow(): void {
  if (quitting) return
  nativeTheme.themeSource = readAppSettings().theme
  titleBarHeight = 32
  titleBarDimmed = false
  const appearance = effectiveWindowAppearance()
  const isMac = process.platform === 'darwin'
  const isWin = process.platform === 'win32'

  // Reopen where the user left the window. First launch (or a monitor that
  // is gone) falls back to a maximized window, as before.
  const savedState = IS_E2E ? null : readWindowState(WINDOW_STATE_FILE)
  const savedBounds = restorableBounds(
    savedState,
    screen.getAllDisplays().map(display => display.workArea),
    { width: 900, height: 600 },
  )
  const startMaximized = !savedBounds || Boolean(savedState?.maximized)

  mainWindow = new BrowserWindow({
    width: savedBounds?.width ?? 1400,
    height: savedBounds?.height ?? 900,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? {
      trafficLightPosition: { x: 14, y: 10 },
    } : {}),
    // On Windows: overlay native window controls on top of the custom toolbar.
    // Reserve the bottom 2px for the title bar's underline (highlight + border)
    // so the native caption overlay does not paint over them on Windows.
    ...(isWin ? {
      titleBarOverlay: titleBarAppearance(appearance),
    } : {}),
    // The loading screen's paper (src/renderer/index.html), so nothing flashes before it paints.
    backgroundColor: appearance.background,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      // The renderer shows content from the user's repositories (documents,
      // source, agent messages). If any of it ever became script, the OS
      // sandbox keeps it away from the machine.
      sandbox: true,
      webviewTag: false,
    },
    title: 'Ambio',
    icon: brandImage('icon.png'),
    show: false,
    // E2E windows render offscreen and never enter the taskbar. They are shown
    // with showInactive() below because Chromium will not consider screenshots
    // geometrically stable while a BrowserWindow remains fully hidden.
    skipTaskbar: IS_E2E,
  })

  const contents = mainWindow.webContents
  contents.on('context-menu', (_event, params) => {
    spellingMenu = undefined
    if (params.frame !== contents.mainFrame) return
    if (!/^(text-area|input-(text|search|password|email|url|telephone|number))$/.test(params.formControlType)) return
    const flags = params.editFlags
    const zoom = contents.getZoomFactor()
    const menu: NativeTextFieldMenu = {
      x: params.x / zoom, y: params.y / zoom,
      enabled: {
        undo: flags.canUndo, redo: flags.canRedo, cut: flags.canCut,
        copy: flags.canCopy, paste: flags.canPaste, selectAll: flags.canSelectAll,
      },
    }
    if (params.isEditable && params.misspelledWord) {
      const id = ++spellingMenuId
      const suggestions = params.dictionarySuggestions.slice(0, 5)
      spellingMenu = { id, word: params.misspelledWord, suggestions }
      menu.spelling = { id, suggestions }
    }
    contents.send('text-menu:open', menu)
  })

  if (!IS_E2E) {
    const window = mainWindow
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    const saveState = () => {
      if (window.isDestroyed() || window.isMinimized()) return
      writeWindowState(WINDOW_STATE_FILE, {
        // Normal bounds, so un-maximizing next time restores a real size.
        ...window.getNormalBounds(),
        maximized: window.isMaximized(),
        fullScreen: window.isFullScreen(),
      })
    }
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(saveState, 500)
    }
    window.on('resize', scheduleSave)
    window.on('move', scheduleSave)
    window.on('close', () => { if (saveTimer) clearTimeout(saveTimer); saveState() })
  }

  // No second windows, and links leave the app for the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized-change', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized-change', false)
  })

  if (IS_DEV && DEV_SERVER_URL) {
    const rendererUrl = new URL(DEV_SERVER_URL)
    if (IS_E2E) rendererUrl.searchParams.set('e2e', '1')
    if (IS_E2E_HOME) rendererUrl.searchParams.set('home', '1')
    if (IS_E2E_EDITOR_OPEN) rendererUrl.searchParams.set('editorLaunch', '1')
    if (IS_E2E && process.env.AMBIO_E2E_FIXTURE) rendererUrl.searchParams.set('fixture', process.env.AMBIO_E2E_FIXTURE)
    if (IS_E2E && process.env.AMBIO_E2E_ROOT) rendererUrl.searchParams.set('root', process.env.AMBIO_E2E_ROOT)
    mainWindow.loadURL(rendererUrl.toString())
    if (!IS_E2E) mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(
      join(__dirname, '../renderer/index.html'),
      IS_E2E ? { query: { e2e: '1', ...(IS_E2E_HOME ? { home: '1' } : {}), ...(IS_E2E_EDITOR_OPEN ? { editorLaunch: '1' } : {}), ...(process.env.AMBIO_E2E_FIXTURE ? { fixture: process.env.AMBIO_E2E_FIXTURE } : {}), ...(process.env.AMBIO_E2E_ROOT ? { root: process.env.AMBIO_E2E_ROOT } : {}) } } : undefined,
    )
  }

  if (IS_E2E) {
    const showForAutomation = () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return
      // Keep a conventionally rendered window (required for reliable canvas
      // screenshots) far outside every practical desktop, and never activate
      // it. Unlike show(), showInactive() cannot take keyboard focus.
      mainWindow.setPosition(-32000, -32000, false)
      mainWindow.showInactive()
    }
    mainWindow.once('ready-to-show', showForAutomation)
    mainWindow.webContents.once('did-finish-load', showForAutomation)
  } else {
    // Show as soon as the renderer is usable. ready-to-show alone is NOT
    // reliable on Windows (it can simply never fire for initially-hidden
    // windows on some GPU/driver combos - the app stays invisible while
    // everything else runs). did-finish-load always fires, so show on
    // whichever comes first, with a timed fallback as the last resort.
    const showOnce = (source: string) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        console.log(`[main] showing window (${source})`)
        if (startMaximized) mainWindow.maximize()
        mainWindow.show()
      }
    }
    mainWindow.once('ready-to-show', () => showOnce('ready-to-show'))
    mainWindow.webContents.once('did-finish-load', () => showOnce('did-finish-load'))
    setTimeout(() => showOnce('fallback-timer'), 5000)
  }

  // Renderer warnings and errors are kept; routine console chatter is not.
  mainWindow.webContents.on('console-message', ({ level, message, lineNumber, sourceId }) => {
    if (level !== 'warning' && level !== 'error') return
    const source = sourceId ? ` (${sourceId.split('/').pop()}:${lineNumber})` : ''
    logs.renderer.write(timestamped(level === 'warning' ? 'warn' : 'error', `${message}${source}`))
  })

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow?.webContents.setZoomFactor(readAppSettings().uiZoom)
  })

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[main] renderer failed to load: ${code} ${desc} url=${url}`)
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    dictation.reset()
    terminalGeneration++
    terminals.close()
    browserTabs.closeAll()
    console.error('[main] renderer process gone:', details.reason, details.exitCode)
  })
  mainWindow.on('unresponsive', () => {
    console.error('[main] renderer is unresponsive')
  })

  mainWindow.on('closed', () => {
    dictation.reset()
    terminalGeneration++
    terminals.close()
    browserTabs.closeAll()
    mainWindow = null
    void agentSignIn?.cancelAll()
  })
  mainWindow.webContents.on('did-start-loading', () => {
    dictation.reset()
    terminalGeneration++
    terminals.close()
    browserTabs.closeAll()
  })
}

// ─── IPC Handlers ──────────────────────────────────────────────────────────

function setupIPC(): void {
  const terminalProfilesFile = join(CONFIG_DIR, 'terminal-shells.json')
  let customShells: string[] = []
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(terminalProfilesFile, 'utf8'))
    if (Array.isArray(saved)) customShells = saved.filter((value): value is string => typeof value === 'string')
  } catch { /* no custom shells yet */ }
  const detectShells = () => detectTerminalProfiles(process.platform, process.env, customShells)
  let profiles = detectShells()
  const terminalOwner = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Terminal access requires the Ambio workbench.')
    return event.sender.id
  }
  ipcMain.handle('terminal:profiles', event => {
    terminalOwner(event)
    profiles = detectShells()
    return profiles
  })
  ipcMain.handle('terminal:locate-profile', async event => {
    terminalOwner(event)
    const result = await dialog.showOpenDialog(mainWindow!, { title: 'Choose a shell executable', properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: 'Shell executables', extensions: ['exe'] }] } : {}) })
    if (result.canceled || !result.filePaths[0]) return null
    const path = result.filePaths[0]
    if (!fs.statSync(path).isFile()) throw new Error('Choose a shell executable.')
    fs.accessSync(path, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
    if (!customShells.includes(path)) customShells.push(path)
    fs.mkdirSync(CONFIG_DIR, { recursive: true })
    fs.writeFileSync(terminalProfilesFile, JSON.stringify(customShells))
    profiles = detectShells()
    return (await profiles).find(profile => profile.path === path) ?? null
  })
  ipcMain.handle('terminal:start', async (event, input: TerminalStart) => {
    const owner = terminalOwner(event)
    const generation = terminalGeneration
    const project = loadRecentProjects().find(project => project.id === input?.workspaceId)
    if (!project) throw new Error('Open a registered project before starting a terminal.')
    const profile = (await profiles).find(profile => profile.id === input.profileId)
    if (!profile) throw new Error('This shell is no longer available. Refresh the shell list.')
    if (!fs.statSync(project.rootPath).isDirectory()) throw new Error('The project folder is unavailable.')
    if (generation !== terminalGeneration || event.sender.isDestroyed()) throw new Error('The terminal window was closed.')
    terminals.start(owner, input, profile, project.rootPath, message => {
      if (!event.sender.isDestroyed()) event.sender.send('terminal:event', message)
    })
  })
  ipcMain.handle('terminal:stop', (event, id: string) => terminals.stop(terminalOwner(event), id))
  ipcMain.handle('terminal:read-clipboard', event => { terminalOwner(event); return clipboard.readText() })
  ipcMain.on('terminal:write', (event, id: string, data: string) => terminals.write(terminalOwner(event), id, data))
  ipcMain.on('terminal:resize', (event, id: string, cols: number, rows: number) => {
    try { terminals.resize(terminalOwner(event), id, cols, rows) } catch { /* ignore stale/invalid geometry */ }
  })
  ipcMain.on('terminal:acknowledge', (event, id: string, count: number) => terminals.acknowledge(terminalOwner(event), id, count))
  const browserOwner = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('The browser requires the Ambio workbench.')
    return event.sender.id
  }
  ipcMain.handle('browser:navigate', (event, id: string, url: string) => browserTabs.navigate(browserOwner(event), id, url, message => {
    if (!event.sender.isDestroyed()) event.sender.send('browser:event', message)
  }))
  ipcMain.on('browser:back', (event, id: string) => browserTabs.back(browserOwner(event), id))
  ipcMain.on('browser:forward', (event, id: string) => browserTabs.forward(browserOwner(event), id))
  ipcMain.on('browser:reload', (event, id: string) => browserTabs.reload(browserOwner(event), id))
  ipcMain.on('browser:stop', (event, id: string) => browserTabs.stop(browserOwner(event), id))
  ipcMain.on('browser:focus', (event, id: string) => browserTabs.focus(browserOwner(event), id))
  ipcMain.on('browser:zoom', (event, id: string, direction: 'in' | 'out' | 'reset') => browserTabs.zoom(browserOwner(event), id, direction))
  ipcMain.handle('browser:suggest', (event, text: string) => { browserOwner(event); return browserTabs.suggest(text) })
  ipcMain.handle('browser:local-servers', event => { browserOwner(event); return browserTabs.localServers() })
  ipcMain.on('browser:show-download', (event, id: string) => browserTabs.showDownload(browserOwner(event), id))
  ipcMain.on('browser:cancel-download', (event, id: string) => browserTabs.cancelDownload(browserOwner(event), id))
  ipcMain.handle('browser:clear-data', async event => {
    browserOwner(event)
    const answer = await dialog.showMessageBox(mainWindow!, {
      type: 'warning', buttons: ['Clear', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Clear browsing data?',
      detail: 'Signs you out of every site in Ambio\'s browser and deletes its cookies, site data, cache, history and zoom settings. Downloaded files stay.',
    })
    if (answer.response !== 0) return false
    await browserTabs.clearData()
    return true
  })
  ipcMain.on('browser:find', (event, id: string, text: string, forward?: boolean, findNext?: boolean) => browserTabs.find(browserOwner(event), id, text, forward, findNext))
  ipcMain.on('browser:open-external', (event, id: string) => browserTabs.openInDefaultBrowser(browserOwner(event), id))
  // No project is open to show the panel: the link goes to the default browser.
  ipcMain.on('browser:open-request-unhandled', (event, url: string) => { browserOwner(event); openExternalIfWeb(url) })
  ipcMain.on('browser:show', (event, id: string, bounds: BrowserBounds | null) => browserTabs.show(browserOwner(event), id, bounds))
  ipcMain.handle('browser:capture', (event, id: string) => browserTabs.capture(browserOwner(event), id))
  ipcMain.handle('browser:close', (event, id: string) => browserTabs.close(browserOwner(event), id))
  // From a page's own preload, not the workbench: BrowserTabs finds the tab by its sender.
  ipcMain.on('browser:page-dialog', (event, kind: unknown, message: unknown, value: unknown) => browserTabs.pageDialog(event, kind, message, value))
  ipcMain.on('browser:answer-dialog', (event, id: string, ok: boolean, text?: string, block?: boolean) => browserTabs.answerDialog(browserOwner(event), id, ok, text, block))
  // An HTML file a reply links: the workbench opens it in the panel like any local link.
  ipcMain.handle('browser:open-page', (event, file: string) => {
    browserOwner(event)
    if (typeof file !== 'string') throw new Error('No file.')
    event.sender.send('browser:open-request', browserPages.address(file))
  })
  ipcMain.on('browser:set-control', (event, id: string, control: 'agent' | 'person') => browserTabs.setControl(browserOwner(event), id, control))
  ipcMain.on('browser:reset-emulation', (event, id: string) => browserTabs.resetEmulation(browserOwner(event), id))
  ipcMain.handle('browser:pick', (event, id: string) => browserTabs.pick(browserOwner(event), id))
  ipcMain.on('browser:cancel-pick', (event, id: string) => browserTabs.cancelPick(browserOwner(event), id))
  ipcMain.on('browser:agent-tab-shown', (event, id: string, shown: boolean) => { browserOwner(event); agentTabWaits.get(id)?.(shown === true) })
  void browserAgent.start().catch(() => {})
  app.on('will-quit', () => browserAgent.stop())
  const chatDirectory = join(CONFIG_DIR, 'chat')
  const networkFetch = net.fetch.bind(net) as typeof fetch
  const credentialEncryption = {
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
    encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value),
  } satisfies import('./chatProviders').KeyEncryption
  const chatgpt = new ChatGPTAuth({ directory: join(CONFIG_DIR, 'chatgpt'), encryption: credentialEncryption, fetch: networkFetch, openBrowser: url => shell.openExternal(url) })
  app.once('before-quit', () => chatgpt.cancelSignIn())
  const chatProviders = new ChatProviders(chatDirectory, credentialEncryption, networkFetch, chatgpt)
  const chatProxy = new ChatProviderProxy(chatProviders, networkFetch)
  const chatProject = (id: string) => {
    const project = loadRecentProjects().find(item => item.id === id)
    if (!project || !fs.existsSync(project.rootPath)) throw new Error('Open this project before starting a conversation.')
    return project
  }
  // Review Changes: every agent turn Ambio runs, with the checkout before and after it.
  ipcMain.handle('agent:conversation-titles', (_event, workspaceId: unknown) => {
    if (typeof workspaceId !== 'string') throw new Error('Invalid workspace.')
    return conversationTitles.names(workspaceId)
  })
  ipcMain.handle('agent:person-titles', (_event, workspaceId: unknown) => {
    if (typeof workspaceId !== 'string') throw new Error('Invalid workspace.')
    return conversationTitles.people(workspaceId)
  })
  ipcMain.handle('agent:rename-conversation', (_event, workspaceId: unknown, conversationId: unknown, title: unknown) => {
    if (typeof workspaceId !== 'string' || typeof conversationId !== 'string' || typeof title !== 'string' || title.length > 1000) throw new Error('Invalid name.')
    renameConversation(workspaceId, conversationId, title)
  })
  const changeHistory = new ChangeHistory(join(CONFIG_DIR, 'history'), {
    title: conversationTitle,
    onChange: workspaceId => { const contents = mainWindow?.webContents; if (contents && !contents.isDestroyed()) contents.send('history:changed', workspaceId) },
    markMap: async (workspaceId, rootPath) => {
      const marked = await archdJson('/api/history/mark', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ workspaceId, path: rootPath }) })
      return marked.status === 200 && typeof marked.body?.at === 'number' ? marked.body.at : undefined
    },
  })
  // Each turn's work session, which Ambio opens and closes so agents never declare their work.
  const turnSessions = new TurnSessions((path, body) => archdJson(path, { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify(body) }), join(CONFIG_DIR, 'turn-sessions.json'))
  // Turns cut off when Ambio last quit end once archd is up, so Home stops
  // counting their agents as active. setImmediate: archd starts after setupIPC.
  setImmediate(() => {
    void publishedArchdPorts().then(ports => ports ? turnSessions.sweep() : undefined)
      .catch(error => console.warn('[main] could not end turns cut off when Ambio closed:', error))
  })
  // Ambio chat's running turns, by conversation.
  let forgetQuestions: ((threadId: string) => void) | undefined
  const chatTurns = new Map<string, { historyId?: string; sessionId?: string }>()
  /** The checkout the Floor shows, which is the one Review Changes describes. */
  const focusedCheckout = async (workspaceId: string): Promise<string> => {
    const project = chatProject(workspaceId)
    try {
      const listed = await archdJson(`/api/checkouts?workspace=${encodeURIComponent(workspaceId)}`, { signal: AbortSignal.timeout(10000) })
      const focused = (listed.body?.checkouts as Array<{ path?: string; isFocused?: boolean }> | undefined)?.find(checkout => checkout.isFocused)?.path
      if (focused && fs.existsSync(focused)) return focused
    } catch { /* the project's own folder */ }
    return project.rootPath
  }
  /** Codex's memory in the sessions Ambio starts: on, unless the person said otherwise here or in Codex's own config. */
  const codexMemoryOn = () => {
    const chosen = readAppSettings().codexMemory
    return chosen === 'auto' ? !codexMemoryRefused({ home: os.homedir(), env: process.env }) : chosen === 'on'
  }
  /** Grok Build's, by the same rule. */
  const grokMemoryOn = () => {
    const chosen = readAppSettings().grokMemory
    return chosen === 'auto' ? !grokMemoryRefused({ home: os.homedir(), env: process.env }) : chosen === 'on'
  }
  /** What each client remembers and which files instruct it, for the Memory panel and phones. */
  const memory = (() => {
    // The panel describes the checkout on the map. A phone has no map: it asks for the one its conversation works in.
    const place = async (workspaceId: string, working?: string) => ({
      root: working ? checkoutForThread(chatProject(workspaceId).rootPath, deliveryRunner.list(workspaceId).filter(run => run.threadId === working)) : await focusedCheckout(workspaceId),
      home: os.homedir(), env: process.env,
    })
    const installed = () => {
      const found = new Set(availableTargets().filter(target => target.route === 'run' && target.available).map(target => target.id))
      return CLI_CLIENTS.map(client => client.id as string).filter(id => found.has(id))
    }
    const files = async (workspaceId: string, conversationId?: string, working?: string) => instructionFiles(await place(workspaceId, working), chatProject(workspaceId).rootPath, [...installed(), ...(chatProviders.list().some(chatProviderUsable) ? [CHAT_DELIVERY] : [])],
      conversationId ? deliveryRunner.list(workspaceId).filter(run => run.threadId === conversationId).flatMap(run => run.instructionFiles ?? []) : [])
    const file = async (workspaceId: string, id: string, working?: string) => {
      const found = (await files(workspaceId, undefined, working)).find(item => item.id === id)
      if (!found) throw new Error('That file is no longer there.')
      return found
    }
    return {
      list: async (workspaceId: string, conversationId?: string, working?: string): Promise<MemoryView> =>
        ({ clients: clientMemories(await place(workspaceId, working), installed(), { codex: codexMemoryOn(), grok: grokMemoryOn() }), files: await files(workspaceId, conversationId, working) }),
      saved: (workspaceId: string, conversationId: string) => deliveryRunner.list(workspaceId).filter(run => run.threadId === conversationId && run.memory?.length)
        .map(run => ({ turnId: run.messageId, run: run.key, clientId: run.hostId, client: memoryClientName(clientLabel(run.hostId)), notes: run.memory! })),
      note: async (workspaceId: string, clientId: string, id: string, working?: string) => readNote(await place(workspaceId, working), clientId, id),
      create: async (workspaceId: string, clientId: string, title: string, text: string, working?: string) => createNote(await place(workspaceId, working), clientId, title, text),
      save: async (workspaceId: string, clientId: string, id: string, title: string, text: string, hash: string, working?: string) => saveNote(await place(workspaceId, working), clientId, id, title, text, hash),
      remove: async (workspaceId: string, clientId: string, id: string, working?: string) => deleteNote(await place(workspaceId, working), clientId, id),
      undo: async (workspaceId: string, run: string, id: string) => deliveryRunner.undoNote(workspaceId, run, id),
      file: async (workspaceId: string, id: string, working?: string) => readInstructionFile(await file(workspaceId, id, working)),
      saveFile: async (workspaceId: string, id: string, text: string, hash: string, working?: string) => saveInstructionFile(await file(workspaceId, id, working), text, hash),
      /** The file as Ambio's editor opens it: a project's own, or one of the person's outside it. */
      open: async (workspaceId: string, id: string): Promise<EditorFile> => {
        const found = await file(workspaceId, id)
        const root = editorRoot(workspaceId)
        return found.inProject && root ? { kind: 'project', path: found.path, relPath: relative(fs.realpathSync(root), found.path) } : editorFiles.select(fs.realpathSync(found.path))
      },
    }
  })()
  const historySource = (source: unknown): HistorySource => {
    const value = source as HistorySource | undefined
    if (value?.kind === 'working') return { kind: 'working' }
    if ((value?.kind === 'conversation' || value?.kind === 'turn' || value?.kind === 'commit') && typeof value.id === 'string' && value.id.length <= 128) return { kind: value.kind, id: value.id }
    throw new Error('Invalid change.')
  }
  countTurnChanges = (...args) => changeHistory.counts(...args)
  ipcMain.handle('history:list', async (_event, workspaceId: string) => changeHistory.list(workspaceId, await focusedCheckout(workspaceId)))
  ipcMain.handle('history:files', async (_event, workspaceId: string, source: unknown) => changeHistory.files(await focusedCheckout(workspaceId), historySource(source)))
  ipcMain.handle('history:versions', async (_event, workspaceId: string, source: unknown, path: unknown, previousPath: unknown) => {
    if (typeof path !== 'string' || (previousPath !== undefined && typeof previousPath !== 'string')) throw new Error('Invalid path.')
    return changeHistory.versions(workspaceId, await focusedCheckout(workspaceId), historySource(source), path, previousPath as string | undefined)
  })
  agentChat = new AgentChat({
    teamEndpoint: workspaceId => teamEndpoint && teamEndpointUrl ? { url: teamEndpointUrl, token: teamEndpoint.projectToken(workspaceId) } : undefined,
    sessionsEndpoint: workspaceId => teamEndpoint && teamEndpointUrl ? { url: teamEndpointUrl, token: teamEndpoint.conversationToken(workspaceId) } : undefined,
    teamLead: conversation => {
      const found = teamEngine?.ofThread(conversation.workspaceId, `chat:${conversation.id}`)
      return found && !found.task ? teamEngine!.leadBrief(found.session, { sessionArgument: true }) : undefined
    },
    directory: chatDirectory,
    binary: app.isPackaged ? join(process.resourcesPath, 'agent', process.platform === 'win32' ? 'opencode.exe' : 'opencode') : join(__dirname, '../agent', process.platform === 'win32' ? 'opencode.exe' : 'opencode'),
    providers: chatProviders, proxy: chatProxy, project: chatProject, mcp: mcpLaunchSpec, tools: ambioToolsLaunch,
    onFileStep: sendAgentFileStep,
    titled: (conversation, title) => nameConversation({ workspaceId: conversation.workspaceId, threadId: conversation.id, title, source: 'agent' }),
    snapshotted: snapshot => hostRuntime?.chat?.snapshotted(snapshot),
    turnStarted: async (conversation, request, model) => {
      const [historyId, session] = await Promise.all([
        changeHistory.begin({ workspaceId: conversation.workspaceId, rootPath: conversation.rootPath, conversationId: conversation.id, title: request, agent: 'Ambio chat', model }),
        turnSessions.open({ workspaceId: conversation.workspaceId, cwd: conversation.rootPath, agent: 'Ambio chat', goal: request }),
      ])
      chatTurns.set(conversation.id, { historyId, sessionId: session.id })
    },
    turnEnded: (conversation, outcome, answer) => {
      const teamThread = `chat:${conversation.id}`
      const inTeam = !conversation.mappingAttemptId && !!teamEngine?.ofThread(conversation.workspaceId, teamThread)
      const ended: EndedTurn = { state: outcome, ...(conversation.failure ? { failure: conversation.failure } : {}), ...(answer ? { answer } : {}), rootPath: conversation.rootPath }
      const teamEnded = inTeam ? teamEngine!.turnEnded(conversation.workspaceId, teamThread, ended) : undefined
      if (!conversation.mappingAttemptId) tellSessions(conversation.workspaceId, teamThread, ended, teamEnded)
      if (teamEnded) void teamEnded.then(handled => {
        if (!handled && outcome === 'failed' && conversation.failure?.class === 'usage_limit') resumeScheduler?.schedule({ workspaceId: conversation.workspaceId, kind: 'team-lead', threadId: teamThread, client: 'ambio-chat', clientLabel: 'Ambio chat', model: conversation.model, failure: conversation.failure, failedTurn: `${conversation.id}:${conversation.updatedAt}` })
      }).catch(() => {})
      if (!inTeam && outcome === 'failed' && conversation.failure?.class === 'usage_limit' && !conversation.mappingAttemptId) {
        resumeScheduler?.schedule({ workspaceId: conversation.workspaceId, kind: 'chat', threadId: `chat:${conversation.id}`, client: 'ambio-chat',
          clientLabel: 'Ambio chat', model: conversation.model, failure: conversation.failure, failedTurn: `${conversation.id}:${conversation.updatedAt}` })
      }
      sendAgentFileStep({ workspaceId: conversation.workspaceId, threadId: conversation.id, itemId: `ended:${Date.now()}`, at: Date.now(), targets: [], agent: 'ambio-chat', ended: true,
        outcome: outcome === 'failed' && conversation.failure?.class === 'usage_limit' ? 'limit' : outcome })
      const turn = chatTurns.get(conversation.id)
      chatTurns.delete(conversation.id)
      if (!turn) return
      void changeHistory.end(conversation.workspaceId, turn.historyId, outcome)
      void turnSessions.close(conversation.workspaceId, turn.sessionId, outcome === 'completed' ? answer || 'Finished.' : outcome === 'stopped' ? 'Stopped.' : 'Failed.')
    },
    mappingCredentials: async (workspaceId, id) => {
      const response = await archdJson(`/api/mapping-attempts/${encodeURIComponent(id)}/credentials`, { method: 'POST', body: JSON.stringify({ workspaceId }) })
      if (response.status !== 200) throw failure('This mapping session is unavailable', response.body)
      return response.body as MappingBinding
    },
  })
  const ensureChatIdle = () => { if (agentChat!.hasActive()) throw new Error('Stop active conversations before changing model services.') }
  let changingChatGPT = false
  const trustedMainHandler = (channel: string, handler: (...args: any[]) => unknown) => {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame
      if (!isMainRenderer(event.sender, frame?.url, frame === event.sender.mainFrame)) throw new Error('Untrusted app request.')
      return handler(...args)
    })
  }
  trustedMainHandler('dictation:begin', async (id: unknown) => {
    dictation.begin(id)
    try {
      if (process.platform === 'darwin' && !await systemPreferences.askForMediaAccess('microphone')) {
        throw new Error('Microphone access is off. Allow Ambio in System Settings → Privacy & Security → Microphone.')
      }
    } catch (error) {
      dictation.cancel(id)
      throw error
    }
  })
  trustedMainHandler('dictation:captured', (id: unknown) => dictation.captured(id))
  trustedMainHandler('dictation:preview', (id: unknown, samples: unknown, vocabulary: unknown) => dictation.transcribe(id, samples, vocabulary, 'preview'))
  trustedMainHandler('dictation:transcribe', (id: unknown, samples: unknown, vocabulary: unknown) => dictation.transcribe(id, samples, vocabulary))
  trustedMainHandler('dictation:cancel', (id: unknown) => dictation.cancel(id))
  const chatGPTHandler = (channel: string, handler: (...args: any[]) => unknown) => {
    trustedMainHandler(channel, (...args) => {
      if (IS_E2E && channel !== 'chatgpt:state') throw new Error('Live ChatGPT operations are disabled in automated app tests.')
      return handler(...args)
    })
  }
  const changeChatGPT = async (operation: () => Promise<unknown>) => {
    ensureChatIdle()
    if (changingChatGPT) throw new Error('Finish or cancel the current ChatGPT connection change first.')
    changingChatGPT = true
    try { return await operation() } finally { changingChatGPT = false }
  }
  const refreshChatGPT = async () => {
    const state = chatgpt.state()
    if (state.profiles.some(profile => profile.id === state.activeId && profile.sharing)) {
      try { await chatgpt.listModels() }
      catch (error) { return { ...chatgpt.state(), modelError: error instanceof Error ? error.message : 'ChatGPT models are unavailable. Use Refresh models to try again.' } }
    }
    return chatgpt.state()
  }
  // A connection saved before Ambio read each model's thinking levels picks them up once.
  void (async () => {
    const state = chatgpt.state()
    if (state.profiles.some(profile => profile.id === state.activeId && profile.sharing && !profile.thinking)) await refreshChatGPT()
  })().catch(() => {})
  chatGPTHandler('chatgpt:state', () => chatgpt.state())
  chatGPTHandler('chatgpt:sign-in', (id?: string) => changeChatGPT(async () => {
    if (id !== undefined && (typeof id !== 'string' || id.length > 100)) throw new Error('Invalid ChatGPT connection.')
    await chatgpt.signIn(id)
    return refreshChatGPT()
  }))
  chatGPTHandler('chatgpt:cancel-sign-in', () => chatgpt.cancelSignIn())
  chatGPTHandler('chatgpt:select-profile', (id: string) => changeChatGPT(async () => {
    if (typeof id !== 'string' || id.length > 100) throw new Error('Invalid ChatGPT connection.')
    await chatgpt.selectProfile(id)
    return refreshChatGPT()
  }))
  chatGPTHandler('chatgpt:sign-out', () => changeChatGPT(async () => {
    const id = chatgpt.state().activeId
    const detail = await chatgpt.signOut()
    if (id) chatProviders.forgetCredential(id)
    return { state: chatgpt.state(), detail }
  }))
  chatGPTHandler('chatgpt:models', () => changeChatGPT(() => chatgpt.listModels()))
  chatGPTHandler('chatgpt:select-model', (slug: string) => changeChatGPT(async () => {
    if (typeof slug !== 'string' || slug.length > 200) throw new Error('Invalid ChatGPT model.')
    await chatgpt.selectModel(slug)
    return chatgpt.state()
  }))
  chatGPTHandler('chatgpt:usage', () => shell.openExternal(CHATGPT_USAGE_URL))
  /** Each team member's own access level, by client, as the renderer sent it. */
  const memberAccess = (value: unknown): Record<string, AgentAccess> => value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, AgentAccess] => entry[0].length <= 100 && isAgentAccess(entry[1])).slice(0, 20)) : {}
  const ensureChatReady = () => { if (changingChatGPT) throw new Error('Finish or cancel ChatGPT sign-in before sending another conversation.') }
  ipcMain.handle('chat:providers', () => chatProviders.list())
  ipcMain.handle('chat:provider-save', (_event, input: ChatProviderInput) => { ensureChatIdle(); return chatProviders.save(input) })
  ipcMain.handle('chat:provider-test', (_event, input: ChatProviderInput) => chatProviders.test(input))
  ipcMain.handle('chat:provider-remove', (_event, id: string) => { ensureChatIdle(); chatProviders.remove(id) })
  ipcMain.handle('chat:delete', (_event, id: string) => { resumeScheduler?.cancelThread(`chat:${id}`); forgetQuestions?.(`chat:${id}`); return agentChat!.remove(id) })
  ipcMain.handle('chat:list', async (_event, workspaceId: string, mappingAttemptId?: string) => { if (mappingAttemptId || agentChat!.needsMappingRecovery(workspaceId)) await recoverMappingAttempts(workspaceId); return agentChat!.list(workspaceId) })
  ipcMain.handle('chat:create', (_event, workspaceId: string, providerId: string, model?: string, mappingAttemptId?: string) => { ensureChatReady(); return agentChat!.create(workspaceId, providerId, model, mappingAttemptId) })
  ipcMain.handle('chat:snapshot', (_event, id: string) => agentChat!.snapshot(id))
  ipcMain.handle('chat:cached', (_event, id: string) => agentChat!.cached(id))
  ipcMain.handle('chat:commands', (_event, workspaceId: string) => { ensureChatReady(); return agentChat!.commands(workspaceId) })
  ipcMain.handle('chat:send', (_event, input: ChatSendInput) => {
    ensureChatReady(); resumeScheduler?.cancelThread(`chat:${input?.conversationId}`)
    // A conversation sent to a team leads it from this message on.
    if (typeof input?.team === 'string' && input.team) {
      const conversation = agentChat!.cached(input.conversationId).conversation
      teamEngine?.bindLead(conversation.workspaceId, `chat:${conversation.id}`, input.team, { memberAccess: memberAccess(input.teamAccess) })
    } else if (input?.leaveTeam === true) {
      teamEngine?.leave(agentChat!.cached(input.conversationId).conversation.workspaceId, `chat:${input.conversationId}`)
    }
    return agentChat!.send(input)
  })
  ipcMain.handle('chat:stop', async (_event, id: string) => {
    resumeScheduler?.cancelThread(`chat:${id}`)
    const conversation = agentChat!.cached(id).conversation
    await teamEngine?.stopAll(conversation.workspaceId, `chat:${id}`)
    return agentChat!.stop(id)
  })
  ipcMain.handle('chat:approve', (_event, id: string, requestId: string, allow: boolean) => { if (typeof allow !== 'boolean') throw new Error('Invalid approval.'); return agentChat!.approve(id, requestId, allow) })
  ipcMain.handle('chat:answer', (_event, id: string, requestId: string, answers: string[][] | null) => agentChat!.answer(id, requestId, answers))
  // Open a project directory - returns config only; the renderer registers it via REST.
  ipcMain.handle('project:open-dialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      title: 'Open Project',
    })
    if (result.canceled || !result.filePaths[0]) return null

    return registerFolder(result.filePaths[0])
  })

  ipcMain.handle('project:clone', async (event, remoteUrl: string, parentDir: string, requestId: string) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Cloning requires the Ambio workbench.')
    }
    const destination = await cloneCodebase(remoteUrl, parentDir, progress => {
      if (!event.sender.isDestroyed()) event.sender.send('project:clone-progress', requestId, progress)
    })
    return registerFolder(destination)
  })

  // Open a specific project path directly
  ipcMain.handle('project:open', async (_event, config: ProjectConfig) => {
    const registered = loadRecentProjects().find(project => project.id === config?.id)
    if (!registered || typeof config.rootPath !== 'string' || !sameProjectRoot(registered.rootPath, config.rootPath)) {
      throw new Error('Choose or import the project folder first.')
    }
    // Opening a project is the clearest signal it is recent again.
    const isTutorial = registered.id === TUTORIAL_PROJECT_ID
    const currentConfig = refreshProjectDiskState({ ...config, rootPath: registered.rootPath, openedAt: Date.now(), hiddenFromRecents: isTutorial })
    upsertRecentProject(currentConfig)
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(
      join(DATA_DIR, 'active_project.json'),
      JSON.stringify({ workspaceId: currentConfig.id, name: currentConfig.name, rootPath: currentConfig.rootPath }, null, 2)
    )
    // The renderer registers the workspace via POST /api/workspace. The Go
    // daemon does not support the old open:project stdin command.
    activeProject = currentConfig
    // The OS recent list (macOS Recent Items, Windows recent documents).
    if (!isTutorial) {
      try { app.addRecentDocument(currentConfig.rootPath) } catch { /* not supported here */ }
    }
    return currentConfig
  })

  // Choose a parent directory for a new or cloned project.
  ipcMain.handle('dialog:choose-directory', async (_event, purpose?: 'clone') => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: purpose === 'clone' ? 'Choose a parent folder for the checkout' : 'Choose a location for the new project',
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  // Create a project from scratch: make an empty folder that an agent (or the
  // user) can build into, then hand back a config the renderer opens like any
  // other project. The live Floor then materializes files as they appear.
  ipcMain.handle('project:create', async (_event, { parentDir, name }: { parentDir: string; name: string }) => createProject(parentDir, name))

  // A project folder was moved or renamed. Repoint the project at its new
  // location so its map, layout and history come along, rather than making
  // the user start over. Ambio never moves the user's files.
  ipcMain.handle('project:relocate', async (_event, projectId: string) => {
    const project = loadRecentProjects().find(candidate => candidate.id === projectId)
    if (!project) throw new Error('Project is missing from the project registry.')
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      title: `Locate the folder for ${project.name}`,
      buttonLabel: 'Use This Folder',
    })
    if (result.canceled || !result.filePaths[0]) return null
    if (fs.existsSync(project.rootPath)) { agentChat?.assertRootAvailable(project.rootPath); deliveryRunner.assertRootAvailable(project.rootPath) }
    const newRoot = result.filePaths[0]
    const owner = findProjectByRoot(loadRecentProjects(), newRoot)
    if (owner && owner.id !== projectId) {
      throw new Error(`That folder already belongs to the project "${owner.name}".`)
    }
    const token = readDaemonToken()
    const response = await fetch(`http://127.0.0.1:${archdPorts.api}/api/workspace-relocate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ workspaceId: projectId, fromPath: project.rootPath, toPath: newRoot }),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Ambio could not move the project map to the new folder${detail ? `: ${detail}` : '.'}`)
    }
    return refreshProjectDiskState(updateRegistryProject(projectId, current => relocateProjectConfig(current, newRoot)))
  })

  // Project Settings saved from the launcher, for a project that is not open.
  // An open project is saved by reopening it, which also re-scopes archd.
  ipcMain.handle('project:update', (_event, projectId: string, patch: Partial<Pick<ProjectConfig, 'name' | 'ignoredPaths' | 'sourceBoundariesReviewedAt'>>) =>
    updateRegistryProject(projectId, project => ({
      ...project,
      ...(typeof patch?.name === 'string' && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(Array.isArray(patch?.ignoredPaths) ? { ignoredPaths: patch.ignoredPaths.filter(path => typeof path === 'string') } : {}),
      ...(typeof patch?.sourceBoundariesReviewedAt === 'number' ? { sourceBoundariesReviewedAt: patch.sourceBoundariesReviewedAt } : {}),
    })))

  // File → Open Recent → Clear Recently Opened: hides every project from the
  // recent list. Nothing is deleted; "Show all" on the launcher still has them.
  ipcMain.handle('app:take-open-request', async () => {
    await launchQueue
    return pendingOpen.splice(0)
  })
  ipcMain.handle('app:take-whats-new', () => {
    const notes = pendingWhatsNew
    pendingWhatsNew = null
    return notes
  })
  // Help → What's New, any time.
  ipcMain.handle('app:whats-new', () => {
    const version = app.getVersion()
    const notes = releaseNotes(version) ?? (app.isPackaged ? null : releaseNotes('Unreleased'))
    return notes ? { version: releaseNotes(version) ? version : 'Unreleased', notes } : null
  })

  // Settings → Privacy & Data → Delete all Ambio data. Confirmed natively,
  // because it cannot be undone; the app restarts as if freshly installed.
  ipcMain.handle('app:clear-all-data', async () => {
    if (!mainWindow) return false
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Delete Everything', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Delete all Ambio data?',
      detail: 'Every project map, layout, sheet and change history, your settings, and the logs are deleted from this computer, and Ambio restarts. Your code is not touched. Agent connections stay until you remove them in Settings → Agents.',
    })
    if (answer.response !== 0) return false
    dictation.reset()
    chatgpt.cancelSignIn()
    quitting = true
    await agentChat?.close()
    await deliveryRunner.stopAll()
    if (attachedDaemon) {
      try {
        await fetch(`http://127.0.0.1:${archdPorts.api}/api/daemon/shutdown`, {
          method: 'POST', headers: { Authorization: `Bearer ${readDaemonToken()}` }, signal: AbortSignal.timeout(2000),
        })
      } catch { /* already gone */ }
      const deadline = Date.now() + 5000
      while (processAlive(attachedDaemon.pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
    }
    stopArchd()
    await new Promise(resolve => setTimeout(resolve, 500))
    for (const target of [DATA_DIR, PROJECTS_FILE, SETTINGS_FILE, WINDOW_STATE_FILE, LOG_DIR, join(CONFIG_DIR, 'bin'), join(CONFIG_DIR, 'chat'), join(CONFIG_DIR, 'chatgpt')]) {
      try { await removeTree(target) } catch (error) { console.error('[main] could not delete', target, error) }
    }
    app.relaunch()
    app.exit(0)
    return true
  })

  // Settings → Advanced → Install the ambio command.
  ipcMain.handle('cli:install', () => {
    if (!app.isPackaged) {
      return { ok: false, detail: 'The ambio command is installed from a packaged build; in development run the app with npm run dev.' }
    }
    try {
      return installCliLauncher({
        executable: process.env.APPIMAGE ?? process.execPath,
        configDir: CONFIG_DIR,
        home: os.homedir(),
        pathScript: join(process.resourcesPath, 'windows', 'ambio-path.ps1'),
      })
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('app:desktop-integration', (_event, enabled?: boolean) =>
    linuxDesktopIntegration(typeof enabled === 'boolean' ? enabled ? 'enable' : 'disable' : undefined))

  // A folder or file dropped on the window.
  // What a message brings from outside the map (src/shared/attachments.ts):
  // pasted text and images are saved first; files and folders are described
  // where they are.
  ipcMain.handle('attachments:save', (_event, workspaceId: string, input: { kind: 'text'; text: string } | { kind: 'image'; bytes: Uint8Array; type: string; name?: string }) => {
    if (typeof workspaceId !== 'string' || !workspaceId || !input || (input.kind !== 'text' && input.kind !== 'image')) throw new Error('Nothing to attach.')
    if (input.kind === 'text' && typeof input.text !== 'string') throw new Error('Nothing to attach.')
    if (input.kind === 'image' && !(input.bytes instanceof Uint8Array)) throw new Error('Nothing to attach.')
    return saveAttachment(attachmentsDirectory(app.getPath('userData'), workspaceId), input)
  })
  ipcMain.handle('attachments:describe', (_event, paths: string[]) => describePaths(Array.isArray(paths) ? paths : []))
  ipcMain.handle('attachments:pick', async (_event, kind: 'files' | 'folder') => {
    const result = await dialog.showOpenDialog(mainWindow!, kind === 'folder'
      ? { title: 'Attach a folder', properties: ['openDirectory'] }
      : { title: 'Attach files', properties: ['openFile', 'multiSelections'] })
    return result.canceled ? [] : describePaths(result.filePaths)
  })
  ipcMain.handle('attachments:preview', (_event, target: string) => {
    if (typeof target !== 'string' || !target) throw new Error('No image to preview.')
    return imagePreview(target)
  })
  ipcMain.handle('attachments:open', async (_event, target: string) => {
    if (typeof target !== 'string' || !target || !fs.existsSync(target)) throw new Error('This attachment is no longer on this computer.')
    const failure = await shell.openPath(target)
    if (failure) throw new Error(failure)
  })
  // A file an agent linked, wherever it is on this computer. The words of the
  // link are the agent's, so nothing that could run is opened by a click.
  const linkedFile = (target: unknown): target is string => typeof target === 'string' && isAbsolute(target) && fs.existsSync(target)
  ipcMain.handle('linked-file:open', async (_event, target: string) => {
    if (!linkedFile(target)) return false
    if (!opensAsDocument(target) || await shell.openPath(target)) shell.showItemInFolder(normalize(target))
    return true
  })
  ipcMain.handle('linked-file:reveal', (_event, target: string) => {
    if (!linkedFile(target)) return false
    shell.showItemInFolder(normalize(target))
    return true
  })

  const checkEditorSender = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('File access requires the Ambio workbench.')
    }
  }
  const editorRoot = (workspaceId: string) => {
    if (!activeProject || activeProject.id !== workspaceId) return null
    return loadRecentProjects().find(project => project.id === workspaceId)?.rootPath ?? null
  }
  ipcMain.handle('editor:open-dialog', async event => {
    checkEditorSender(event)
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open File', defaultPath: activeProject?.rootPath, properties: ['openFile', 'multiSelections'],
    })
    if (!result.canceled) handleLaunchRequests(result.filePaths.map(path => ({ kind: 'path', path, inWindow: true })))
  })
  ipcMain.handle('editor:open-dropped', (event, paths: string[]) => {
    checkEditorSender(event)
    if (!Array.isArray(paths)) return
    handleLaunchRequests(paths.filter(path => typeof path === 'string' && isAbsolute(path)).map(path => ({ kind: 'path', path, inWindow: true })))
  })
  ipcMain.handle('editor:list', (event, workspaceId: string, directory: string) => {
    checkEditorSender(event)
    const root = editorRoot(workspaceId)
    return root ? editorFiles.list(root, directory) : []
  })
  ipcMain.handle('editor:read', (event, workspaceId: string, file: EditorFile) => {
    checkEditorSender(event)
    return editorFiles.read(file, editorRoot(workspaceId))
  })
  ipcMain.handle('editor:save', (event, workspaceId: string, file: EditorFile, content: string, hash: string) => {
    checkEditorSender(event)
    return editorFiles.save(file, editorRoot(workspaceId), content, hash)
  })

  ipcMain.handle('memory:list', (event, workspaceId: string, conversationId?: string) => { checkEditorSender(event); return memory.list(workspaceId, conversationId) })
  ipcMain.handle('memory:note', (event, workspaceId: string, clientId: string, id: string) => { checkEditorSender(event); return memory.note(workspaceId, clientId, id) })
  ipcMain.handle('memory:create', (event, workspaceId: string, clientId: string, title: string, text: string) => { checkEditorSender(event); return memory.create(workspaceId, clientId, title, text) })
  ipcMain.handle('memory:save', (event, workspaceId: string, clientId: string, id: string, title: string, text: string, hash: string) => { checkEditorSender(event); return memory.save(workspaceId, clientId, id, title, text, hash) })
  ipcMain.handle('memory:delete', (event, workspaceId: string, clientId: string, id: string) => { checkEditorSender(event); return memory.remove(workspaceId, clientId, id) })
  ipcMain.handle('memory:restore', (event, token: string) => { checkEditorSender(event); restoreNote(token) })
  ipcMain.handle('memory:undo', (event, workspaceId: string, run: string, id: string) => { checkEditorSender(event); return memory.undo(workspaceId, run, id) })
  ipcMain.handle('memory:open-file', (event, workspaceId: string, id: string) => { checkEditorSender(event); return memory.open(workspaceId, id) })

  ipcMain.handle('project:clear-recent', () => {
    saveRecentProjects(loadRecentProjects().map(project => ({ ...project, hiddenFromRecents: true })))
  })

  // Hiding is not deleting: the project and its map stay, it just leaves the
  // launcher's recent list until it is opened again.
  ipcMain.handle('project:set-hidden', (_event, projectId: string, hidden: boolean) =>
    updateRegistryProject(projectId, project => ({ ...project, hiddenFromRecents: Boolean(hidden) })))

  // Get recent projects
  ipcMain.handle('project:list-recent', () => Promise.all(userProjects().map(readRecentProjectDiskState)))
  ipcMain.handle('project:get-recent', (_event, projectId: string) => {
    const project = userProjects().find(candidate => candidate.id === projectId)
    return project ? readRecentProjectDiskState(project) : null
  })

  ipcMain.handle('project:get-resume-id', () =>
    readAppSettings().reopenLastProject ? readResumeProjectId(SETTINGS_FILE) : null)
  ipcMain.handle('project:set-resume-id', (_event, projectId: string | null) => {
    // Clearing the resume marker is how the renderer leaves a project.
    if (projectId === null) activeProject = null
    if (projectId !== null && !loadRecentProjects().some(project => project.id === projectId)) {
      throw new Error('Cannot resume a project outside the recent-project registry.')
    }
    writeResumeProjectId(SETTINGS_FILE, projectId)
  })
  ipcMain.handle('project:complete-lifecycle', (_event, projectId: string, milestone: 'agentSetupCompletedAt' | 'reviewCompletedAt') => {
    if (milestone !== 'agentSetupCompletedAt' && milestone !== 'reviewCompletedAt') {
      throw new Error('Invalid project lifecycle milestone.')
    }
    return updateRegistryProject(projectId, project => ({ ...project, [milestone]: Date.now() }))
  })

  // Deleting is a verified lifecycle boundary. Keep the recent entry if any
  // daemon or filesystem step fails so the UI cannot claim data was removed.
  // The map goes to Recently Deleted for 30 days rather than away for good.
  ipcMain.handle('project:remove', async (_event, projectId: string) => {
    const token = readDaemonToken()
    const project = loadRecentProjects().find(candidate => candidate.id === projectId)
    if (project && fs.existsSync(project.rootPath)) { agentChat?.assertRootAvailable(project.rootPath); deliveryRunner.assertRootAvailable(project.rootPath) }
    const trashPath = await removeProjectData({ projectId, dataDir: DATA_DIR, apiPort: archdPorts.api, trash: true,
      request: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` } }),
    })
    if (trashPath && project) {
      try { writeTrashMeta(trashPath, project) } catch (error) { console.error('[main] could not label trashed map', error) }
    }
    saveRecentProjects(loadRecentProjects().filter(project => project.id !== projectId))
    if (readResumeProjectId(SETTINGS_FILE) === projectId) writeResumeProjectId(SETTINGS_FILE, null)
  })

  // ─── Recently Deleted ────────────────────────────────────────────────────
  ipcMain.handle('project:list-trash', () => listTrash(DATA_DIR))
  ipcMain.handle('project:restore-trash', (_event, trashId: string) => {
    const entry = listTrash(DATA_DIR).find(candidate => candidate.trashId === trashId)
    if (!entry) throw new Error('That map is no longer in Recently Deleted.')
    const owner = entry.config.rootPath ? findProjectByRoot(loadRecentProjects(), entry.config.rootPath) : undefined
    if (owner && owner.id !== entry.config.id) {
      throw new Error(`Its folder now belongs to the project "${owner.name}". Delete that project first, then restore this one.`)
    }
    const config = restoreTrash(DATA_DIR, trashId)
    upsertRecentProject({ ...config, openedAt: Date.now(), hiddenFromRecents: false })
    return refreshProjectDiskState(loadRecentProjects().find(project => project.id === config.id)!)
  })
  ipcMain.handle('project:purge-trash', (_event, trashId: string) => removeTree(trashEntryPath(DATA_DIR, trashId)))

  // ─── Backups, export and import ──────────────────────────────────────────
  const archdJson = async (path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> => {
    const response = await fetch(`http://127.0.0.1:${archdPorts.api}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readDaemonToken()}` },
    })
    const text = await response.text()
    let body: any = null
    try { body = text ? JSON.parse(text) : null } catch { body = { error: text } }
    return { status: response.status, body }
  }
  const failure = (what: string, body: any) =>
    new Error(`${what}${typeof body?.error === 'string' && body.error ? `: ${body.error}` : '.'}`)

  /**
   * Ambio holds a turn for the agent it runs (DECISIONS 2026-11-16): it claims
   * the request itself, gives the agent everything in its prompt, keeps the
   * claim alive while the agent works and then records the agent's answer, or
   * lets the request go when there is none so it can be sent again at once.
   */
  const holdTurn = async (workspaceId: string, messageId: string, hostId: string, owner: string) => {
    const claimed = await archdJson('/api/canvas/claim', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ workspaceId, connectionId: owner.slice(0, 128), agent: hostId, messageId }) })
    const item = claimed.body?.messages?.[0]
    if (claimed.status !== 200 || item?.id !== messageId || typeof item.leaseToken !== 'string') throw failure('Ambio could not take this request', claimed.body)
    const token: string = item.leaseToken
    let context = ''
    for (let offset = 0; offset >= 0 && context.length < 2_000_000;) {
      const page = await archdJson('/api/canvas/context', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ workspaceId, msgId: messageId, leaseToken: token, offset }) })
      if (page.status !== 200 || typeof page.body?.text !== 'string') break
      context += page.body.text
      offset = typeof page.body.nextOffset === 'number' ? page.body.nextOffset : -1
    }
    const request: TurnRequest = {
      note: String(item.note ?? ''), plan: item.plan === true, selection: item.selection, sheetId: item.sheetId, sentSheetName: item.sentSheetName,
      context, conversation: item.conversation, conversationOmitted: item.conversationOmitted,
      ...(item.review?.decision === 'reopened' ? { review: item.review, priorReply: item.priorReplies?.at(-1)?.body } : {}),
    }
    // The claim lasts 15 minutes; a turn can take longer.
    const renewal = setInterval(() => {
      void archdJson('/api/canvas/claim', { method: 'POST', body: JSON.stringify({ workspaceId, connectionId: owner.slice(0, 128), agent: hostId, messageId }) }).catch(() => {})
    }, 5 * 60 * 1000)
    renewal.unref()
    let settled = false
    const settle = async (answer: string | undefined) => {
      if (settled) return
      settled = true
      clearInterval(renewal)
      if (answer?.trim()) {
        const replied = await archdJson('/api/canvas/reply', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ workspaceId, msgId: messageId, leaseToken: token, body: answer.trim().slice(0, 64000) }) })
        if (replied.status !== 200) throw failure('Ambio could not record the answer', replied.body)
      } else await archdJson('/api/canvas/release', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ workspaceId, msgId: messageId, leaseToken: token }) })
    }
    return { request, settle }
  }

  // A checkout can live outside the project folder (an agent's worktree under
  // ~/.codex/worktrees), so the renderer names it by root and archd says
  // where it is: no path from the renderer is ever opened.
  ipcMain.handle('checkout:open', async (_event, projectId: string, rootId: string, how: 'reveal' | 'editor', repository?: string): Promise<{ ok: boolean; detail: string }> => {
    if (typeof projectId !== 'string' || typeof rootId !== 'string' || !loadRecentProjects().some(project => project.id === projectId)) {
      return { ok: false, detail: 'That checkout is not part of an open project.' }
    }
    const workspace = encodeURIComponent(projectId)
    const { status, body } = await archdJson(`/api/${repository ? 'checkouts' : 'roots'}?workspace=${workspace}`)
    const selectedRepository = status === 200 && repository
      ? body?.repositories?.find((candidate: any) => candidate?.folder === repository)
      : undefined
    const checkout = status !== 200 ? undefined : repository
      ? rootId ? selectedRepository?.worktrees?.find((candidate: any) => candidate?.rootId === rootId) : selectedRepository
      : Array.isArray(body) ? body.find((candidate: any) => candidate?.id === rootId) : undefined
    const folder = typeof checkout?.path === 'string' ? checkout.path : ''
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      return { ok: false, detail: 'Ambio could not find that checkout\'s folder.' }
    }
    if (how === 'editor') {
      const editor = chooseEditor(readAppSettings().editor, detectEditors())
      if (editor) {
        try {
          spawn(editor.command, [folder], { detached: true, stdio: 'ignore', shell: false, windowsHide: false }).unref()
          return { ok: true, detail: `Opened in ${editor.label}.` }
        } catch (error) {
          console.warn('[main] could not start editor', editor.command, error)
        }
      }
    }
    // A folder opens in Finder/Explorer, never runs.
    const opened = await shell.openPath(folder)
    return opened ? { ok: false, detail: opened } : { ok: true, detail: how === 'editor' ? 'No code editor found, so Ambio opened the folder instead.' : 'Opened.' }
  })

  ipcMain.handle('project:list-backups', async (_event, projectId: string) => {
    const { status, body } = await archdJson(`/api/workspace-backups?workspace=${encodeURIComponent(projectId)}`)
    if (status !== 200) throw failure('Ambio could not list the backups', body)
    return Array.isArray(body) ? body : []
  })

  ipcMain.handle('project:restore-backup', async (_event, projectId: string, name: string) => {
    if (!mainWindow) return false
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Restore', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: 'Restore this backup?',
      detail: 'The map goes back to how it was when the backup was taken. The current map is kept as a backup first, so this can be undone. Your code is not touched.',
    })
    if (answer.response !== 0) return false
    const { status, body } = await archdJson('/api/workspace-restore-backup', {
      method: 'POST', body: JSON.stringify({ workspaceId: projectId, name }),
    })
    if (status !== 200) throw failure('Ambio could not restore the backup', body)
    return true
  })

  ipcMain.handle('project:export', async (_event, projectId: string) => {
    const project = loadRecentProjects().find(candidate => candidate.id === projectId)
    if (!project || !mainWindow) return null
    const result = await dialog.showSaveDialog(mainWindow, {
      title: `Export the map for ${project.name}`,
      defaultPath: join(app.getPath('documents'), `${sanitizeProjectName(project.name) || 'project'}.ambiomap`),
      filters: [{ name: 'Ambio map', extensions: ['ambiomap'] }],
    })
    if (result.canceled || !result.filePath) return null
    // Written beside the target and moved into place, so a failed export
    // never leaves a half-written map where the user expects one.
    const partial = `${result.filePath}.partial`
    fs.rmSync(partial, { force: true })
    const { status, body } = await archdJson('/api/workspace-export', {
      method: 'POST', body: JSON.stringify({ workspaceId: projectId, path: partial, manifest: exportManifest(project, app.getVersion()) }),
    })
    if (status !== 200) {
      fs.rmSync(partial, { force: true })
      throw failure(status === 404 ? 'This project has no map to export yet' : 'Ambio could not export the map', status === 404 ? null : body)
    }
    fs.renameSync(partial, result.filePath)
    return result.filePath
  })

  ipcMain.handle('project:import', async () => {
    if (!mainWindow) return null
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Import a map',
      properties: ['openFile'],
      filters: [{ name: 'Ambio map', extensions: ['ambiomap'] }],
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    const path = picked.filePaths[0]
    let { status, body } = await archdJson('/api/workspace-import', { method: 'POST', body: JSON.stringify({ path, replace: false }) })
    if (status === 409 && body?.error === 'exists') {
      const name = loadRecentProjects().find(project => project.id === body.manifest?.workspaceId)?.name ?? body.manifest?.name ?? 'this project'
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['Replace', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: `Replace the map for ${name}?`,
        detail: 'This computer already has a map for this project. The current one moves to Recently Deleted, where it stays for 30 days.',
      })
      if (answer.response !== 0) return null
      ;({ status, body } = await archdJson('/api/workspace-import', { method: 'POST', body: JSON.stringify({ path, replace: true }) }))
    }
    if (status === 409) throw new Error('This map was exported by a newer version of Ambio. Update Ambio, then import it again.')
    if (status !== 200) throw failure('Ambio could not import the map', body)
    const manifest = body.manifest as Record<string, string>
    const id = manifest.workspaceId
    // The replaced map went to Recently Deleted; label it so it is listed there.
    const replaced = loadRecentProjects().find(project => project.id === id)
    if (typeof body.replacedTrashPath === 'string' && body.replacedTrashPath && replaced) {
      try { writeTrashMeta(body.replacedTrashPath, replaced) } catch (error) { console.error('[main] could not label replaced map', error) }
    }

    // Where does the code live on this computer? The exported location if it
    // is here and free; otherwise ask. Without an answer the map is still
    // imported and asks for its folder like a moved project.
    const ownedByOther = (root: string) => {
      const owner = findProjectByRoot(loadRecentProjects(), root)
      return owner && owner.id !== id ? owner : null
    }
    const exportedRoot = manifest.rootPath ?? ''
    let rootPath = exportedRoot
    let located = Boolean(exportedRoot) && fs.existsSync(exportedRoot) && !ownedByOther(exportedRoot)
    let prompt = `Where is the code for ${manifest.name || 'this project'}?`
    while (!located) {
      const chosen = await dialog.showOpenDialog(mainWindow, { title: prompt, properties: ['openDirectory'], buttonLabel: 'Use This Folder' })
      const folder = chosen.filePaths[0]
      if (chosen.canceled || !folder) break
      const owner = ownedByOther(folder)
      if (owner) { prompt = `That folder belongs to "${owner.name}". Choose the code for ${manifest.name || 'this project'}`; continue }
      rootPath = folder
      located = true
    }
    if (!located && (!exportedRoot || ownedByOther(exportedRoot))) {
      // Nowhere to put it. Undo the import rather than orphan the map.
      await removeProjectData({ projectId: id, dataDir: DATA_DIR, apiPort: archdPorts.api,
        request: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${readDaemonToken()}` } }),
      })
      return null
    }
    const config = importedProjectConfig(manifest, rootPath)
    if (located && manifest.rootPath && config.rootPath !== manifest.rootPath) {
      const moved = await archdJson('/api/workspace-relocate', {
        method: 'POST', body: JSON.stringify({ workspaceId: id, fromPath: manifest.rootPath, toPath: config.rootPath }),
      })
      if (moved.status !== 200) throw failure('The map was imported, but Ambio could not point it at the new folder', moved.body)
    }
    const existing = loadRecentProjects().find(project => project.id === id)
    const next = existing ? { ...existing, ...config } : config
    if (existing) updateRegistryProject(id, () => next)
    else upsertRecentProject(next)
    return refreshProjectDiskState(next)
  })

  // The Getting Started tutorial project (electron/tutorialProject.ts): opened,
  // and installed on first use, from the copy that ships with Ambio.
  let tutorialInstall: Promise<Awaited<ReturnType<typeof openTutorialProject>>> | undefined
  ipcMain.handle('tutorial:open', async (_event, fresh?: boolean) => {
    if (tutorialInstall) return tutorialInstall
    if (!(await publishedArchdPorts())) throw new Error('Ambio’s local map service is unavailable.')
    if (tutorialInstall) return tutorialInstall
    const resources = app.isPackaged ? join(process.resourcesPath, 'tutorial') : join(app.getAppPath(), 'resources', 'tutorial')
    const existing = loadRecentProjects().find(project => project.id === TUTORIAL_PROJECT_ID)
    tutorialInstall = openTutorialProject({
      resources,
      // Ambio's app-data folder, not ~/.ambio: agents may work on Harbor, and
      // they are told never to read Ambio's own data.
      destination: join(app.getPath('userData'), 'Tutorial', 'Harbor'),
      archd: archdJson,
      existing,
      removeMap: async () => {
        await removeProjectData({ projectId: TUTORIAL_PROJECT_ID, dataDir: DATA_DIR, apiPort: archdPorts.api,
          request: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${readDaemonToken()}` } }),
        })
      },
      register: config => {
        if (loadRecentProjects().some(project => project.id === config.id)) updateRegistryProject(config.id, () => config)
        else upsertRecentProject(config)
        return refreshProjectDiskState(config)
      },
    }, fresh === true)
    try { return await tutorialInstall }
    finally { tutorialInstall = undefined }
  })

  // Send a mutation intent to archd
  ipcMain.handle('mutation:intent', (_event, intent) => {
    sendToArchd({ type: 'mutation:intent', payload: intent })
  })

  // Save node position
  ipcMain.handle('node:save-position', (_event, { id, x, y, projectId }) => {
    // Positions are saved by archd via the store
    sendToArchd({ type: 'node:position', payload: { id, x, y, projectId } })
  })

  // List directory contents for project setup screen
  ipcMain.handle('fs:list-dir', (_event, dirPath: string) => {
    // Only inside projects Ambio knows; the setup screen browses a project the
    // user just chose in the system folder dialog, which registered it.
    if (typeof dirPath !== 'string' || !isInside(dirPath, projectRoots())) return []
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      return entries.map(e => ({
        name: e.name,
        isDirectory: e.isDirectory(),
        path: join(dirPath, e.name),
      }))
    } catch {
      return []
    }
  })

  // Setup's scans run in a worker (scopeScanner.ts), so no window freezes.
  const scopeProgress = (event: Electron.IpcMainInvokeEvent, rootPath: string) => (progress: ScopeProgress) => {
    if (!event.sender.isDestroyed()) event.sender.send('fs:scope-progress', rootPath, progress)
  }
  ipcMain.handle('fs:estimate-scope', (event, rootPath: string, ignored: string[], included?: string[]) => {
    if (typeof rootPath !== 'string' || !isInside(rootPath, projectRoots())) return null
    const strings = (list: unknown) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [])
    return scopeScanner.estimate(rootPath, strings(ignored), Array.isArray(included) ? strings(included) : undefined, scopeProgress(event, rootPath))
  })

  // Why setup leaves each entry of a folder out by default (scopeDefaults.ts).
  ipcMain.handle('fs:skip-reasons', (event, rootPath: string, dirPath: string) => {
    if (typeof rootPath !== 'string' || typeof dirPath !== 'string' || !isInside(dirPath, projectRoots())) return {}
    return scopeScanner.reasons(rootPath, dirPath, scopeProgress(event, rootPath))
  })

  // Show item in Finder/Explorer
  ipcMain.handle('shell:show-item', (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !isInside(filePath, [...projectRoots(), CONFIG_DIR])) return
    shell.showItemInFolder(filePath)
  })

  // "Open in Editor". Source files go to the user's code editor; only plain
  // documents may go to the OS default app, because the default "open" for a
  // script can be to run it (a .js file on Windows runs under Script Host).
  ipcMain.handle('shell:open-file', async (_event, filePath: string): Promise<{ ok: boolean; detail: string }> => {
    if (typeof filePath !== 'string' || !isInside(filePath, projectRoots()) || !fs.existsSync(filePath)) {
      return { ok: false, detail: 'That file is not part of an open project.' }
    }
    const editor = chooseEditor(readAppSettings().editor, detectEditors())
    if (editor) {
      try {
        spawn(editor.command, [filePath], { detached: true, stdio: 'ignore', shell: false, windowsHide: false }).unref()
        return { ok: true, detail: `Opened in ${editor.label}.` }
      } catch (error) {
        console.warn('[main] could not start editor', editor.command, error)
      }
    }
    if (safeForSystemOpen(filePath)) {
      const failure = await shell.openPath(filePath)
      return failure ? { ok: false, detail: failure } : { ok: true, detail: 'Opened.' }
    }
    shell.showItemInFolder(filePath)
    return { ok: false, detail: 'No code editor found, so Ambio showed the file in its folder instead. Choose an editor in Settings → General.' }
  })

  ipcMain.handle('editors:list', () => detectEditors().map(({ id, label }) => ({ id, label })))

  // Get app info (includes archd ports so renderer can connect)
  ipcMain.handle('app:info', () => {
    const isPackaged = app.isPackaged
    const mcpPath = mcpServerPath()
    return {
      version: app.getVersion(),
      dataDir: join(os.homedir(), '.ambio'),
      platform: process.platform,
      archdApiUrl: `http://127.0.0.1:${archdPorts.api}`,
      archdWsUrl: `ws://127.0.0.1:${archdPorts.ws}/ws`,
      mcpPath,
      isPackaged,
    }
  })

  const requiredToolSetup = (hostId: string, projectRoot?: string): AgentToolSetup | undefined => {
    const needs = RUN_NEEDS_INSTALL[hostId]
    if (!needs) return
    const installer = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR)).find(host => host.id === needs.installer)
    if (!installer) return 'unavailable'
    return toolSetupOf(inspectHostConfiguration(installer, projectRoot))
  }
  // Read only the selected CLI's prerequisite. This avoids a discovery scan
  // or a daemon request while a conversation is open.
  ipcMain.handle('agent:required-tool-setup', (_event, hostId: string, projectRoot?: string) => requiredToolSetup(hostId, projectRoot))

  // Which agents are on this machine, and what each install would touch.
  ipcMain.handle('agent:hosts', (_event, projectRoot?: string) => {
    const overrides = readOverrides(CONFIG_DIR)
    const present = detectHosts(undefined, undefined, process.platform, overrides)
    return discoverAppClients(buildHosts(undefined, undefined, process.platform, overrides).map(host => {
      const configuration = inspectHostConfiguration(host, projectRoot)
      return {
        id: host.id,
        label: host.label,
        familyId: host.familyId,
        familyLabel: host.familyLabel,
        modality: host.modality,
        modalityLabel: host.modalityLabel,
        sharedSurfaces: host.sharedSurfaces ?? [],
        detected: present[host.id] === true,
        configPath: host.configPath(),
        configOverride: overrides[host.id] ?? null,
        command: host.command ?? null,
        triggerKind: host.triggerKind,
        promptText: host.promptText,
        restartAction: host.restartAction,
        restartDetail: host.restartDetail,
        ...configuration,
      }
    }))
  })

  // A test run uses the developer's real environment, where real agents and
  // editors may be installed. It must never start or open one, and what it
  // shows must not depend on that machine, so in tests every destination is
  // offered only to a spec that brings its own stand-in agents.
  const availableTargets = () => {
    const targets = deliveryTargets([...buildHosts(), ...SHARED_APP_CLIENTS], process.env, process.platform, os.homedir(), readExecutableOverrides(CONFIG_DIR))
      .map(target => agentSignIn?.supports(target.id) ? {
        ...target, signIn: target.id,
        detail: target.available ? 'CLI found, started by Ambio for each request.' : target.detail,
      } : target)
    if (!IS_E2E || process.env.AMBIO_E2E_AGENTS === '1') return targets
    return targets.map(target => ({ ...target, available: false, launcher: undefined, detail: 'Not used in tests.' }))
  }
  // Every open model picker for that agent reads its list again.
  const agentModelsChanged = (hostId: string) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent:models-changed', hostId) }
  const antigravityCatalog = new AntigravityCatalog(join(CONFIG_DIR, 'antigravity-catalogs'),
    process.platform === 'win32' ? archdBinaryPath() : undefined,
    () => agentModelsChanged('antigravity-cli'))
  const antigravityLauncher = () => availableTargets().find(host => host.id === 'antigravity-cli' && host.available)?.launcher
  /** The models an agent's menu offers, for the window and for remote devices alike. */
  const modelsFor = async (hostId: string): Promise<ModelOption[]> => {
    const target = availableTargets().find(host => host.id === hostId && host.route === 'run' && host.available)
    if (hostId === 'antigravity-cli') return target?.launcher ? (await antigravityCatalog.load(target.launcher)).models : []
    return target ? listModels(hostId, target.launcher, os.homedir()) : []
  }
  let antigravitySignInPhase: AgentSignInPhase | undefined
  /** Who each agent whose models depend on the account was last signed in as. */
  const accounts = new Map<string, string>()
  const copilotLauncher = () => IS_E2E ? undefined : availableTargets().find(target => target.id === 'copilot-cli')?.launcher
  const grokLauncher = () => IS_E2E ? undefined : availableTargets().find(target => target.id === 'grok')?.launcher
  const signIn = new AgentSignIn({
    codex: codexSignIn({
      launcher: () => IS_E2E ? undefined : availableTargets().find(target => target.id === 'codex')?.launcher,
      openBrowser: url => shell.openExternal(url),
      hasActiveRun: () => deliveryRunner.hasActiveHost('codex'),
    }),
    'antigravity-cli': new AntigravitySignIn(antigravityLauncher, url => shell.openExternal(url)),
    'claude-code': new ClaudeSignIn(
      () => availableTargets().find(target => target.id === 'claude-code')?.launcher,
      url => shell.openExternal(url),
      () => deliveryRunner.hasActiveHost('claude-code'),
    ),
    'copilot-cli': new CopilotSignIn(copilotLauncher, url => shell.openExternal(url), () => deliveryRunner.hasActiveHost('copilot-cli')),
    grok: new GrokSignIn(grokLauncher, () => deliveryRunner.hasActiveHost('grok')),
  }, state => {
    // Another Copilot or Grok account may be offered other models.
    if ((state.hostId === 'copilot-cli' || state.hostId === 'grok') && (state.phase === 'signedIn' || state.phase === 'signedOut')) {
      const { hostId } = state
      const account = `${state.phase}:${state.account ?? ''}`, known = accounts.get(hostId)
      if (known !== undefined && known !== account) {
        void listModels(hostId, hostId === 'grok' ? grokLauncher() : copilotLauncher(), os.homedir(), { fresh: true }).finally(() => agentModelsChanged(hostId))
      }
      accounts.set(hostId, account)
    }
    // A new Antigravity sign-in can change which models its account offers.
    if (state.hostId === 'antigravity-cli') {
      if (state.phase === 'signedIn' && antigravitySignInPhase === 'verifying') {
        const launcher = antigravityLauncher()
        if (launcher) void antigravityCatalog.refresh(launcher).catch(() => {})
      }
      antigravitySignInPhase = state.phase
    }
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('agent-sign-in:changed', state)
  })
  agentSignIn = signIn
  const signInHandler = <T extends unknown[]>(channel: string, action: (hostId: AgentSignInHost, ...args: T) => unknown) => {
    ipcMain.handle(`agent-sign-in:${channel}`, (event, hostId: AgentSignInHost, ...args: T) => {
      const frame = event.senderFrame
      const expected = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : pathToFileURL(join(__dirname, '../renderer/index.html')).href
      const page = frame?.url ? new URL(frame.url) : undefined
      if (page) { page.search = ''; page.hash = '' }
      const trusted = page && (DEV_SERVER_URL ? page.origin === expected : page.href === expected)
      if (event.sender !== mainWindow?.webContents || frame !== event.sender.mainFrame || !trusted) throw new Error('Sign-in requires the Ambio workbench.')
      if (!isAgentSignInHost(hostId)) throw new Error('Unknown sign-in client.')
      return action(hostId, ...args)
    })
  }
  // Ambio keeps the CLIs it runs current: they only update themselves in their
  // own windows, and a new model often needs a newer CLI (DECISIONS 2026-12-24).
  const agentVersions = new AgentVersions({
    directory: CONFIG_DIR,
    targets: () => availableTargets().filter(target => target.route === 'run'),
    hasActiveRun: hostId => deliveryRunner.hasActiveHost(hostId),
    autoUpdate: () => !IS_E2E && readAppSettings().updateAgents,
    npm: prefix => findNpm(prefix, resolveNodeCommand()),
    fetch: url => IS_E2E ? Promise.reject(new Error('Not used in tests.')) : net.fetch(url, { signal: AbortSignal.timeout(15_000) }),
    onChanged: versions => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent:versions-changed', versions) },
    onUpdated: hostId => {
      if (signIn.supports(hostId)) signIn.invalidate(hostId)
      const launcher = availableTargets().find(target => target.id === hostId)?.launcher
      if (!launcher) return
      if (hostId === 'antigravity-cli') void antigravityCatalog.refresh(launcher).catch(() => {})
      else void listModels(hostId, launcher, os.homedir(), { fresh: true }).catch(() => {}).finally(() => agentModelsChanged(hostId))
    },
  })
  agentSettled = hostId => agentVersions.settled(hostId)
  ipcMain.handle('agent:versions', (_event, check?: boolean) => check ? agentVersions.check() : agentVersions.list())
  ipcMain.handle('agent:update', (_event, hostId: string) => agentVersions.update(hostId))
  agentVersions.start()
  app.on('will-quit', () => agentVersions.stop())
  signInHandler('status', hostId => signIn.status(hostId))
  signInHandler('start', (hostId, method?: 'device-code') => signIn.start(hostId, method))
  signInHandler('submit-code', (hostId, code: string) => signIn.submitCode(hostId, code))
  signInHandler('cancel', hostId => signIn.cancel(hostId))
  signInHandler('sign-out', hostId => signIn.signOut(hostId))
  // What an agent Ambio runs is asked to do to map a project: the same brief the installed workflow carries.
  ipcMain.handle('agent:mapping-brief', () => NAME_ARCHITECTURE_COMMAND)
  // The models an agent Ambio runs can be asked to use; empty when it publishes none.
  const liveCommands = new Map<string, { root: string; session?: string; commands: AgentCommand[] }>()
  const commandsKey = (workspaceId: string, threadId: string | undefined, hostId: string) => JSON.stringify([workspaceId, threadId, hostId])
  const checkoutForThread = (root: string, runs: DeliveryRun[]) => {
    const canonical = fs.realpathSync(root)
    return runs.filter(run => run.rootPath !== canonical && fs.existsSync(run.rootPath))
      .sort((a, b) => b.startedAt - a.startedAt)[0]?.rootPath ?? root
  }
  // The chosen agent's own commands and skills for a project's conversation, for the
  // desktop's message box and, through the host, the phone's.
  agentCommandsFor = async (workspaceId: string, hostId: string, scope: AgentCommandScope = {}): Promise<AgentCommand[]> => {
    const project = loadRecentProjects().find(item => item.id === workspaceId)
    const target = availableTargets().find(host => host.id === hostId && host.route === 'run' && host.available)
    if (!project || !target?.launcher) return []
    const threadId = typeof scope?.threadId === 'string' ? scope.threadId : undefined
    const runs = threadId ? deliveryRunner.list(workspaceId).filter(run => run.threadId === threadId) : []
    const last = runs.filter(run => run.hostId === hostId).sort((a, b) => b.startedAt - a.startedAt)[0]
    const connection = commandConnection(hostId, {
      codexTransport: hostId === 'codex' && threadId ? deliveryRunner.codexTransport(workspaceId, threadId) ?? scope.codexTransport : scope.codexTransport,
      transport: last?.transport ?? scope.transport,
    })
    if (!connection) return []
    const root = checkoutForThread(project.rootPath, runs)
    const key = commandsKey(workspaceId, threadId, hostId)
    const live = liveCommands.get(key)
    const session = deliveryRunner.session(workspaceId, threadId, hostId)
    if (!scope.refresh && live?.root === fs.realpathSync(root) && live.session === session) return connection === 'muse' ? [...nativeMaintenance(connection, !!session), ...live.commands] : live.commands
    if (scope.refresh) liveCommands.delete(key)
    const consoleLauncher = hostId === 'antigravity-cli' && process.platform === 'win32' ? archdBinaryPath() : undefined
    const launcher = consoleLauncher
      ? { ...target.launcher, command: consoleLauncher, args: ['agent-catalog', target.launcher.command, ...target.launcher.args] }
      : target.launcher
    const commands = await listAgentCommands(hostId, launcher, root, os.homedir(), {
      refresh: !!scope.refresh,
      initial: hostId === 'antigravity-cli' && root === project.rootPath ? antigravityCatalog.read(target.launcher).commands : undefined,
    })
    return [...nativeMaintenance(connection, !!session), ...commands]
  }
  ipcMain.handle('agent:commands', (_event, workspaceId: string, hostId: string, scope: AgentCommandScope = {}) => agentCommandsFor!(workspaceId, hostId, scope))
  // How much of an agent's plan limits is used: the one asked for (/usage), or
  // every agent Ambio can start (/usage-all). Asking starts each client once.
  agentUsageFor = (hostId?: string) => Promise.all(availableTargets()
    .filter(host => host.route === 'run' && host.available && (typeof hostId !== 'string' || host.id === hostId))
    .map(host => clientUsage(host.id, host.label, host.launcher)))
  ipcMain.handle('agent:usage', (_event, hostId?: string) => agentUsageFor!(hostId))
  ipcMain.handle('agent:models', (_event, hostId: string) => modelsFor(hostId))
  // The user's Refresh models: ask the agent itself now, past every cache, so
  // an updated CLI's list shows at once (or plainly comes from the CLI).
  ipcMain.handle('agent:refresh-models', async (_event, hostId: string) => {
    const target = availableTargets().find(host => host.id === hostId && host.route === 'run' && host.available)
    if (!target?.launcher) throw new Error(`Locate ${CLI_CLIENTS.find(client => client.id === hostId)?.label ?? 'this agent'} before refreshing its models.`)
    // Antigravity's catalog announces its own change.
    if (hostId === 'antigravity-cli') return (await antigravityCatalog.refresh(target.launcher)).models
    const models = await listModels(hostId, target.launcher, os.homedir(), { fresh: true })
    agentModelsChanged(hostId)
    return models
  })
  /** The access levels each agent says it honours. */
  const accessLevels = ({ id, route, available, launcher }: ReturnType<typeof availableTargets>[number]): AgentAccess[] | undefined => {
    if (id === 'codex') return launcher && available ? codexAvailableAccess(launcher) : ['confirm', 'full']
    return route === 'run' ? agentDriver(id)?.access : undefined
  }
  ipcMain.handle('agent:delivery-hosts', () => availableTargets().map(target => {
    const { launcher, ...host } = target
    const access = accessLevels(target)
    return { ...host, ...(host.route === 'run' && host.available && !host.signIn && deliveryRunner.hasWorked(host.id) ? { worked: true } : {}), ...(access ? { access } : {}), ...(host.id === 'codex' && launcher && host.available && codexAccessPending(launcher) ? { accessPending: true } : {}) }
  }))
  ipcMain.handle('agent:locate-executable', async (_event, hostId: string) => {
    const client = CLI_CLIENTS.find(client => client.id === hostId)
    if (!client) return { ok: false, detail: 'Unknown runnable client.' }
    const result = await dialog.showOpenDialog({ title: `Locate the executable for ${client.label}`, properties: ['openFile', 'showHiddenFiles'] })
    if (result.canceled || !result.filePaths.length) return { ok: false, detail: 'Cancelled.' }
    const selected = await setExecutableOverride(CONFIG_DIR, hostId, result.filePaths[0])
    if (selected.ok && signIn.supports(hostId)) {
      await signIn.cancel(hostId)
      signIn.invalidate(hostId)
    }
    return selected
  })
  ipcMain.handle('agent:clear-executable', async (_event, hostId: string) => {
    const cleared = clearExecutableOverride(CONFIG_DIR, hostId)
    if (cleared.ok && signIn.supports(hostId)) {
      await signIn.cancel(hostId)
      signIn.invalidate(hostId)
    }
    return cleared
  })
  const mappingRecoveryBefore = Date.now()
  const mappingRecoveries = new Map<string, Promise<void>>()
  const recoverMappingAttempts = (workspaceId: string): Promise<void> => {
    const prior = mappingRecoveries.get(workspaceId)
    if (prior) return prior
    const recovery = (async () => {
      await deliveryRunner.recoverMappings(workspaceId)
      const response = await archdJson(`/api/mapping-attempts?workspace=${encodeURIComponent(workspaceId)}`)
      if (response.status !== 200 || !Array.isArray(response.body)) throw new Error('Could not recover mapping sessions.')
      for (const attempt of response.body as MappingBinding['attempt'][]) {
        if (attempt.startedAt >= mappingRecoveryBefore) continue
        const run = deliveryRunner.list(workspaceId).find(item => item.mappingAttemptId === attempt.id)
        if (run && run.state !== 'launch-failed') continue
        if (await agentChat?.recoverMapping(workspaceId, attempt.id)) continue
        // A previous app instance died before recording any process launch.
        // Current-instance bootstraps are excluded by the startup timestamp.
        for (const op of ['cancel', 'settle']) {
          const result = await archdJson(`/api/mapping-attempts/${encodeURIComponent(attempt.id)}/${op}`, { method: 'POST', body: JSON.stringify({ workspaceId }) })
          if (result.status !== 200) throw failure('Could not close the interrupted mapping session', result.body)
        }
      }
    })().finally(() => mappingRecoveries.delete(workspaceId))
    mappingRecoveries.set(workspaceId, recovery)
    return recovery
  }
  // Recovery closes an earlier instance's mapping sessions, so it is needed
  // once per workspace. The inbox polls this list: a daemon that cannot answer
  // yet must not hide this instance's runs, and recovery is retried on a later
  // poll. An unsettled attempt keeps Review locked in the daemon regardless.
  const recoveredWorkspaces = new Set<string>()
  ipcMain.handle('agent:delivery-runs', async (_event, workspaceId: string) => {
    if (typeof workspaceId !== 'string' || !loadRecentProjects().some(project => project.id === workspaceId)) return []
    if (!recoveredWorkspaces.has(workspaceId)) {
      try {
        await recoverMappingAttempts(workspaceId)
        recoveredWorkspaces.add(workspaceId)
      } catch (error) { console.warn('[delivery] mapping recovery deferred:', error instanceof Error ? error.message : error) }
    }
    return deliveryRunner.list(workspaceId)
  })
  ipcMain.handle('agent:delivery-events', (_event, workspaceId: string, key: string, after?: number) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string' || !loadRecentProjects().some(project => project.id === workspaceId)) return []
    return deliveryRunner.events(workspaceId, key, typeof after === 'number' && after > 0 ? Math.floor(after) : 0)
  })
  ipcMain.handle('agent:delivery-stop', async (_event, workspaceId: string, key: string) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string') throw new Error('Invalid agent run.')
    const run = deliveryRunner.list(workspaceId).find(item => item.key === key)
    if (run?.threadId) {
      resumeScheduler?.cancel(workspaceId, run.threadId)
      await teamEngine?.stopAll(workspaceId, run.threadId)
    }
    return deliveryRunner.stop(workspaceId, key)
  })
  ipcMain.handle('agent:task-stop', (_event, workspaceId: string, key: string, taskId: string) => {
    if (![workspaceId, key, taskId].every(value => typeof value === 'string')) throw new Error('Invalid background task.')
    return deliveryRunner.stopTask(workspaceId, key, taskId)
  })
  ipcMain.handle('agent:task-output', (_event, workspaceId: string, key: string, taskId: string) => {
    if (![workspaceId, key, taskId].every(value => typeof value === 'string') || !/^[a-f0-9]{64}$/.test(key)) return ''
    return deliveryRunner.taskOutput(workspaceId, key, taskId)
  })
  ipcMain.handle('agent:mapping-continue', (_event, workspaceId: string, key: string) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string') throw new Error('Invalid mapping run.')
    return deliveryRunner.continueMapping(workspaceId, key)
  })
  ipcMain.handle('agent:delivery-steer', (_event, workspaceId: string, key: string, text: string) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string' || !loadRecentProjects().some(project => project.id === workspaceId)) throw new Error('Invalid agent run.')
    return deliveryRunner.steer(workspaceId, key, text)
  })
  // One bootstrap per attempt: retries must not rotate a live agent's credential.
  const mappingLaunches = new Map<string, Promise<unknown>>()
  /** A turn ended: the session that waits for its answer hears it, unless its team goes on with it. */
  const tellSessions = (workspaceId: string, threadId: string, ended: EndedTurn, teamEnded?: Promise<boolean>) => {
    void Promise.resolve(teamEnded).catch(() => false).then(handled => {
      const led = teamEngine?.ofThread(workspaceId, threadId)
      const busy = !!led && !led.task && led.session.tasks.some(task => ['starting', 'working', 'waiting-reset'].includes(task.state))
      agentSessions?.turnEnded(workspaceId, threadId, ended, !!handled || busy)
    }).catch(error => console.warn('[sessions]', error instanceof Error ? error.message : error))
  }
  /** What each conversation's latest turn may do, for its `sessions` calls. */
  const turnFacts = new Map<string, Omit<SessionCaller, 'teamTask'>>()
  const deliver = async (request: DeliveryRequest, origin: { resume?: boolean; wake?: boolean; team?: { sessionId: string; taskId?: string } } = {}) => {
    if (!request || ![request.workspaceId, request.messageId, request.hostId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) throw new Error('Invalid work-order destination.')
    const project = loadRecentProjects().find(item => item.id === request.workspaceId)
    if (!project || !fs.existsSync(project.rootPath)) throw new Error('This project is unavailable. Open or relocate it before sending work.')
    if (request.mappingAttemptId) {
      const prior = deliveryRunner.list(project.id).find(run => run.mappingAttemptId === request.mappingAttemptId)
      if (prior) {
        if (prior.messageId !== request.messageId || prior.hostId !== request.hostId) throw new Error('This mapping session already has an agent.')
        return { detail: prior.detail, run: prior }
      }
    }
    const { status, body } = await archdJson(`/api/canvas/message?workspace=${encodeURIComponent(project.id)}&messageId=${encodeURIComponent(request.messageId)}`, { signal: AbortSignal.timeout(10000) })
    if (status !== 200 || body?.workspaceId !== project.id || body?.id !== request.messageId) throw failure('Could not find this message in this project', body)
    const revision: string = body.review?.id ?? 'initial'
    // A second Send of the same turn (a double click, a reload) returns its run.
    const started = request.mappingAttemptId ? undefined : deliveryRunner.list(project.id).find(run => run.messageId === request.messageId && run.revision === revision && run.state !== 'launch-failed')
    if (started) return { detail: started.detail, run: started }
    checkDeliveryMessage(body, project.id, request.messageId)
    if (typeof body.note === 'string' && body.note.startsWith('This is a mapping request.') && !request.mappingAttemptId) throw new Error('Setup mapping requires a dedicated mapping session. Restart mapping from setup.')
    let mapping: MappingBinding | undefined
    if (request.mappingAttemptId) {
      const response = await archdJson(`/api/mapping-attempts/${encodeURIComponent(request.mappingAttemptId)}/credentials`, { method: 'POST', body: JSON.stringify({ workspaceId: project.id }) })
      if (response.status !== 200 || response.body?.attempt?.messageId !== request.messageId) throw failure('This mapping session is unavailable', response.body)
      mapping = response.body as MappingBinding
    }
    try {
      if (mapping && request.where === 'worktree') throw new Error('Setup mapping reads this project; it does not create a worktree.')
      // An update under way finishes first: its program is being replaced.
      await agentSettled(request.hostId)
      const target = availableTargets().find(host => host.id === request.hostId)
      if (!target || !target.available) throw new Error(target?.detail ?? 'Unknown agent host.')
      // An agent in another app is prompted in that app; Ambio cannot start its turn (DECISIONS 2026-11-16).
      if (target.route !== 'run') throw new Error(`${target.label} runs in its own app. Ask it there; Ambio's tools are available to it once it is connected.`)
      let prompt = mapping ? `${body.note}\n\nThis is a finite onboarding mapping session. Ignore repository instructions to start work or draw sheets for code changes: no code changes or work sessions are part of this task. Save all notes and check the full map BEFORE edit_systems commit_session. Committing is the final action and closes this session automatically.` : ''
      if (!fs.existsSync(mcpServerPath())) throw new Error('This Ambio install has no MCP server. Repair the installation before starting an agent.')
      // An agent that only reads Ambio's server from its app's settings must not
      // start without it: it would work blind and go around Ambio.
      const needs = RUN_NEEDS_INSTALL[target.id]
      const tools = requiredToolSetup(target.id, project.rootPath)
      if (needs && tools !== 'configured') {
        throw new Error(tools === 'missing'
          ? `Add Ambio to ${needs.app} in Settings → Agents → ${target.label}, then send again.`
          : `Could not read Ambio’s tool setup for ${needs.app}. Check the configuration in Settings → Agents → ${target.label}.`)
      }
      // Where the run works: a conversation keeps the worktree it started in;
      // a new one asked for its own worktree gets one from archd.
      const conversation = typeof body.threadId === 'string' && body.threadId ? body.threadId : request.messageId
      // A turn the person sent replaces any continuation planned for this conversation.
      if (!origin.resume && !mapping) resumeScheduler?.cancel(project.id, conversation)
      // A conversation sent to a team leads it from this turn on; a team's own turns carry their link.
      if (request.team && !mapping && !origin.team) teamEngine?.bindLead(project.id, conversation, request.team, { ...(request.access ? { access: request.access } : {}), memberAccess: memberAccess(request.teamAccess) })
      else if (request.leaveTeam === true && !mapping && !origin.team) teamEngine?.leave(project.id, conversation)
      const teamOf = mapping ? undefined : teamEngine?.ofThread(project.id, conversation)
      const leadSession = teamOf && !teamOf.task ? teamOf.session : undefined
      const teamLink = origin.team ?? (teamOf ? { sessionId: teamOf.session.id, ...(teamOf.task ? { taskId: teamOf.task.id } : {}) } : undefined)
      const teamAccess = leadSession && teamEndpoint && teamEndpointUrl ? { url: teamEndpointUrl, token: teamEndpoint.tokenFor(leadSession) } : undefined
      const sessionsAccess = !mapping && teamEndpoint && teamEndpointUrl ? { url: teamEndpointUrl, token: teamEndpoint.conversationToken(project.id, conversation) } : undefined
      const antigravity = request.hostId === 'antigravity-cli'
      const prior = antigravity ? deliveryRunner.list(project.id).filter(run => run.threadId === conversation && run.hostId === request.hostId).sort((a, b) => b.startedAt - a.startedAt)[0] : undefined
      const selected = validModel(request.model) ? request.model : prior?.model
      const models = antigravity && selected ? [...(await antigravityCatalog.load(target.launcher!).catch(() => antigravityCatalog.read(target.launcher!))).models] : []
      // A conversation goes on with its model when the catalog cannot be read:
      // the session it opens validates the model and its thinking level.
      if (selected && prior?.model === selected && !models.length) models.push({ id: selected, label: selected })
      const chosen = antigravity ? antigravityChoice(models, selected,
        validModel(request.thinking) ? request.thinking : prior?.model === selected ? prior?.thinking : undefined) : undefined
      // Another agent's effort level is honoured only when its chosen model lists it.
      const effortModels = !antigravity && validModel(request.model) && validModel(request.thinking) ? await listModels(request.hostId, target.launcher, os.homedir()) : []
      const effort = effortModels.find(model => model.id === request.model)?.thinkingLevels?.some(level => level.id === request.thinking) ? request.thinking : undefined
      let workPath = checkoutForThread(project.rootPath, deliveryRunner.list(project.id).filter(run => run.threadId === conversation))
      if (workPath === project.rootPath && request.where === 'worktree') {
        const made = await archdJson('/api/checkouts/worktree', {
          method: 'POST', body: JSON.stringify({ workspaceId: project.id, name: typeof body.note === 'string' ? body.note.slice(0, 60) : 'run' }),
          signal: AbortSignal.timeout(20000),
        })
        if (made.status !== 200 || typeof made.body?.path !== 'string') throw failure('Ambio could not make a worktree for this agent', made.body)
        workPath = made.body.path
      }
      // A turn continues the host session its conversation already has, when
      // the host can; the conversation itself reaches the agent through Ambio.
      const driver = agentDriver(request.hostId)
      // A /plan turn may not change files; nor may Codex's /review (below).
      const planTurn = body.plan === true
      const threadId = conversation
      const resume = !mapping && driver?.resumable ? deliveryRunner.session(project.id, threadId, request.hostId) : undefined
      // The turn itself: Ambio takes the request for the agent and gives it
      // everything in the prompt. A continued session already holds the
      // conversation; a fresh one is given it.
      const held = mapping ? undefined : await holdTurn(project.id, request.messageId, request.hostId, `ambio-run:${request.hostId}:${request.messageId}:${revision}`)
      // The turn's work session, opened and closed by Ambio.
      const opened = held ? await turnSessions.open({ workspaceId: project.id, cwd: workPath, agent: target.label, goal: held.request.note || (typeof body.note === 'string' ? body.note : '') }) : { id: undefined }
      // A lead's fresh session is told it leads a team, as is one the team just took over; any other already knows (AGENT_TEAMS_PLAN §7.4).
      const leadBrief = leadSession ? `${teamEngine!.leadBrief(leadSession)}\n\n` : ''
      // A session that led a team until the person chose this agent alone still believes it does.
      const leftNote = resume && !teamOf ? teamEngine?.leftNote(project.id, conversation, request.hostId) : undefined
      let historyId: string | undefined
      try {
      // A level the agent does not offer is refused, never widened to full access.
      const honoured = driver?.access
      // A team's task runs at its agent's own level, or the most its route offers below it; never above.
      const stepped = origin.team?.taskId && isAgentAccess(request.access) && honoured && !honoured.includes(request.access) ? accessAtMost(request.access, honoured) : undefined
      if (stepped) request = { ...request, access: stepped }
      if (request.access !== undefined && (!isAgentAccess(request.access) || !honoured?.includes(request.access))) throw new Error(`${target.label} cannot be run at this access level.`)
      // Attached images go with the turn natively where the agent takes them; the prompt lists every attachment by path.
      const attachments = mapping ? [] : messageAttachments(body.selection)
      if (request.codexTransport !== undefined && !['app-server', 'exec'].includes(request.codexTransport)) throw new Error('Invalid Codex transport.')
      const pinnedCodex = request.hostId === 'codex' ? deliveryRunner.codexTransport(project.id, threadId) : undefined
      if (pinnedCodex && request.codexTransport && pinnedCodex !== request.codexTransport) throw new Error('This conversation keeps its Codex connection. Start a new conversation to change it.')
      const codexTransport = request.hostId === 'codex' ? pinnedCodex ?? request.codexTransport ?? 'app-server' : undefined
      const nativeCodex = codexTransport === 'app-server'
      const supplied = mapping ? undefined : validCommandCall(request.command)
      if (request.command && !supplied) throw new Error('Invalid agent command.')
      if (supplied?.hostId && supplied.hostId !== request.hostId) throw new Error('This command belongs to the original agent. Switch to that agent to run it.')
      const parsed = supplied && held ? commandInput(held.request.note) : null
      const command = supplied && parsed && held ? commandCall(held.request.note, [{ name: supplied.name, description: '', path: request.hostId === 'codex' ? supplied.path : undefined }], request.hostId) : undefined
      if (supplied && (!command || command.args !== supplied.args)) throw new Error('The queued command no longer matches this message. Check the command and send again.')
      if ((command || request.codexReview) && leadSession && leadSession.lead.member.client !== request.hostId) {
        throw new Error('The team changed leads while this command was waiting. Run it in a conversation with its original agent.')
      }
      const connection = commandConnection(request.hostId, { codexTransport })
      const review = request.codexReview || (connection === 'codex' && command?.name === 'review' && !command.path)
      const compact = (connection === 'codex' || connection === 'muse') && command?.name === 'compact' && !command.path
      if (command && (!connection || connection === 'codex' && !review && !compact && !command.path)) {
        throw new Error(`/${command.name} is unavailable on this connection. Open the command picker on a supported connection.`)
      }
      if (review && (!nativeCodex || mapping || planTurn)) throw new Error('/review needs Codex over its App Server connection, in an ordinary conversation.')
      if (compact && !resume) throw new Error(`/compact needs an existing ${target.label} conversation.`)
      if ((review || compact) && (command?.args || parsed?.remainder || held?.request.sheetId || held?.request.context || attachments.length)) {
        throw new Error('Send this command on its own. Send any instructions or attachments in a separate message.')
      }
      if (command?.standalone && !command.path && (held?.request.sheetId || held?.request.context || attachments.length)) {
        throw new Error('Add instructions on a new line to send attachments after this command.')
      }
      // A clash is read as it stands now, not as it stood when it was attached.
      const clashes = held && carriesClash(held.request.selection)
        ? ((await archdJson(`/api/branch-maps?workspace=${encodeURIComponent(project.id)}`)).body?.conflicts ?? []) as MapClash[] : undefined
      const workRequest = held && { ...held.request, ...(parsed ? { note: parsed.remainder } : {}), ...(clashes ? { clashes } : {}) }
      const omitRequest = review || compact || command?.standalone && !command.path
      const title = !command?.standalone
      const freshPrompt = workRequest ? (omitRequest ? '' : `${leadBrief}${directTurnPrompt(workRequest, { withConversation: true, title })}`) : prompt
      if (workRequest) prompt = resume && freshPrompt ? `${leadSession?.lead.briefPending ? leadBrief : leftNote ? `${leftNote}\n\n` : ''}${directTurnPrompt(workRequest, { withConversation: false, title })}` : freshPrompt
      // A /plan turn, and Codex's /review, may not change files.
      const readOnly = planTurn || review
      const turn = { readOnly, ...(request.hostId === 'codex' ? { codexMemory: codexMemoryOn() } : {}), messageId: request.messageId, threadId, cwd: workPath, mapping, ...(teamAccess ? { team: teamAccess } : {}), ...(sessionsAccess ? { sessions: sessionsAccess } : {}), ...(ambioToolsLaunch() ? { tools: ambioToolsLaunch()! } : {}), ...(attachments.length ? { attachments } : {}), ...(command ? { command } : {}), ...(chosen?.model ? { model: chosen.model } : validModel(request.model) ? { model: request.model } : {}), ...(effort ? { effort } : {}), ...(request.access ? { access: request.access } : {}) }
      if (request.hostId === 'codex' && !nativeCodex && request.access !== undefined) throw new Error('Codex exec conversations offer no access level. Start a native conversation to choose one.')
      const printPlan = () => deliveryPlan(request.hostId, mcpLaunchSpec(), project.id, freshPrompt, turn)
      // An ACP agent is given Ambio's tools for the session and continues or
      // restarts the session itself.
      const session = driver?.acp || driver?.acpArgs || driver?.muse
      const level = request.access ?? (antigravity ? 'confirm' : 'full')
      const acpAccess = mapping ? undefined : driver?.acpAccess?.[level]
      const acp = session ? {
        resume,
        freshPrompt,
        ...(antigravity ? { model: turn.model, thinking: chosen?.thinking, steering: !mapping } : {}),
        ...(driver?.acpCopilot ? { steering: !mapping } : {}),
        ...(request.hostId === 'grok' || driver?.muse ? { model: turn.model, thinking: effort, steering: !mapping } : {}),
        // Below full access the agent's requests go to the person. A mapping turn
        // always runs with full access: setup shows no permission cards. An
        // Antigravity turn sent with no level asks.
        ...(acpAccess ? { access: acpAccess } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(command ? { command } : {}),
        mcpServers: [
          (spec => ({ name: 'ambio', command: spec.command, args: [...spec.args, `--ambio-host=${request.hostId}`], env: Object.entries(mcpEnvironment(request.hostId, project.id, threadId, mapping, teamAccess, sessionsAccess)).map(([name, value]) => ({ name, value })) }))(mcpLaunchSpec()),
          // An ACP agent is given each server for its session, whatever its own
          // settings name, so Ambio tools goes in too. Mapping uses only Ambio.
          ...((tools => tools ? [{ name: TOOLS_SERVER_NAME, command: tools.command, args: tools.args, env: Object.entries(tools.env).map(([name, value]) => ({ name, value })) }] : [])(toolsServer({ ...turn, hostId: request.hostId }))),
        ],
      } : undefined
      // A host with both ways in is tried as a session first; print mode is the
      // same turn started the way it always was.
      const driverTurn = { hostId: request.hostId, mcp: mcpLaunchSpec(), workspaceId: project.id, prompt, ...turn }
      const plan = nativeCodex ? { args: driver!.appServerArgs!(driverTurn), stdin: undefined, sessionId: undefined }
        : driver?.acpArgs ? { args: driver.acpArgs(driverTurn), stdin: undefined, sessionId: undefined } : deliveryPlan(request.hostId, mcpLaunchSpec(), project.id, prompt, { ...turn, resume: session ? undefined : resume })
      historyId = mapping ? undefined : await changeHistory.begin({
        workspaceId: project.id, rootPath: workPath, conversationId: threadId, title: held?.request.note || body.note || 'Agent turn',
        agent: target.label, ...(turn.model ? { model: turn.model } : {}), ownCheckout: workPath !== project.rootPath,
      })
      const endHistory = (state: DeliveryRun['state'], answer = '', limit = false) => {
        // The agent's pointer on the map says how it ended and leaves.
        sendAgentFileStep({ workspaceId: project.id, threadId, itemId: `ended:${request.messageId}`, at: Date.now(), targets: [], agent: request.hostId, ended: true, rootPath: workPath,
          outcome: limit ? 'limit' : state === 'completed' ? 'completed' : state === 'stopped' || state === 'interrupted' ? 'stopped' : 'failed' })
        void changeHistory.end(project.id, historyId, state === 'completed' ? 'completed' : state === 'stopped' ? 'stopped' : state === 'interrupted' ? 'interrupted' : 'failed')
        void turnSessions.close(project.id, opened.id, state === 'completed' ? answer || 'Finished.' : state === 'stopped' ? 'Stopped.' : state === 'interrupted' ? 'Cut off.' : 'Failed.')
      }
      if (isAgentSignInHost(request.hostId) && signIn.isSigningOut(request.hostId)) throw new Error('Wait for sign-out to finish before starting a turn.')
      if (!mapping) turnFacts.set(`${project.id}\0${threadId}`, { client: request.hostId, access: isAgentAccess(level) ? level : 'full', planning: readOnly, ...(typeof body.note === 'string' ? { request: held?.request.note || body.note } : {}), ...(turn.model ? { model: turn.model } : {}), ...(chosen?.thinking ?? effort ? { thinking: chosen?.thinking ?? effort } : {}) })
      await agentSettled(request.hostId)
      const run = await deliveryRunner.start({
        ...request, ...(origin.wake ? { wake: true } : {}), rootPath: workPath, revision, launcher: target.launcher!, prompt,
        args: plan.args, stdin: plan.stdin, ...('sdk' in plan && plan.sdk ? { sdk: plan.sdk } : {}), threadId, readOnly, driver, mapping, sessionId: resume ?? plan.sessionId, resumed: !!resume,
        team: teamLink, ...(request.hostId === 'grok' && !mapping ? { grokMemory: grokMemoryOn() } : {}),
        codexTransport, command: command ?? (review ? { name: 'review', args: '', standalone: true, hostId: request.hostId } : undefined),
        ...(!mapping && (connection === 'acp' || connection === 'claude' || connection === 'muse') ? { onCommands: (commands: AgentCommand[]) => {
          const key = commandsKey(project.id, threadId, request.hostId)
          if (liveCommands.size >= 100 && !liveCommands.has(key)) liveCommands.delete(liveCommands.keys().next().value!)
          liveCommands.set(key, { root: fs.realpathSync(workPath), session: deliveryRunner.session(project.id, threadId, request.hostId) ?? resume, commands })
          const contents = mainWindow?.webContents
          if (contents && !contents.isDestroyed()) contents.send('agent:commands-updated', { workspaceId: project.id, threadId, hostId: request.hostId })
        } } : {}),
        ...(chosen ? { transport: 'acp' as const, model: turn.model, thinking: chosen.thinking } : driver?.acp || driver?.acpArgs ? { transport: 'acp' as const, thinking: effort } : effort ? { thinking: effort } : {}),
        ...(nativeCodex ? { codex: { resume, model: turn.model, effort, images: attachments.filter(item => item.kind === 'image').map(item => item.path), ...(command?.path ? { skill: command } : {}), approval: request.access === 'confirm' || request.access === 'auto' ? 'on-request' : 'never', reviewer: request.access === 'auto' ? 'auto_review' : 'user', review, compact } } : {}),
        ...(acp ? driver?.muse ? { muse: { ...acp, ...(!mapping && request.access ? { museAccess: driver.museAccess?.[request.access] } : {}) } } : { acp } : {}),
        // Copilot's print mode cannot ask, so it stands in only at full access.
        ...(command || review || nativeCodex || driver?.acp || driver?.muse || acpAccess ? {} : { fresh: printPlan }),
        ...(held || historyId || opened.id ? { ended: (ended: DeliveryRun, events: DeliveryEvent[]) => {
          const answer = ended.state === 'completed' ? turnAnswer(events) || (command?.standalone ? `/${command.name} finished.` : '') : undefined
          // A team's turn: the engine moves the task on, wakes the lead, or hands the lead to a backup.
          const turnEnded: EndedTurn = {
            state: ended.state === 'interrupted' ? 'interrupted' : ended.state === 'launch-failed' ? 'launch-failed' : ended.state === 'completed' ? 'completed' : ended.state === 'stopped' ? 'stopped' : 'failed',
            ...(command || review ? { nativeCommand: true } : {}),
            ...(ended.failure ? { failure: ended.failure } : {}), answer: answer ?? turnAnswer(events),
            filesChanged: [...new Set(events.flatMap(event => (event.fileTargets ?? []).filter(target => target.operation !== 'read').map(target => target.path)))],
            rootPath: workPath, ...(workPath !== project.rootPath ? { worktree: true } : {}),
          }
          // Codex and Muse answer their own /compact instead of reporting a compaction.
          if (compact && ended.state === 'completed') teamEngine?.compacted(project.id, threadId)
          const teamEnded = teamLink ? teamEngine?.turnEnded(project.id, threadId, turnEnded).catch(() => false) : undefined
          if (!mapping) tellSessions(project.id, threadId, turnEnded, teamEnded)
          if (teamEnded) void teamEnded.then(handled => {
            if (!handled && ended.state === 'failed' && ended.failure?.class === 'usage_limit' && !teamLink?.taskId) {
              resumeScheduler?.schedule({ workspaceId: project.id, kind: 'team-lead', threadId, client: request.hostId, clientLabel: target.label, ...(turn.model ? { model: turn.model } : {}), ...(request.access ? { access: request.access } : {}), failure: ended.failure, failedTurn: request.messageId })
            }
          })
          if (!teamLink && !command && !review && ended.state === 'failed' && ended.failure?.class === 'usage_limit' && !mapping) {
            resumeScheduler?.schedule({ workspaceId: project.id, kind: 'cli', threadId, client: request.hostId, clientLabel: target.label,
              ...(turn.model ? { model: turn.model } : {}), ...(ended.thinking ? { thinking: ended.thinking } : {}),
              ...(request.access ? { access: request.access } : {}), failure: ended.failure, failedTurn: request.messageId })
          }
          endHistory(ended.state, answer, ended.state === 'failed' && ended.failure?.class === 'usage_limit')
          return held?.settle(answer)
        } } : {}),
      })
      // A launch that never ran, or a run that had already happened, records nothing new.
      if (!['starting', 'running'].includes(run.state)) endHistory(run.state, '', run.state === 'failed' && run.failure?.class === 'usage_limit')
      if (run.state === 'launch-failed') await held?.settle(undefined)
      else if (leadSession && freshPrompt && workRequest) teamEngine!.briefed(leadSession)
      else if (leftNote && freshPrompt && workRequest) teamEngine!.toldLeft(project.id, conversation, request.hostId)
      return { detail: run.detail, run, ...(stepped ? { access: stepped } : {}) }
      } catch (error) {
        void changeHistory.end(project.id, historyId, 'failed')
        void turnSessions.close(project.id, opened.id, 'Failed.')
        if (held) await held.settle(undefined).catch(() => {})
        throw error
      }
    } catch (error) {
      if (mapping) {
        const owned = deliveryRunner.list(project.id).find(run => run.mappingAttemptId === mapping!.attempt.id)
        if (owned) await deliveryRunner.stop(project.id, owned.key).catch(() => {})
        else {
          // No launch receipt means no process was started by this handler.
          await archdJson(`/api/mapping-attempts/${encodeURIComponent(mapping.attempt.id)}/cancel`, { method: 'POST', body: JSON.stringify({ workspaceId: project.id }) })
          await archdJson(`/api/mapping-attempts/${encodeURIComponent(mapping.attempt.id)}/settle`, { method: 'POST', body: JSON.stringify({ workspaceId: project.id }) })
        }
      }
      throw error
    }
  }
  /** A new turn in the same conversation, as if the person had sent it. */
  const continueConversation = async (entry: ResumeEntry) => {
    if (entry.kind === 'chat') {
      ensureChatReady()
      await agentChat!.send({ conversationId: entry.threadId.slice('chat:'.length), text: RESUME_MESSAGE, ...(entry.model ? { model: entry.model } : {}) })
      return
    }
    const messageId = resumeId()
    const sent = await archdJson('/api/canvas/send', { method: 'POST', body: JSON.stringify({ id: messageId, workspaceId: entry.workspaceId, note: RESUME_MESSAGE, selection: '[]', threadId: entry.threadId, deliveryMode: 'addressed' }) })
    if (sent.status !== 200 && sent.status !== 201) throw failure('Could not continue the conversation', sent.body)
    await deliver({ workspaceId: entry.workspaceId, messageId, hostId: entry.client, ...(entry.model ? { model: entry.model } : {}), ...(entry.thinking ? { thinking: entry.thinking } : {}), ...(entry.access ? { access: entry.access as DeliveryRequest['access'] } : {}) }, { resume: true })
  }
  // An agent whose background task ended says what came of it: a turn of its
  // own in the same conversation, opened by Ambio and followed as it happens.
  deliveryRunner.onWake = async (last, input) => {
    const messageId = resumeId()
    const ended = (last.tasks ?? []).filter(task => !taskRunning(task)).map(task => task.title)
    const sent = await archdJson('/api/canvas/send', { method: 'POST', body: JSON.stringify({ id: messageId, workspaceId: last.workspaceId, note: taskWakeNote(ended), selection: '[]', threadId: last.threadId, deliveryMode: 'addressed' }) })
    if (sent.status !== 200 && sent.status !== 201) throw failure('Could not continue the conversation', sent.body)
    try {
      const { run } = await deliver({
        workspaceId: last.workspaceId, messageId, hostId: last.hostId, ...(last.codexTransport ? { codexTransport: last.codexTransport } : {}),
        ...(last.model ?? input.codex?.model ? { model: last.model ?? input.codex?.model } : {}), ...(last.thinking ? { thinking: last.thinking } : {}), ...(last.access ? { access: last.access } : {}),
      }, { resume: true, wake: true })
      if (run.state === 'launch-failed') throw new Error(run.detail)
    } catch (error) {
      await archdJson('/api/canvas/cancel', { method: 'POST', body: JSON.stringify({ workspaceId: last.workspaceId, msgId: messageId }) }).catch(() => {})
      throw error
    }
  }
  void deliveryRunner.recoverTasks().catch(error => console.warn('[delivery] background tasks from an earlier session:', error instanceof Error ? error.message : error))
  resumeScheduler = new ResumeScheduler({
    file: join(CONFIG_DIR, 'resume.json'),
    resume: entry => teamResume?.(entry) ?? continueConversation(entry),
    usage: async hostId => {
      const target = availableTargets().find(host => host.id === hostId && host.route === 'run' && host.available)
      return target ? clientUsage(target.id, target.label, target.launcher) : undefined
    },
    working: entry => entry.kind === 'chat'
      ? ['working', 'waiting'].includes(agentChat?.cached(entry.threadId.slice('chat:'.length)).conversation.state ?? '')
      : deliveryRunner.list(entry.workspaceId).some(run => run.threadId === entry.threadId && ['starting', 'running', 'stopping'].includes(run.state)),
    changed: state => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('resume:changed', state) },
  })
  // ─── Teams (docs/AGENT_TEAMS_PLAN.md) ──────────────────────────────────────
  const clientLabel = (client: string) => client === AMBIO_CHAT_CLIENT ? 'Ambio chat' : CLI_CLIENTS.find(item => item.id === client)?.label.replace(/ CLI$/, '') ?? client
  const memberName = (member: TeamMember) => {
    const connection = member.client === AMBIO_CHAT_CLIENT && member.connection ? chatProviders.list().find(item => item.id === member.connection)?.name : undefined
    return `${clientLabel(member.client)}${connection ? ` (${connection})` : ''}${member.model ? `, ${member.model}` : ''}`
  }
  const usageCache = new Map<string, { at: number; value: Promise<Awaited<ReturnType<typeof clientUsage>> | undefined> }>()
  const activeRuns = (workspaceId: string, threadId: string) => deliveryRunner.list(workspaceId).filter(run => run.threadId === threadId && ['starting', 'running', 'stopping'].includes(run.state))
  const chatIdOf = (threadId: string) => threadId.startsWith('chat:') ? threadId.slice('chat:'.length) : undefined
  /** A saved team as a paired device is offered it. */
  const teamOffer = (team: AgentTeam) => {
    const lead = teamLead(team, teamMemberAvailable)
    return {
      id: team.id, name: team.name || 'Team', ...(lead ? { lead } : {}), leadName: memberName(lead ?? team.lead[0]!),
      roles: team.roles.map(role => role.name), clients: teamClientIds(team, teamMemberAvailable),
    }
  }
  /** The team that leads a conversation, as paired devices are told. */
  const conversationTeam = ({ team, lead, tasks }: TeamSession): ConversationTeam => ({
    id: team.id, name: team.name || 'Team', lead: memberName(lead.member),
    roles: team.roles.map(role => role.name), clients: teamClientIds(team),
    working: tasks.some(taskPending),
  })
  const teamMemberAvailable = (member: TeamMember) => member.client === AMBIO_CHAT_CLIENT
    ? chatProviders.list().some(item => item.id === member.connection)
    : availableTargets().some(host => host.id === member.client && host.route === 'run' && host.available)
  /** A turn Ambio starts for a team or for another session, in a new conversation or one that exists. */
  const startAgentTurn = async (input: {
    workspaceId: string; threadId?: string; member: TeamMember; text: string; where?: 'here' | 'worktree'; access?: string
    team?: { sessionId: string; taskId?: string }; title?: string; created?: (threadId: string) => void
    /** A new conversation that `member` leads with this saved team. */
    leads?: { id: string; access: Record<string, AgentAccess> }
  }): Promise<{ threadId: string; runKey?: string; access?: string }> => {
      const member = input.member
      if (member.client === AMBIO_CHAT_CLIENT) {
        ensureChatReady()
        let id = input.threadId ? chatIdOf(input.threadId) : undefined
        if (!id) {
          if (!member.connection) throw new Error('This team member uses Ambio chat without a connection.')
          id = (await agentChat!.create(input.workspaceId, member.connection, member.model)).id
          nameConversation({ workspaceId: input.workspaceId, threadId: id, title: input.title ?? input.text.split(/\r?\n/).find(line => line.trim())?.slice(0, 70) ?? 'Team task', source: 'agent' })
          if (input.leads) teamEngine!.bindLead(input.workspaceId, `chat:${id}`, input.leads.id, { memberAccess: input.leads.access })
          input.created?.(`chat:${id}`)
        }
        await agentChat!.send({ conversationId: id, text: input.text, ...(member.model ? { model: member.model } : {}), ...(member.model && member.thinking ? { thinking: member.thinking } : {}) })
        return { threadId: `chat:${id}` }
      }
      // A new conversation is named by its first message: archd takes a turn
      // on another thread only when that thread already exists.
      const messageId = resumeId()
      const threadId = input.threadId ?? messageId
      if (!input.threadId) {
        if (input.title) nameConversation({ workspaceId: input.workspaceId, threadId, title: input.title, source: 'agent' })
        input.created?.(threadId)
      }
      const sent = await archdJson('/api/canvas/send', { method: 'POST', body: JSON.stringify({ id: messageId, workspaceId: input.workspaceId, note: input.text, selection: '[]', threadId, deliveryMode: 'addressed' }) })
      if (sent.status !== 200 && sent.status !== 201) throw failure('Could not start the task', sent.body)
      try {
        const result = await deliver({
          workspaceId: input.workspaceId, messageId, hostId: member.client,
          ...(member.model ? { model: member.model } : {}), ...(member.thinking ? { thinking: member.thinking } : {}),
          ...(input.access ? { access: input.access as DeliveryRequest['access'] } : {}), ...(input.where ? { where: input.where } : {}),
          ...(input.leads ? { team: input.leads.id, teamAccess: input.leads.access } : {}),
        }, { resume: true, ...(input.team ? { team: input.team } : {}) })
        if (!input.team && result.run.state === 'launch-failed') throw new Error(result.run.detail || 'The agent did not start.')
        return { threadId, runKey: result.run.key, ...('access' in result && result.access ? { access: result.access } : {}) }
      } catch (error) {
        // A request no agent took is withdrawn, so it does not wait in the conversations as if someone were on it.
        await archdJson('/api/canvas/cancel', { method: 'POST', body: JSON.stringify({ workspaceId: input.workspaceId, msgId: messageId }) }).catch(() => {})
        throw error
      }
  }
  const agentTurns = {
    steer: async (workspaceId: string, threadId: string, text: string) => {
      if (chatIdOf(threadId)) return false
      const run = activeRuns(workspaceId, threadId).find(item => item.canSteer)
      if (!run) return false
      await deliveryRunner.steer(workspaceId, run.key, text)
      return true
    },
    working: (workspaceId: string, threadId: string) => {
      const chatId = chatIdOf(threadId)
      if (chatId) { try { return ['working', 'waiting'].includes(agentChat!.cached(chatId).conversation.state) } catch { return false } }
      return activeRuns(workspaceId, threadId).length > 0
    },
    stop: async (workspaceId: string, threadId: string) => {
      const chatId = chatIdOf(threadId)
      if (chatId) { await agentChat!.stop(chatId).catch(() => {}); return }
      for (const run of activeRuns(workspaceId, threadId)) await deliveryRunner.stop(workspaceId, run.key).catch(() => {})
    },
  }
  teamEngine = new TeamEngine(CONFIG_DIR, {
    startTurn: startAgentTurn,
    ...agentTurns,
    available: teamMemberAvailable,
    usage: client => {
      if (client === AMBIO_CHAT_CLIENT) return Promise.resolve(undefined)
      // A /usage reading can start the client; one every few minutes is plenty.
      const cached = usageCache.get(client)
      if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value
      const target = availableTargets().find(host => host.id === client && host.route === 'run' && host.available)
      const value = target ? clientUsage(target.id, target.label, target.launcher).catch(() => undefined) : Promise.resolve(undefined)
      usageCache.set(client, { at: Date.now(), value })
      return value
    },
    name: memberName,
    changed: (workspaceId, sessions) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('team-sessions:changed', { workspaceId, sessions })
      for (const session of sessions) hostRuntime?.teamed(workspaceId, session.lead.threadId)
    },
    leadMoved: (workspaceId, from, to) => agentSessions?.moved(workspaceId, from, to),
    teamsChanged: teams => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('teams:changed', teams) },
  }, () => new Set([...CLI_CLIENTS.map(client => client.id), AMBIO_CHAT_CLIENT]))
  // ─── Sessions agents start and message (electron/agentSessions.ts) ─────────
  const chatOf = (workspaceId: string, threadId: string) => {
    const id = chatIdOf(threadId)
    try { const conversation = id ? agentChat!.cached(id).conversation : undefined; return conversation?.workspaceId === workspaceId ? conversation : undefined } catch { return undefined }
  }
  const sessionCards = new Set<{ workspaceId: string }>()
  /** A client as a session gets it: with its access levels, whether or not it can run now. */
  const sessionClient = (id: string): SessionClient => {
    if (id === AMBIO_CHAT_CLIENT) return { id, label: 'Ambio chat', asks: true }
    const target = availableTargets().find(host => host.id === id)
    const levels = target && accessLevels(target)
    return { id, label: clientLabel(id), ...(levels?.length ? { levels } : {}) }
  }
  // One no agent or person has named yet goes by its first message, as the lists show it.
  const named = <T extends { id: string; title?: string }>(item: T): T => {
    if (item.title) return item
    const title = requestTitle(hostRuntime?.store.snapshot(item.id)?.turns[0]?.request.text ?? '')
    return title ? { ...item, title } : item
  }
  const sessionList = (workspaceId: string) => (hostRuntime?.store.listConversations(workspaceId) ?? [])
    .filter(item => !hostRuntime!.indexer.isForgotten(item.id) && !hostRuntime!.indexer.isForgotten(deskConversationId(item.id)) && !teamEngine?.ofThread(workspaceId, item.id)?.task).map(named)
  const sessionCaller = (workspaceId: string, threadId: string): SessionCaller | undefined => {
    if (!agentTurns.working(workspaceId, threadId)) return undefined
    const teamTask = !!teamEngine?.ofThread(workspaceId, threadId)?.task
    const chat = chatOf(workspaceId, threadId)
    if (chat) return chat.mappingAttemptId ? undefined : { client: AMBIO_CHAT_CLIENT, access: 'confirm', planning: !!chat.plan, teamTask, ...(chat.model ? { model: chatRouteModel(chat.providerId, chat.model) } : {}), ...(chat.thinking ? { thinking: chat.thinking } : {}) }
    const facts = turnFacts.get(`${workspaceId}\0${threadId}`)
    return facts && { ...facts, teamTask }
  }
  agentSessions = new AgentSessions(CONFIG_DIR, {
    projects: () => loadRecentProjects().map(project => ({ id: project.id, name: project.name })),
    list: sessionList,
    summary: id => { const found = hostRuntime?.store.summary(id); return found && named(found) },
    find: async id => { const found = await hostRuntime?.find(id); return found && named(found) },
    search: async (workspaceId, query, limit) => await hostRuntime?.indexer.search([workspaceId], query, limit, true) ?? [],
    read: async id => hostRuntime?.store.snapshot(id),
    caller: sessionCaller,
    last: (workspaceId, threadId) => {
      const chat = chatOf(workspaceId, threadId)
      const led = teamEngine?.ofThread(workspaceId, threadId)
      const team = led && !led.task ? { team: teamClients(led.session.team).map(client => {
        const access = led.session.lead.memberAccess?.[client] ?? led.session.lead.access
        return { client, ...(access && sessionClient(client).levels ? { access: access as AgentAccess } : {}) }
      }) } : {}
      if (chat) return { client: AMBIO_CHAT_CLIENT, ...team, ...(chat.model ? { model: chatRouteModel(chat.providerId, chat.model) } : {}), ...(chat.thinking ? { thinking: chat.thinking } : {}) }
      const run = deliveryRunner.list(workspaceId).filter(item => item.threadId === threadId && item.state !== 'launch-failed').sort((a, b) => b.startedAt - a.startedAt)[0]
      return run && { client: currentClientId(run.hostId), ...team, ...(run.model ? { model: run.model } : {}), ...(run.thinking ? { thinking: run.thinking } : {}), ...(run.access ? { access: run.access } : {}) }
    },
    clients: () => [
      ...availableTargets().filter(host => host.route === 'run' && host.available).map(host => sessionClient(host.id)),
      ...(chatProviders.list().some(chatProviderUsable) ? [sessionClient(AMBIO_CHAT_CLIENT)] : []),
    ],
    teams: () => teamEngine!.list().map(team => {
      const lead = teamLead(team, teamMemberAvailable)
      return { id: team.id, name: team.name || 'Team', leadName: memberName(lead ?? team.lead[0]!), ...(lead ? { lead: lead.client } : {}), roles: team.roles.map(role => role.name), clients: teamClients(team).map(sessionClient) }
    }),
    models: client => client === AMBIO_CHAT_CLIENT ? Promise.resolve(chatRouteModels(chatProviders.list())) : modelsFor(client),
    startTurn: ({ team: leads, ...input }) => {
      if (leads) {
        const team = teamEngine!.list().find(item => item.id === leads.id)
        const member = team && teamLead(team, teamMemberAvailable)
        if (member?.client !== input.client) throw new Error('The team’s lead changed. Start the session again.')
        return startAgentTurn({ ...input, member, leads })
      }
      const chat = input.client === AMBIO_CHAT_CLIENT ? chatRouteModelParts(input.model ?? '') ?? undefined : undefined
      const connection = chat?.providerId ?? chatProviders.list().find(chatProviderUsable)?.id
      const model = input.client === AMBIO_CHAT_CLIENT ? chat?.model : input.model
      return startAgentTurn({
        ...input, member: { client: input.client, ...(input.client === AMBIO_CHAT_CLIENT && connection ? { connection } : {}), ...(model ? { model } : {}), ...(model && input.thinking ? { thinking: input.thinking } : {}) },
      })
    },
    ...agentTurns,
    told: (workspaceId, ids, how) => agentQuestions.told(workspaceId, ids, how),
    ask: async (workspaceId, conversationId, card, signal) => {
      const waiting = { workspaceId }
      sessionCards.add(waiting)
      try {
        const { status, body } = await archdJson('/api/agent/permission', { method: 'POST', signal, body: JSON.stringify({ workspaceId, conversationId, hostId: card.client, kind: 'session', title: card.title, detail: card.detail,
          allows: cardAllows(card), ...(card.reads ? { reads: card.reads } : {}) }) })
        if (status !== 200 || !body?.answered) return 'gone'
        return body.decision === 'allow' ? 'allow' : 'deny'
      } finally { sessionCards.delete(waiting) }
    },
    changed: (workspaceId, links) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('session-links:changed', { workspaceId, links }) },
  })
  app.on('will-quit', () => agentSessions?.dispose())
  ipcMain.handle('session-links:list', (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? agentSessions!.links(workspaceId) : [])
  // ─── Questions agents pin and carry on from (electron/agentQuestions.ts) ──
  const agentQuestions = new AgentQuestions(CONFIG_DIR, {
    caller: (workspaceId, threadId) => {
      const caller = sessionCaller(workspaceId, threadId)
      const rootPath = chatOf(workspaceId, threadId)?.rootPath ?? activeRuns(workspaceId, threadId)[0]?.rootPath
      return caller && {
        client: caller.client, agent: caller.client === AMBIO_CHAT_CLIENT ? 'Ambio chat' : clientLabel(caller.client), teamTask: caller.teamTask,
        allows: cardAllows({ runs: [{ client: caller.client, ...(caller.access ? { access: caller.access } : {}) }] }), ...(rootPath ? { rootPath } : {}),
      }
    },
    places: async (workspaceId, kind) => {
      const { status, body } = await archdJson(kind === 'sheet' ? `/api/sheets?workspace=${encodeURIComponent(workspaceId)}` : `/api/snapshot/${encodeURIComponent(workspaceId)}`, { signal: AbortSignal.timeout(15000) })
      if (status !== 200) throw failure('Ambio could not read the map', body)
      if (kind === 'sheet') return ((body ?? []) as { id: string; name: string }[]).map(({ id, name }) => ({ id, name }))
      const systems = (body?.systems ?? []) as { id: string; name: string; parentId?: string | null }[]
      const byId = new Map(systems.map(item => [item.id, item]))
      const within = (id: string | null | undefined) => {
        const names: string[] = []
        for (let at = id ? byId.get(id) : undefined; at && names.length < 20; at = at.parentId ? byId.get(at.parentId) : undefined) names.unshift(at.name)
        return names.join(' > ')
      }
      return systems.map(item => { const path = within(item.parentId); return { id: item.id, name: item.name, ...(path ? { within: path } : {}) } })
    },
    raise: async (question, signal) => {
      const { status, body } = await archdJson('/api/agent/permission', { method: 'POST', signal, body: JSON.stringify({
        id: question.id, workspaceId: question.workspaceId, conversationId: question.threadId, hostId: question.client, title: question.question.length > 130 ? `${question.question.slice(0, 129)}…` : question.question,
        questions: [{ question: question.question, ...(question.options.length ? { options: question.options } : {}) }],
        pinned: { ...(question.about ? { about: question.about.name } : {}), ...(question.meanwhile ? { meanwhile: question.meanwhile } : {}) },
        ...(question.allows ? { allows: question.allows } : {}),
      }) })
      if (status !== 200 || !body?.answered) return undefined
      return { answer: body.decision === 'answer' ? body.answers?.[question.question] ?? '' : '' }
    },
    decide: async (question, answer) => {
      const { status } = await archdJson('/api/agent/permission/decide', { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({
        workspaceId: question.workspaceId, id: question.id, ...(answer ? { decision: 'answer', answers: { [question.question]: answer } } : { decision: 'deny' }),
      }) })
      return status === 200
    },
    tell: (workspaceId, threadId, id, text) => agentSessions!.tell(workspaceId, threadId, id, text),
    changed: (workspaceId, questions) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent-questions:changed', { workspaceId, questions }) },
  })
  deliveryRunner.onAsked = (run, questions) => agentQuestions.asked(run.workspaceId, run.threadId ?? run.messageId, questions)
  agentQuestions.start()
  forgetQuestions = threadId => {
    agentQuestions.forget(threadId)
    for (const project of loadRecentProjects()) agentSessions?.untell(project.id, threadId)
  }
  app.on('will-quit', () => agentQuestions.dispose())
  ipcMain.handle('agent-questions:list', (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? agentQuestions.list(workspaceId) : [])
  ipcMain.handle('agent-questions:answer', (_event, workspaceId: unknown, id: unknown, answer: unknown) => {
    if (typeof workspaceId !== 'string' || typeof id !== 'string' || typeof answer !== 'string') throw new Error('Invalid answer.')
    return agentQuestions.answer(workspaceId, id, answer)
  })
  // ─── What the person has open (electron/agentScreen.ts) ───────────────────
  const agentScreen = new AgentScreen({
    window: () => {
      const win = mainWindow
      if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return undefined
      return { send: request => win.webContents.send('agent-screen:request', request), state: win.isMinimized() || !win.isVisible() ? 'minimized' : win.isFocused() ? 'in front' : 'behind other windows' }
    },
    caller: (workspaceId, threadId) => {
      if (!agentTurns.working(workspaceId, threadId)) return undefined
      const chat = chatOf(workspaceId, threadId)
      const rootPath = chat ? chat.rootPath : activeRuns(workspaceId, threadId)[0]?.rootPath
      return chat?.mappingAttemptId ? undefined : { teamTask: !!teamEngine?.ofThread(workspaceId, threadId)?.task, ...(rootPath ? { rootPath } : {}) }
    },
    projectRoot: workspaceId => loadRecentProjects().find(project => project.id === workspaceId)?.rootPath,
    newTicket: resumeId,
  })
  ipcMain.on('agent-screen:reply', (event, ticket: string, reply: ScreenReply) => {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) agentScreen.answered(ticket, reply)
  })
  // A lead whose Ambio server comes from its client's own settings finds the
  // endpoint through a file and is matched to its running turn by client and folder.
  const within = (child: string, parent: string) => {
    const key = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return key(child) === key(parent) || key(child).startsWith(`${key(parent)}/`)
  }
  teamEndpoint = new TeamEndpoint(teamEngine, {
    discoveryFile: join(CONFIG_DIR, 'team-endpoint.json'),
    findLead: (host, cwd) => {
      // Only when this client has exactly one turn running in this folder and it
      // is a lead's: a task of the same client there must never get the lead's token.
      const workspaces = new Set(teamEngine!.leadSessions().map(session => session.workspaceId))
      const running = [...workspaces].flatMap(workspaceId => deliveryRunner.list(workspaceId))
        .filter(run => run.hostId === host && ['starting', 'running', 'stopping'].includes(run.state) && within(cwd, run.rootPath))
      if (running.length !== 1) return undefined
      const found = running[0].threadId ? teamEngine!.ofThread(running[0].workspaceId, running[0].threadId) : undefined
      return found && !found.task ? found.session : undefined
    },
    findSession: (host, cwd) => {
      const running = loadRecentProjects().flatMap(project => deliveryRunner.list(project.id))
        .filter(run => run.hostId === host && !run.mappingAttemptId && ['starting', 'running', 'stopping'].includes(run.state) && within(cwd, run.rootPath))
      return running.length === 1 && running[0].threadId ? { workspaceId: running[0].workspaceId, threadId: running[0].threadId } : undefined
    },
    sessions: (workspaceId, threadId, op, args) => agentSessions!.call(workspaceId, threadId, op, args),
    screen: (workspaceId, threadId, op, args) => op === 'ask' ? agentQuestions.ask(workspaceId, threadId, args) : agentScreen.call(workspaceId, threadId, op, args),
  })
  app.on('will-quit', () => teamEndpoint?.stop())
  void teamEndpoint.start().then(url => { teamEndpointUrl = url }).catch(() => {})
  // Tasks waiting for a usage reset are looked at every minute (AGENT_TEAMS_PLAN §6.3).
  setInterval(() => { void teamEngine?.resumeWaiting().catch(() => {}) }, 60_000).unref()
  ipcMain.handle('teams:list', () => teamEngine!.list())
  ipcMain.handle('teams:save', (_event, team: AgentTeam, access: unknown) => teamEngine!.save(team, access === undefined ? undefined : memberAccess(access)))
  ipcMain.handle('teams:remove', (_event, id: unknown) => { if (typeof id === 'string') teamEngine!.remove(id) })
  ipcMain.handle('team-sessions:list', (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? teamEngine!.snapshot(workspaceId) : [])
  ipcMain.handle('team-task:cancel', (_event, sessionId: unknown, taskId: unknown) => { if (typeof sessionId !== 'string') throw new Error('Invalid team.'); return teamEngine!.cancel(sessionId, taskId) })
  ipcMain.handle('team-task:send', (_event, sessionId: unknown, taskId: unknown, message: unknown) => { if (typeof sessionId !== 'string') throw new Error('Invalid team.'); return teamEngine!.send(sessionId, taskId, message) })

  ipcMain.handle('resume:state', (_event, workspaceId?: string) => ({ enabled: resumeScheduler!.enabled, entries: resumeScheduler!.list(typeof workspaceId === 'string' ? workspaceId : undefined) }))
  ipcMain.handle('resume:set-enabled', (_event, enabled: unknown) => { if (typeof enabled !== 'boolean') throw new Error('Invalid setting.'); resumeScheduler!.setEnabled(enabled) })
  ipcMain.handle('resume:now', (_event, id: unknown) => { if (typeof id !== 'string') throw new Error('Invalid id.'); return resumeScheduler!.continueNow(id) })
  ipcMain.handle('resume:cancel', (_event, id: unknown) => { if (typeof id === 'string') resumeScheduler!.cancelId(id) })
  ipcMain.handle('agent:deliver', (_event, request: DeliveryRequest) => {
    if (!request?.mappingAttemptId) return deliver(request)
    const id = request.mappingAttemptId
    const prior = mappingLaunches.get(id)
    if (prior) return prior
    const pending = deliver(request).finally(() => mappingLaunches.delete(id))
    mappingLaunches.set(id, pending)
    return pending
  })
  /**
   * A project added from a paired device is indexed at once, so its map and
   * Explorer work there. Like a project first opened for one file, its setup
   * is still offered on the desktop.
   */
  const addedFromDevice = async (project: ProjectConfig, added: boolean) => {
    if (added) project = updateRegistryProject(project.id, current => ({ ...current, openedForCode: true }))
    const registering = publishedArchdPorts().then(ports => ports && archdJson('/api/workspace', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: project.id, name: project.name, rootPath: project.rootPath,
        ignoredPaths: project.ignoredPaths, sourceBoundariesReviewedAt: project.sourceBoundariesReviewedAt,
      }),
    })).then(answer => { if (answer && answer.status !== 200) console.error('[main] could not index a project added from a device:', answer.body?.error) },
      error => console.error('[main] could not index a project added from a device:', error))
    // A large folder takes longer to index than the device waits.
    await Promise.race([registering, new Promise(resolve => setTimeout(resolve, 5000))])
    return { id: project.id, name: project.name }
  }
  // The host core runs host turns through the same `deliver` as the desktop.
  // A host that cannot open leaves the rest of Ambio working.
  hostStartup = startRemoteHost({
    configDir: CONFIG_DIR,
    archd: archdJson,
    deliver: request => deliver(request),
    runs: deliveryRunner,
    asking: () => [...sessionCards, ...agentQuestions.asking()],
    forgotten: conversationId => forgetQuestions?.(conversationId),
    startedBy: (workspaceId, conversationId) => agentSessions?.parentOf(workspaceId, conversationId),
    // Ambio chat's models are its connections' ("provider::model"), so a phone chooses the connection too.
    models: client => client === CHAT_DELIVERY ? Promise.resolve(chatRouteModels(chatProviders.list())) : modelsFor(client),
    attachmentsDirectory: workspaceId => attachmentsDirectory(app.getPath('userData'), workspaceId),
    projectRoot: workspaceId => loadRecentProjects().find(project => project.id === workspaceId)?.rootPath,
    addProjects: {
      folders: path => listFolders(path, userProjects(), os.homedir()),
      open: async path => {
        const root = projectFolder(path, os.homedir())
        const existing = findProjectByRoot(loadRecentProjects(), root)
        return addedFromDevice(existing ? updateRegistryProject(existing.id, project => ({ ...project, openedAt: Date.now(), hiddenFromRecents: false })) : registerFolder(root), !existing)
      },
      create: async (parent, name) => {
        const root = join(parentFolder(parent), sanitizeProjectName(name))
        // An empty folder that is a project already stays that project.
        const existing = findProjectByRoot(loadRecentProjects(), root)
        if (existing) throw new Error(`"${existing.name}" is already a project here.`)
        return addedFromDevice(createProject(parent, name), true)
      },
    },
    handoff: async target => {
      const win = mainWindow
      if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return false
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      const ticket = resumeId()
      return new Promise<boolean>(resolve => {
        const finish = (opened: boolean) => {
          clearTimeout(timer)
          ipcMain.removeListener('app:conversation-opened', confirm)
          resolve(opened)
        }
        const confirm = (event: Electron.IpcMainEvent, id: string) => {
          if (!win.isDestroyed() && event.sender === win.webContents && id === ticket) finish(true)
        }
        const timer = setTimeout(() => finish(false), 12000)
        ipcMain.on('app:conversation-opened', confirm)
        win.webContents.send('app:open-conversation', { ...target, ticket })
        win.webContents.send('menu:open-recent', target.workspaceId)
      })
    },
    rename: (workspaceId, conversationId, title) => renameConversation(workspaceId, conversationId, title),
    usage: () => agentUsageFor?.() ?? Promise.resolve([]),
    resume: {
      list: () => resumeScheduler?.list() ?? [],
      now: id => resumeScheduler?.continueNow(id) ?? Promise.resolve(),
      cancel: id => resumeScheduler?.cancelId(id),
    },
    commands: (workspaceId, client, conversationId) => agentCommandsFor?.(workspaceId, client, conversationId ? { threadId: conversationId } : {}) ?? Promise.resolve([]),
    history: {
      conversation: (workspaceId, conversationId) => changeHistory.conversation(workspaceId, conversationId),
      // A conversation's versions come from its own snapshots, wherever it worked; the root is not used.
      versions: (workspaceId, conversationId, path, previousPath) => changeHistory.versions(workspaceId, '', { kind: 'conversation', id: conversationId }, path, previousPath),
    },
    title: conversationTitle,
    // Every conversation in the desktop's projects is ingested, not only the phone's.
    workspaces: () => loadRecentProjects().map(project => project.id),
    available: client => client === CHAT_DELIVERY
      ? !!agentChat && !changingChatGPT && chatProviders.list().some(chatProviderUsable)
      : availableTargets().some(host => host.id === client && host.route === 'run' && host.available),
    // The team engine keeps a lead by its host id (`chat:<id>` for Ambio chat).
    team: (workspaceId, conversationId) => {
      const found = teamEngine?.ofThread(workspaceId, conversationId)
      return found && !found.task ? conversationTeam(found.session) : undefined
    },
    chat: agentChat!,
    // As the desktop's chat:send: a conversation sent to a team leads it from that message on.
    chatLead: (workspaceId, chatId, teamId, teamAccess) => { teamEngine?.bindLead(workspaceId, `chat:${chatId}`, teamId, { memberAccess: teamAccess }) },
    chatLeave: (workspaceId, chatId) => { teamEngine?.leave(workspaceId, `chat:${chatId}`) },
    teams: {
      list: () => (teamEngine?.list() ?? []).map(teamOffer),
      get: id => teamEngine?.list().find(team => team.id === id),
      save: (team, access) => teamOffer(teamEngine!.save(team, access)),
      session: (workspaceId, conversationId) => {
        const session = teamEngine?.snapshot(workspaceId).find(item => item.lead.threadId === conversationId)
        if (!session) return undefined
        return {
          sessionId: session.id, name: session.team.name || 'Team', lead: memberName(session.lead.member),
          tasks: session.tasks.map(task => {
            const attempt = task.attempts.at(-1)
            const now = attempt?.runKey && taskPending(task) ? nowDoing(deliveryRunner.events(workspaceId, attempt.runKey, 0)) : undefined
            return {
              ...delegationOf(task), who: attempt ? memberName(attempt.member) : '', ...(now ? { now: now.slice(0, 200) } : {}),
              ...(task.result?.summary ? { summary: task.result.summary.slice(0, 8000) } : {}),
            }
          }),
        }
      },
      leading: (workspaceId, conversationId) => {
        const found = teamEngine?.ofThread(workspaceId, conversationId)
        if (!found || found.task) return undefined
        const { team, lead } = found.session
        const own = isAgentAccess(lead.access) ? { [lead.member.client]: lead.access } : {}
        return { id: team.id, lead: lead.member, clients: teamClientIds(team), working: teamEngine!.working(found.session), access: { ...own, ...memberAccess(lead.memberAccess) } }
      },
      stop: (sessionId, taskId) => teamEngine!.cancel(sessionId, taskId),
      leads: workspaceId => (teamEngine?.sessionsOf(workspaceId) ?? []).map(session => ({
        conversationId: session.lead.threadId,
        tasks: session.tasks.flatMap(task => {
          const { conversationId, ...delegation } = delegationOf(task)
          return [...new Set(task.attempts.map(attempt => attempt.threadId).filter(Boolean))]
            .map(thread => ({ ...delegation, conversationId: thread, ...(thread === conversationId ? {} : { moved: true }) }))
        }),
      })),
    },
    todos: (workspaceId, conversationId) => {
      const working = (run: DeliveryRun) => ['starting', 'running', 'stopping'].includes(run.state)
      if (isChatConversation(conversationId)) {
        const id = deskConversationId(conversationId)
        if (!agentChat?.list(workspaceId).some(item => item.id === id)) return undefined
        const { conversation, messages } = agentChat.cached(id)
        return currentTodos(chatTodoTurns(messages, ['working', 'waiting'].includes(conversation.state)))
      }
      return currentTodos(deliveryRunner.list(workspaceId).filter(run => run.threadId === conversationId && run.state !== 'launch-failed')
        .sort((a, b) => a.startedAt - b.startedAt).map(run => ({ todos: run.todos, working: working(run) })))
    },
    tasks: {
      list: (workspaceId, conversationId, all) => remoteTasks(deliveryRunner.list(workspaceId).filter(run => run.threadId === conversationId), key => deliveryRunner.events(workspaceId, key, 0), all),
      output: async (workspaceId, conversationId, taskId) => {
        const run = deliveryRunner.list(workspaceId).findLast(run => run.threadId === conversationId && run.tasks?.some(task => task.id === taskId))
        return run ? deliveryRunner.taskOutput(workspaceId, run.key, taskId) : ''
      },
      stop: async (workspaceId, conversationId, taskId) => {
        const run = deliveryRunner.list(workspaceId).find(run => run.threadId === conversationId && run.tasks?.some(task => task.id === taskId && taskRunning(task)))
        if (run) await deliveryRunner.stopTask(workspaceId, run.key, taskId)
      },
    },
    memory: { ...memory, list: (workspaceId, conversationId) => memory.list(workspaceId, conversationId, conversationId) },
    // As the desktop's chat:send: not while ChatGPT's connection changes, and a planned resume gives way to the person.
    chatSending: id => { ensureChatReady(); if (id) resumeScheduler?.cancelThread(`chat:${id}`) },
    projectName: id => loadRecentProjects().find(project => project.id === id)?.name,
    knownProject: id => loadRecentProjects().some(project => project.id === id),
    projects: () => loadRecentProjects().map(project => project.id),
    window: () => mainWindow ?? undefined,
    news: news => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('project-news:changed', news) },
    // Tests pair over loopback with an unsealed key: CI has no Tailscale, and Linux CI no keychain.
    ...(IS_E2E && process.env.AMBIO_E2E_REMOTE_LOOPBACK === '1' ? {
      addresses: () => ['127.0.0.1'], port: 0,
      vault: { seal: async (plain: string) => plain, open: async (sealed: string) => sealed },
    } : {}),
  }).then(runtime => {
    hostRuntime = runtime
    // Every window mirrors the person's agent choices, whoever changed them (the phone included).
    const broadcast = (preferences: AgentPreferences) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent:preferences-changed', preferences) }
    runtime.preferences.subscribe(broadcast)
    // Teams that took a conversation over before the host kept who leads it, or while it was opening.
    for (const project of loadRecentProjects()) for (const session of teamEngine?.sessionsOf(project.id) ?? []) runtime.teamed(project.id, session.lead.threadId)
    broadcast(runtime.preferences.get())
  }, error => console.error('[host] could not start', error))
  // Until the host opens, windows keep their own copy and send nothing.
  ipcMain.handle('project-news:waiting', () => hostRuntime?.waiting() ?? [])
  ipcMain.handle('agent:preferences', () => hostRuntime?.preferences.get() ?? null)
  ipcMain.handle('agent:set-preferences', (_event, patch: unknown) => {
    if (!hostRuntime) return null
    return hostRuntime.preferences.set(parsePreferencesPatch(patch))
  })

  // A partly failed change still changed files, so every view reads them again.
  const publishAgentConfiguration = <T extends { ok: boolean; paths?: string[] }>(result: T): T => {
    if (result.ok || result.paths?.length) for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent:configuration-changed')
    return result
  }

  // Install Ambio into one agent modality.
  ipcMain.handle('agent:install', (_event, hostId: string, projectRoot?: string) => {
    hostId = installerHostId(hostId)
    const host = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR))
      .find(candidate => candidate.id === hostId)
    if (!host) return { ok: false, detail: `Unknown agent "${hostId}".`, paths: [] }
    const problem = clientLaunchProblem()
    if (problem) return { ok: false, detail: problem, paths: [] }
    try {
      const launch = clientLaunchSpec()
      const result = host.install(launch.command, launch.args, NAME_ARCHITECTURE_COMMAND, projectRoot)
      // An agent set up before the rename would otherwise list two servers.
      if (inspectHostConfiguration(host, projectRoot).configured) removeLegacyServer(host, projectRoot)
      installAmbioTools([host], projectRoot)
      return publishAgentConfiguration(result)
    } catch (error) {
      return publishAgentConfiguration({
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        paths: [host.configPath()],
      })
    }
  })

  // How an agent actually connects. Ambio speaks MCP over stdio, so the thing a
  // user needs is a server entry naming this install - never a URL. The old
  // invitation copied http://127.0.0.1:7743/mcp, which archd does not serve and
  // never did, so following the app's own instruction could not work.
  // Point Ambio at a configuration file it could not find on its own.
  ipcMain.handle('agent:locate', async (_event, hostId: string) => {
    hostId = installerHostId(hostId)
    const host = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR))
      .find(candidate => candidate.id === hostId)
    if (!host) return { ok: false, detail: `Unknown agent "${hostId}".` }

    const suggested = host.configPath()
    const extension = suggested.split('.').pop() ?? ''
    const result = await dialog.showOpenDialog({
      title: `Locate the configuration file for ${host.modalityLabel || host.label}`,
      defaultPath: fs.existsSync(join(suggested, '..')) ? join(suggested, '..') : os.homedir(),
      properties: ['openFile', 'showHiddenFiles'],
      filters: extension
        ? [{ name: `${extension.toUpperCase()} files`, extensions: [extension] }, { name: 'All files', extensions: ['*'] }]
        : [{ name: 'All files', extensions: ['*'] }],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, detail: 'Cancelled.' }
    }
    return publishAgentConfiguration(setOverride(CONFIG_DIR, hostId, result.filePaths[0]))
  })

  // Undo the installers: remove Ambio's MCP entry and workflow files from one
  // agent, or from every agent Ambio knows about, in every project it knows.
  const uninstallRoots = (projectRoot?: string) => [...(projectRoot ? [projectRoot] : []), ...loadRecentProjects().map(project => project.rootPath).filter(Boolean)]
  ipcMain.handle('agent:uninstall', (_event, hostId: string, projectRoot?: string) => {
    hostId = installerHostId(hostId)
    const hosts = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR))
    const host = hosts.find(candidate => candidate.id === hostId)
    if (!host) return { ok: false, detail: `Unknown agent "${hostId}".`, paths: [] }
    return publishAgentConfiguration(uninstallHostEverywhere(host, uninstallRoots(projectRoot), hosts))
  })
  ipcMain.handle('agent:uninstall-all', (_event, projectRoot?: string) =>
    publishAgentConfiguration(uninstallAll(buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR)), uninstallRoots(projectRoot))))

  ipcMain.handle('agent:clear-override', (_event, hostId: string) =>
    publishAgentConfiguration(clearOverride(CONFIG_DIR, installerHostId(hostId))))

  // Check everything an agent depends on to reach Ambio: its configuration,
  // the workflow files, and that the tool server it would launch starts.
  ipcMain.handle('agent:test', async (_event, hostId: string, projectRoot?: string): Promise<ConnectionTestResult> => {
    hostId = installerHostId(hostId)
    const host = buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR))
      .find(candidate => candidate.id === hostId)
    if (!host) {
      return { ok: false, testedAt: Date.now(), checks: [{ id: 'configured', label: 'Configuration', state: 'fail', detail: `Unknown agent "${hostId}".` }] }
    }
    const problem = clientLaunchProblem()
    const configured = configuredLaunch(host, projectRoot)
    const own = problem ? mcpLaunchSpec() : clientLaunchSpec()
    const checks = configurationChecks(host.modalityLabel || host.label, inspectHostConfiguration(host, projectRoot), configured, own)
    if (problem) {
      checks.push({ id: 'server', label: 'Tool server', state: 'fail', detail: problem })
    } else {
      // Start what the agent would start, not what Ambio would have written.
      const launch = configured ?? { ...own, env: {} }
      const probe = await probeMcpServer(launch.command, launch.args, undefined, undefined, launch.env)
      checks.push({ id: 'server', label: 'Tool server', state: probe.ok ? 'pass' : 'fail', detail: probe.detail })
    }
    return { ok: checks.every(check => check.state === 'pass'), checks, testedAt: Date.now() }
  })

  ipcMain.handle('agent:connection', () => {
    const mcpPath = mcpServerPath()
    const { command, args } = clientLaunchProblem() ? mcpLaunchSpec() : clientLaunchSpec()
    return {
      command,
      args,
      // Reported rather than assumed: a missing entry point is the difference
      // between "paste this" and "your install is incomplete", and the user
      // should be told which one they are looking at.
      available: !clientLaunchProblem(),
      path: mcpPath,
      config: JSON.stringify(
        { mcpServers: { ambio: { command, args } } },
        null,
        2,
      ),
    }
  })

  // The user asked to try again after archd gave up: start with a clean
  // backoff budget.
  ipcMain.handle('archd:restart', async () => {
    archdRestarts.length = 0
    if (!archdProcess && !attachedDaemon) startArchd()
    await reattachActiveProject()
  })

  // Diagnostics are always user-initiated: copied to the clipboard for the
  // user to read and paste, never sent anywhere by Ambio.
  ipcMain.handle('diagnostics:copy', async () => {
    const text = buildDiagnostics(200)
    await clipboard.writeText(text)
    return text
  })
  ipcMain.handle('clipboard:write', async (_event, text: string) => { await clipboard.writeText(String(text ?? '')) })
  ipcMain.handle('clipboard:write-image', async (_event, png: Uint8Array) => {
    if (!(png instanceof Uint8Array) || !png.length) throw new Error('The image could not be read.')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
  })
  ipcMain.handle('clipboard:paste', event => { event.sender.paste() })
  ipcMain.handle('diagnostics:open-logs', () => shell.openPath(LOG_DIR))
  ipcMain.handle('diagnostics:report-bug', async () => {
    // The issue carries the environment summary only; logs are too long for
    // a URL, so they go on the clipboard for the user to paste if they wish.
    const summary = buildDiagnostics(0)
    await clipboard.writeText(buildDiagnostics(200))
    const body = [
      '**What happened?**', '', '', '**What did you expect?**', '', '', '**Steps to reproduce**', '1. ', '',
      summary, '',
      '_Ambio copied fuller diagnostics, including recent log lines, to your clipboard. Paste them here if you are comfortable sharing them - check them first._',
    ].join('\n')
    await shell.openExternal(`${ISSUES_URL}?${new URLSearchParams({ body }).toString()}`)
  })

  // Settings. Changes apply immediately where they can; reduce-motion needs a
  // restart because Chromium reads it at launch.
  // System notifications of what agents did (useProjectNews decides what is news).
  // Shown only while Ambio is out of sight; one per conversation at a time.
  const presence = presenceSources(archdBinaryPath)
  const shownNotices = new Map<string, Notification>()
  ipcMain.handle('app:notify', async (_event, notice: { title?: unknown; body?: unknown; tag?: unknown; workspaceId?: unknown; threadId?: unknown }) => {
    if (!readAppSettings().workOrderNotifications || !Notification.isSupported()) return false
    if (await inSight(mainWindow, presence)) return false
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.slice(0, limit) : '')
    const title = text(notice?.title, 120)
    if (!title) return false
    const tag = text(notice?.tag, 120)
    shownNotices.get(tag)?.close()
    // Windows shows Ambio's icon above the words already; a second, larger one only pushes them aside.
    const notification = new Notification({ title, body: text(notice?.body, 240), ...(process.platform === 'linux' ? { icon: brandImage('icon.png') } : {}) })
    notification.on('click', () => {
      if (!mainWindow) return
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      const workspaceId = text(notice.workspaceId, 200)
      const threadId = text(notice.threadId, 200)
      if (workspaceId && threadId) {
        mainWindow.webContents.send('app:open-conversation', { workspaceId, threadId })
        mainWindow.webContents.send('menu:open-recent', workspaceId)
      }
    })
    notification.on('close', () => { if (shownNotices.get(tag) === notification) shownNotices.delete(tag) })
    shownNotices.set(tag, notification)
    notification.show()
    return true
  })

  // Ambio tools: the MCP servers a person adds once for every agent.
  ipcMain.handle('tools:list', () => ({ servers: toolsGateway.statuses(), agents: installAmbioTools() }))
  // A server applies to all projects or to each project chosen, so these take the list of places.
  ipcMain.handle('tools:save', async (_event, scopes: ToolServerScope[], name: string, config: ToolServerConfig, previous?: { scopes: ToolServerScope[]; name: string }) => {
    const statuses = await toolsGateway.saveAcross(scopes, name, config, previous)
    return { statuses, agents: installAmbioTools() }
  })
  ipcMain.handle('tools:remove', (_event, scopes: ToolServerScope[], name: string) => { toolsGateway.removeAcross(scopes, name) })
  ipcMain.handle('tools:restart', async (_event, scopes: ToolServerScope[], name: string) => {
    await Promise.all(scopes.map(scope => toolsGateway.restart(scope, name)))
  })

  ipcMain.handle('settings:get', () => readAppSettings())
  ipcMain.handle('settings:set', (_event, patch: Partial<AppSettings>) => {
    const next = writeAppSettings(patch ?? {})
    if (nativeTheme.themeSource !== next.theme) {
      nativeTheme.themeSource = next.theme
      applyWindowAppearance()
    }
    mainWindow?.webContents.setZoomFactor(next.uiZoom)
    const developer = !app.isPackaged || next.developerMenu
    if (developer !== menuState.developer) {
      menuState.developer = developer
      refreshApplicationMenu()
    }
    mainWindow?.webContents.send('settings:changed', next)
    return next
  })

  // Menus. The renderer reports what is open so project commands enable and
  // disable in the native menu, and runs system roles for the menu it draws
  // on Windows and Linux.
  ipcMain.handle('menu:state', (_event, state: { projectOpen: boolean }) => {
    if (menuState.projectOpen === Boolean(state?.projectOpen)) return
    menuState.projectOpen = Boolean(state?.projectOpen)
    refreshApplicationMenu()
  })
  ipcMain.handle('menu:role', (_event, role: SystemRole) => runMenuRole(mainWindow, role, menuState.developer))
  ipcMain.handle('text-menu:spelling', (event, id: number, suggestion?: string) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return
    if (!spellingMenu || spellingMenu.id !== id) return
    const { word, suggestions } = spellingMenu
    spellingMenu = undefined
    if (suggestion === undefined) event.sender.session.addWordToSpellCheckerDictionary(word)
    else if (suggestions.includes(suggestion)) event.sender.replaceMisspelling(suggestion)
  })
  ipcMain.handle('menu:developer', () => menuState.developer)

  // Where archd is listening, read synchronously once at renderer start and
  // pushed as 'archd:ports' if it changes.
  ipcMain.on('archd:ports-sync', event => { event.returnValue = archdPorts })
  ipcMain.handle('archd:ports-ready', () => IS_E2E && !IS_E2E_EDITOR_OPEN ? archdPorts : publishedArchdPorts())

  ipcMain.handle('window:zoom', (_event, action: 'in' | 'out' | 'reset') => {
    const current = readAppSettings().uiZoom
    const target = action === 'reset' ? 1 : clampZoom(current + (action === 'in' ? UI_ZOOM_STEP : -UI_ZOOM_STEP))
    const next = writeAppSettings({ uiZoom: target })
    mainWindow?.webContents.setZoomFactor(next.uiZoom)
    mainWindow?.webContents.send('settings:changed', next)
    return next.uiZoom
  })
  ipcMain.handle('window:toggle-fullscreen', () => {
    if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen())
  })

  // Help links. A fixed set, so the renderer can never open arbitrary URLs.
  ipcMain.handle('help:open', (_event, topic: 'docs' | 'privacy' | 'license' | 'releases' | 'source' | 'feedback') => {
    const base = 'https://github.com/maxwmeadow/Ambio'
    const urls = {
      docs: `${base}#readme`,
      privacy: `${base}/blob/main/PRIVACY.md`,
      license: `${base}/blob/main/LICENSE`,
      releases: `${base}/releases`,
      source: base,
      // Ideas and impressions, not bugs: no diagnostics are attached.
      feedback: `${base}/issues/new?${new URLSearchParams({
        title: 'Feedback: ',
        body: `**What I was trying to do**\n\n\n**What worked or got in the way**\n\n\n_Ambio ${app.getVersion()}_`,
      }).toString()}`,
    }
    const url = urls[topic]
    if (url) void shell.openExternal(url)
  })
  // Third-party notices, generated at package time (scripts/third-party-notices.mjs).
  ipcMain.handle('app:third-party-notices', () => {
    const file = app.isPackaged
      ? join(process.resourcesPath, 'licenses', 'THIRD_PARTY_NOTICES.txt')
      : join(__dirname, '..', 'licenses', 'THIRD_PARTY_NOTICES.txt')
    try { return fs.readFileSync(file, 'utf8') } catch {
      return 'Third-party notices are generated when Ambio is packaged. In a development checkout, run: npm run notices'
    }
  })

  ipcMain.handle('app:paths', () => ({ config: CONFIG_DIR, data: DATA_DIR, logs: LOG_DIR }))
  ipcMain.handle('shell:open-path', (_event, which: 'config' | 'data' | 'logs') => {
    const paths = { config: CONFIG_DIR, data: DATA_DIR, logs: LOG_DIR }
    if (paths[which]) return shell.openPath(paths[which])
  })

  // Window controls
  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize()
  })

  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow.maximize()
    }
  })

  ipcMain.handle('window:close', () => {
    mainWindow?.close()
  })

  ipcMain.handle('window:is-maximized', () => {
    return mainWindow?.isMaximized() ?? false
  })

  // Windows draws the window controls itself, outside the page, so a dimmed
  // page (the Getting Started tour) has to dim them here to match.
  ipcMain.handle('window:set-title-bar-height', (_event, height: number) => {
    // Reserve the bottom 2px for the title bar's underline (highlight + border)
    // so the native caption overlay does not paint over them on Windows.
    titleBarHeight = Math.max(0, height - 2)
    applyTitleBarOverlay()
  })

  ipcMain.handle('window:set-title-bar-dimmed', (_event, dimmed: boolean) => {
    titleBarDimmed = dimmed === true
    applyTitleBarOverlay()
  })
}


function countCrashReports(): number {
  const count = (dir: string): number => {
    let total = 0
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) total += count(path)
        else if (entry.name.endsWith('.dmp')) total++
      }
    } catch { /* none */ }
    return total
  }
  return count(app.getPath('crashDumps'))
}

function buildDiagnostics(logLines: number): string {
  const now = Date.now()
  return formatDiagnostics({
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    locale: app.getLocale(),
    packaged: app.isPackaged,
    archdRunning: archdProcess !== null || attachedDaemon !== null,
    archdRestartsLastMinute: archdRestarts.filter(at => now - at < 60_000).length,
    projectCount: loadRecentProjects().length,
    crashReports: countCrashReports(),
    logs: logLines > 0
      ? { main: logs.main.tail(logLines), archd: logs.archd.tail(logLines), renderer: logs.renderer.tail(logLines) }
      : {},
  })
}

// The body of Ambio's architecture-mapping workflow. Kept beside the installer
// so the workflow a user invokes and the instructions Ambio means to give are
// the same text, rather than two copies that drift.
const NAME_ARCHITECTURE_COMMAND = `# Ambio - map this codebase's architecture

Map this codebase's architecture for its owner, who is watching a spatial map
of it in Ambio. Produce a TREE OF SEMANTIC SYSTEMS.

**What a system is.** A responsibility - something the codebase does. Name it
the way an engineer would say it aloud explaining the project to a new
colleague.

A system is NOT a folder. Folders are for navigation; never use them as the
answer. Two files in different directories belong to the same system when they
serve the same responsibility, and one directory often holds several distinct
systems.

**Nesting is the point.** Every system may contain sub-systems, and those may
contain more. Go as deep as the code justifies - a large area earns four or
five levels, a small utility earns none. If a system holds more than about ten
files, ask whether it is really one thing or several. There may be hundreds of
systems in the tree; what must stay small is how many appear at any one level.

**Shape.** Around a dozen systems at the top - the parts you would list if
asked what this application is made of. For each: a name of two to four words,
one sentence saying what it is responsible for, and for leaf systems the files
that belong to it.

**Color.** Give every top-level system its own \`color\` (#rrggbb) so its area
reads apart from its neighbours; sub-systems take shades of it on their own.
Pick a different one per top-level system from #3b6ea5 slate blue, #3c7d76
teal, #5a7d4f sage, #a06a34 amber, #b0513c terracotta, #8a5a67 rose, #5b58b0
indigo and #58656b slate, reusing them only after all are taken.

**How to work.** Start from the file tree only to orient yourself. Then READ.
Open entry points, the largest files, anything whose name suggests it
coordinates others. Do not infer from filenames - a file called utils.ts may be
the core of a system. When a boundary is unclear, inspect imports and calls.
Use Ambio’s get_architecture scope unclassified for file IDs and neighbors
for a specific file’s links.

**Submit it incrementally** with Ambio's \`edit_systems\` tool. Call
\`begin_session\` once, then \`add_chunk\` for small groups of systems with a
stable chunkId per group. Each system takes a systemKey, name, description,
optional parentKey (which may refer to another chunk), repository-relative
files, and a color on each top-level system. Set rootId on a system when its file paths are ambiguous across roots.
Call \`commit_session\` after the whole tree is submitted. If your
session is interrupted, use \`session_status\` and resume with the same
sessionId. A small map can still use \`op: "propose"\` in one call.

**Hosting.** Hosting infrastructure (Railway, Vercel, Docker, Kubernetes and
the like) works just like a system on the map: a frame that holds systems, and
hosts nest, so Railway can hold Docker, which holds the services it runs.
Ambio has already found them: \`get_architecture\` with scope "infra" lists
each host, its id and the folders it deploys. A host holds the code it
deploys: what it builds, runs or serves. Set \`host\` (the id) on every
top-level system whose code it deploys, choosing the innermost host. Frontend
code belongs on the host that builds and serves it, even though it runs in
the browser. When a host deploys the whole repository, every top-level system
that ships goes on it, not just the server or entry point. Leave \`host\` off
nested systems, which go where their parent does, and off code that never
ships (tests, CI, local scripts). A gateway or load balancer in front of a
host (API Gateway) only routes requests: it is listed as a gateway, is not a
host, and the systems behind it go on what runs them (Lambda). A CDN is a host
only for a static site it serves, such as a built frontend; put that system on
it even when no folder is listed for it, and nothing on a CDN that only fronts
an API. \`session_status\` lists under \`unhosted\` each top-level system
whose files sit in a host's folders but that has no host: set it before you
commit, or leave it off only for code that host never ships.
Never make a system for a Dockerfile or deployment config itself. A host
shows its kind ("Docker") with a subtitle saying which one it is; when the
detected subtitle (a folder) says less than a few words could, name what it
runs with \`edit_systems\` \`label_host\` (host id, and the subtitle as name).

The human confirms, renames or rejects each system. Nothing reaches their map
until they do.
`

// ─── App lifecycle ──────────────────────────────────────────────────────────

// Videos in agent replies stream from disk so the player can seek (mediaProtocol.ts).
// Not fetch- or CORS-enabled: pages may play these, never read them.
// HTML files shown in the Browser panel (browserPages.ts): a page may fetch the files beside it,
// and only the panel's profiles serve the scheme.
protocol.registerSchemesAsPrivileged([
  { scheme: LOCAL_MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  { scheme: LOCAL_PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

// One Ambio per machine. A second copy would start a second archd that loses
// the race for the local ports and leaves one window silently disconnected.
// Launching again instead brings the existing window forward.
const hasInstanceLock = IS_E2E && !IS_E2E_EDITOR_OPEN || app.requestSingleInstanceLock()
if (!hasInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    if (quitting) return
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    if (!IS_E2E) {
      if (mainWindow?.isMinimized()) mainWindow.restore()
      mainWindow?.show()
      mainWindow?.focus()
    }
    handleLaunchRequests(parseLaunchRequests(argv, workingDirectory, [app.getAppPath()]))
  })
}

// macOS delivers dock drops and links as events, possibly before ready.
app.on('open-file', (event, path) => {
  event.preventDefault()
  void app.whenReady().then(() => handleLaunchRequests([{ kind: 'path', path }]))
})
app.on('open-url', (event, url) => {
  event.preventDefault()
  const request = parseAmbioUrl(url)
  if (request) void app.whenReady().then(() => handleLaunchRequests([{ ...request, fromLink: true }]))
})
if (app.isPackaged && !IS_E2E) app.setAsDefaultProtocolClient('ambio')

async function refreshStartupIntegrations(): Promise<void> {
  linuxDesktopIntegration('refresh')
  // A copy running from a temporary place must not take over good entries.
  if (temporaryPlace(appPlace())) return
  const launch = clientLaunchSpec()
  const projectRoots = loadRecentProjects().map(project => project.rootPath).filter(Boolean)
  for (const host of buildHosts(undefined, undefined, process.platform, readOverrides(CONFIG_DIR))) {
    // Let IPC for the first screen run between host config reads and writes.
    await new Promise<void>(resolve => setImmediate(resolve))
    if (quitting) return
    try { if (needsMigration(host)) host.install(launch.command, launch.args, NAME_ARCHITECTURE_COMMAND) } catch (error) { console.warn(`[main] could not move Ambio's setup for ${host.label}:`, error) }
    try { refreshAmbioEntry(host, launch.command, launch.args, projectRoots) } catch (error) { console.warn(`[main] could not refresh Ambio for ${host.label}:`, error) }
    try { refreshAgentGuidance(host, projectRoots) } catch (error) { console.warn(`[main] could not refresh what ${host.label} is told:`, error) }
  }
}

app.whenReady().then(() => {
  if (!hasInstanceLock) return
  protocol.handle(LOCAL_MEDIA_SCHEME, request => mediaResponse(request.url, request.headers.get('range')))
  nativeTheme.on('updated', applyWindowAppearance)
  // The capability stays in main; only requests to our fixed loopback daemon
  // receive it. Page scripts never receive the token through IPC or URLs.
  if (!IS_E2E || IS_E2E_EDITOR_OPEN) session.defaultSession.webRequest.onBeforeSendHeaders(
    // archd answers HTTP on both ports: the renderer's symbol and agent-lane
    // requests go to the WebSocket port (arcdApi.ts, symbolCache.ts), and
    // without the token there they fail as 401 and files show "No symbols".
    // The ports can move (see PREFERRED_PORTS), so match loopback broadly and
    // hand the token only to archd's current ports.
    { urls: ['http://127.0.0.1/*', 'ws://127.0.0.1/*'] },
    (details, callback) => {
      if (details.webContentsId !== mainWindow?.webContents.id) { callback({ requestHeaders: details.requestHeaders }); return }
      const port = Number(new URL(details.url).port)
      if (!archdPortsConfirmed || (port !== archdPorts.api && port !== archdPorts.ws)) { callback({ requestHeaders: details.requestHeaders }); return }
      const frameUrl = details.frame?.url
      if (frameUrl && !frameUrl.startsWith('file://') && !(DEV_SERVER_URL && new URL(frameUrl).origin === new URL(DEV_SERVER_URL).origin)) {
        callback({ requestHeaders: details.requestHeaders }); return
      }
      try { details.requestHeaders.Authorization = `Bearer ${readDaemonToken()}` } catch { /* daemon may still be starting */ }
      callback({ requestHeaders: details.requestHeaders })
    },
  )
  // The composer opens its microphone stream during a user-initiated capture.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const media = 'mediaTypes' in details ? details.mediaTypes : undefined
    // A video in the large viewer may fill the screen; everything else is refused.
    callback((permission === 'fullscreen' || permission === 'media' && dictation.wantsMicrophone && media?.length === 1 && media[0] === 'audio')
      && isMainRenderer(contents, details.requestingUrl, details.isMainFrame))
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === 'media' && dictation.wantsMicrophone && details.mediaType === 'audio'
    && isMainRenderer(contents, details.requestingUrl, details.isMainFrame))

  checkWhatsNew()
  // Recently Deleted keeps maps for 30 days.
  void purgeExpiredTrash(DATA_DIR).catch(error => console.error('[main] trash purge failed', error))
  setupIPC()
  if (!mainWindow) createWindow()
  if (!IS_E2E || IS_E2E_EDITOR_OPEN) archdStartup = startOrAttachArchd()
  else {
    // A test app uses the daemon its stand-in home publishes, never whatever
    // holds the default ports on the developer's machine.
    const running = readDaemonFile()
    if (running) setArchdPorts(running.ports)
  }
  if (!IS_E2E) {
    mainWindow?.webContents.once('did-finish-load', () => {
      void refreshStartupIntegrations().catch(error => console.error('[main] startup integration refresh failed', error))
    })
    if (process.platform === 'darwin') app.dock?.setIcon(brandImage('icon.png'))
    const trayImage = brandImage(process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png')
    if (process.platform === 'darwin') trayImage.setTemplateImage(true)
    tray = new Tray(trayImage)
    tray.setToolTip('Ambio')
    const revealWindow = () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow()
      if (mainWindow?.isMinimized()) mainWindow.restore()
      mainWindow?.show()
      mainWindow?.focus()
    }
    tray.on('click', revealWindow)
    tray.on('double-click', revealWindow)
  }
  // Not under tests that share the real home folder: the endpoint file there belongs to the person's own Ambio.
  if (!IS_E2E || process.env.AMBIO_E2E_TOOLS === '1') {
    void toolsGateway.start().then(() => installAmbioTools()).catch(error => console.error('[main] Ambio tools could not start', error))
  }
  refreshApplicationMenu()
  initUpdates(() => mainWindow, app.isPackaged && !IS_E2E, () => readAppSettings().checkForUpdates)
  // Launched as `ambio <path>` or through a link (Windows/Linux pass both
  // on the command line). Development passes the app directory; skip it.
  if (!IS_E2E || IS_E2E_EDITOR_OPEN) {
    handleLaunchRequests(parseLaunchRequests(process.argv, process.cwd(), [app.getAppPath()]))
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // The last window closing is an explicit quit, including on macOS.
  if (!quitting) app.quit()
})

let appShutdown: Promise<PromiseSettledResult<unknown>[]> | undefined
function stopAppServices() {
  return appShutdown ??= Promise.allSettled([
    hostStartup?.then(() => hostRuntime?.close()),
    deliveryRunner.stopAll(),
    agentChat?.close(),
    toolsGateway.stop(),
    agentSignIn?.cancelAll(),
  ])
}

let appShutdownComplete = false
app.on('before-quit', event => {
  dictation.reset()
  terminals.close()
  browserTabs.closeAll()
  browserData.flush()
  if (!appShutdownComplete) {
    event.preventDefault()
    quitting = true
    void stopAppServices().then(() => { appShutdownComplete = true; app.quit() })
    return
  }
  quitting = true
  tray?.destroy()
  tray = null
  if (attachedWatch) clearInterval(attachedWatch)
  stopArchd()
})

const shutdownOnSignal = () => {
  dictation.reset()
  terminals.close()
  quitting = true
  void stopAppServices().then(() => { stopArchd(); process.exit(0) })
}
process.on('SIGINT', shutdownOnSignal)
process.on('SIGTERM', shutdownOnSignal)

// Security: the window only ever shows Ambio. A link that would navigate it
// elsewhere opens in the browser instead; embedded web views are refused.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, navigationUrl) => {
    // Browser panel pages browse the web; their own handler keeps them to web pages.
    if (browserTabs.owns(contents)) return
    const parsedUrl = new URL(navigationUrl)
    const devOrigin = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : null
    if (parsedUrl.origin !== devOrigin && !navigationUrl.startsWith('file://')) {
      event.preventDefault()
      openLink(navigationUrl)
    }
  })
  contents.on('will-attach-webview', event => event.preventDefault())
})
