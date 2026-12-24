/**
 * Starts the host core in Electron main and gives Settings → Devices its IPC
 * (docs/REMOTE_AND_MOBILE_PLAN.md §7.3, §8.1). The host itself imports nothing
 * from Electron; what only Electron has (the keychain, the window) is passed
 * in from here.
 */
import { Notification, app, ipcMain, powerMonitor, powerSaveBlocker, safeStorage, shell, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { HostRuntime, type HostRuntimeOptions } from '../host/hostRuntime'
import type { KeyVault } from '../host/remote/identity'
import { ACCOUNTS_ORIGIN } from '../src/shared/remote/accounts'
import { SEARCH_QUERY_MAX } from '../src/shared/conversationSearch'
import { CAPABILITY_ORDER } from '../src/shared/remote/routes'
import type { EffectiveCapability } from '../src/shared/remote/changes'
import type { RemoteGrantChange, RemoteStatus, RemoteWay } from '../src/shared/remote/settings'

/** Seals the host's key with the system keychain. A keychain Electron cannot use (Linux's basic text store) is refused. */
export const keychainVault: KeyVault = {
  async seal(plain) {
    if (!(await safeStorage.isAsyncEncryptionAvailable()) || (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) {
      throw new Error('this computer has no keychain Ambio can use to protect it')
    }
    return (await safeStorage.encryptStringAsync(plain)).toString('base64')
  },
  async open(sealed) {
    return (await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'))).result
  },
}

const isCapability = (value: unknown): value is EffectiveCapability => CAPABILITY_ORDER.includes(value as EffectiveCapability)
const isWay = (value: unknown): value is RemoteWay => value === 'ambio' || value === 'custom' || value === 'tailscale'
const isProjects = (value: unknown, known: (id: string) => boolean): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(id => typeof id === 'string' && known(id))

function remoteSleepBlocker() {
  // Electron reports AC power changes on Windows and macOS.
  if (process.platform !== 'win32' && process.platform !== 'darwin') return (_status: RemoteStatus) => {}
  let enabled = false
  let blocker: number | undefined
  const refresh = () => {
    if (enabled && !powerMonitor.isOnBatteryPower()) {
      blocker ??= powerSaveBlocker.start('prevent-app-suspension')
    } else if (blocker !== undefined) {
      powerSaveBlocker.stop(blocker)
      blocker = undefined
    }
  }
  powerMonitor.on('on-ac', refresh)
  powerMonitor.on('on-battery', refresh)
  powerMonitor.on('resume', refresh)
  app.once('will-quit', () => {
    powerMonitor.off('on-ac', refresh)
    powerMonitor.off('on-battery', refresh)
    powerMonitor.off('resume', refresh)
    enabled = false
    refresh()
  })
  return (status: RemoteStatus) => {
    enabled = status.enabled && status.listening && status.keepAwakeWhilePluggedIn
    refresh()
  }
}

export function startRemoteHost(options: Omit<HostRuntimeOptions, 'directory' | 'auditDirectory' | 'vault' | 'onChange'> & {
  /** Default: the system keychain. */
  vault?: KeyVault
  /** ~/.ambio */
  configDir: string
  window: () => BrowserWindow | undefined
  /** The person deleted a conversation. */
  forgotten?(conversationId: string): void
  knownProject: (id: string) => boolean
}): Promise<HostRuntime> {
  const home = options.configDir
  const updateSleepBlocker = remoteSleepBlocker()
  const ready = HostRuntime.open({
    ...options,
    directory: join(home, 'host'),
    auditDirectory: join(home, 'remote'),
    vault: options.vault ?? keychainVault,
    // The Ambio account's pages open in the browser: the accounts service's sign-in page, and the https checkout and manage pages it returns.
    openUrl: url => { if (url.startsWith(`${ACCOUNTS_ORIGIN}/`) || url.startsWith('https://')) void shell.openExternal(url) },
    notify: notice => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: notice.title, body: notice.body })
      notification.on('click', () => { const window = options.window(); if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus() } })
      notification.show()
    },
    onChange: () => {
      const contents = options.window()?.webContents
      if (contents && !contents.isDestroyed()) contents.send('remote:changed')
    },
  }).then(runtime => {
    updateSleepBlocker(runtime.status())
    return runtime
  })
  // Registered at once: a call made while the host opens waits for it.
  ipcMain.handle('conversations:search', async (_event, workspaceIds: unknown, query: unknown, limit: unknown) => {
    if (typeof query !== 'string' || query.length > SEARCH_QUERY_MAX || !Array.isArray(workspaceIds)) throw new Error('Invalid search.')
    const known = workspaceIds.filter((id): id is string => typeof id === 'string' && options.knownProject(id))
    return (await ready).search(known, query, typeof limit === 'number' ? Math.min(Math.max(1, Math.floor(limit)), 50) : 8)
  })
  ipcMain.handle('conversations:forget', async (_event, conversationId: unknown) => {
    if (typeof conversationId !== 'string' || !conversationId) throw new Error('Invalid conversation.')
    options.forgotten?.(conversationId)
    ;(await ready).indexer.forget(conversationId)
  })
  ipcMain.handle('remote:status', async () => (await ready).status())
  ipcMain.handle('remote:set-enabled', async (_event, enabled: unknown) => {
    const status = await (await ready).setEnabled(enabled === true)
    updateSleepBlocker(status)
    return status
  })
  ipcMain.handle('remote:connect', async (_event, way: unknown, url: unknown) => {
    if (!isWay(way)) throw new Error('Choose how phones reach this computer.')
    if (way === 'custom' && typeof url !== 'string') throw new Error('Enter the relay’s address.')
    const status = await (await ready).connect(way, way === 'custom' ? url as string : undefined)
    updateSleepBlocker(status)
    return status
  })
  ipcMain.handle('remote:account-sign-in', async () => (await ready).signIn())
  ipcMain.handle('remote:account-sign-out', async () => (await ready).signOut())
  ipcMain.handle('remote:account-cancel', async () => (await ready).cancelSignIn())
  ipcMain.handle('remote:account-refresh', async () => (await ready).refreshAccount())
  ipcMain.handle('remote:account-buy-pro', async (_event, interval: unknown) => (await ready).buyPro(interval === 'yearly' ? 'yearly' : 'monthly'))
  ipcMain.handle('remote:account-manage-pro', async () => (await ready).managePro())
  ipcMain.handle('remote:account-delete', async () => (await ready).deleteAccount())
  ipcMain.handle('remote:account-add-sign-in', async (_event, provider: unknown) => {
    if (provider !== 'apple' && provider !== 'google' && provider !== 'github') throw new Error('Choose a sign-in to add.')
    return (await ready).addSignIn(provider)
  })
  ipcMain.handle('remote:set-keep-awake', async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Choose whether to keep this computer awake.')
    const status = (await ready).setKeepAwakeWhilePluggedIn(enabled)
    updateSleepBlocker(status)
    return status
  })
  ipcMain.handle('remote:pair', async (_event, projects: unknown, ceiling: unknown) => {
    const runtime = await ready
    // Without projects: every project, each chat's access chosen on the phone.
    if (projects === undefined) return runtime.pair()
    if (!isProjects(projects, options.knownProject)) throw new Error('Choose the projects this device may use.')
    if (!isCapability(ceiling)) throw new Error('Choose what agents started from this device may do.')
    return runtime.pair(projects, ceiling)
  })
  ipcMain.handle('remote:revoke', async (_event, deviceId: unknown) => {
    const runtime = await ready
    if (typeof deviceId !== 'string') throw new Error('Invalid device.')
    runtime.revoke(deviceId)
    return runtime.status()
  })
  ipcMain.handle('remote:set-grants', async (_event, deviceId: unknown, change: RemoteGrantChange) => {
    const runtime = await ready
    if (typeof deviceId !== 'string' || !change || typeof change !== 'object') throw new Error('Invalid device.')
    const next: RemoteGrantChange = {}
    if (change.projects !== undefined) {
      if (!isProjects(change.projects, options.knownProject)) throw new Error('Choose the projects this device may use.')
      next.projects = change.projects
    }
    if (change.ceiling !== undefined) {
      if (!isCapability(change.ceiling)) throw new Error('Invalid limit.')
      next.ceiling = change.ceiling
    }
    if (typeof change.approve === 'boolean') next.approve = change.approve
    if (typeof change.converse === 'boolean') next.converse = change.converse
    return runtime.setGrants(deviceId, next)
  })
  return ready
}
