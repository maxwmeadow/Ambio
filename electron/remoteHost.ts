/**
 * Starts the host core in Electron main and gives Settings → Devices its IPC
 * (docs/REMOTE_AND_MOBILE_PLAN.md §7.3, §8.1). The host itself imports nothing
 * from Electron; what only Electron has (the keychain, the window) is passed
 * in from here.
 */
import { ipcMain, safeStorage, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { HostRuntime, type HostRuntimeOptions } from '../host/hostRuntime'
import type { KeyVault } from '../host/remote/identity'
import { CAPABILITY_ORDER } from '../src/shared/remote/routes'
import type { EffectiveCapability } from '../src/shared/remote/changes'
import type { RemoteGrantChange } from '../src/shared/remote/settings'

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
const isProjects = (value: unknown, known: (id: string) => boolean): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(id => typeof id === 'string' && known(id))

export function startRemoteHost(options: Omit<HostRuntimeOptions, 'directory' | 'auditDirectory' | 'vault' | 'onChange'> & {
  /** Default: the system keychain. */
  vault?: KeyVault
  /** ~/.ambio */
  configDir: string
  window: () => BrowserWindow | undefined
  knownProject: (id: string) => boolean
}): Promise<HostRuntime> {
  const home = options.configDir
  const ready = HostRuntime.open({
    ...options,
    directory: join(home, 'host'),
    auditDirectory: join(home, 'remote'),
    vault: options.vault ?? keychainVault,
    onChange: () => {
      const contents = options.window()?.webContents
      if (contents && !contents.isDestroyed()) contents.send('remote:changed')
    },
  })
  // Registered at once: a call made while the host opens waits for it.
  ipcMain.handle('remote:status', async () => (await ready).status())
  ipcMain.handle('remote:set-enabled', async (_event, enabled: unknown) => (await ready).setEnabled(enabled === true))
  ipcMain.handle('remote:pair', async (_event, projects: unknown, ceiling: unknown) => {
    const runtime = await ready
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
