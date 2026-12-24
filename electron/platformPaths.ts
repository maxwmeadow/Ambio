import { existsSync, readdirSync } from 'fs'
import { basename, join } from 'path'
import os from 'os'
import { execSync } from 'child_process'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'

/** Creation identity for recovering an owned process without blocking Electron.
 * Empty means gone, null means unverifiable; never kill on PID alone. */
export async function processStartIdentity(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  try { process.kill(pid, 0) } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? '' : null }
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)
      if (fields[0] === 'Z') return ''
      return `${(await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()}:${fields[19]}`
    }
    const command = process.platform === 'win32' ? 'powershell.exe' : '/bin/ps'
    const args = process.platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks`] : ['-p', String(pid), '-o', 'lstart=']
    return await new Promise<string | null>(resolve => execFile(command, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 }, (error, output) => resolve(error ? null : output.trim() || null)))
  } catch {
    try { process.kill(pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return '' }
    return null
  }
}

export interface PlatformPaths {
  homeDir: string
  appDataDir: string
  configDir: string
  isMac: boolean
  isWin: boolean
  isLinux: boolean
}

/**
 * Normalizes OS-specific application data and configuration directories.
 * - macOS: ~/Library/Application Support
 * - Windows: %APPDATA% (AppData/Roaming)
 * - Linux: $XDG_CONFIG_HOME or ~/.config
 */
export function getPlatformPaths(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): PlatformPaths {
  const isMac = platform === 'darwin'
  const isWin = platform === 'win32'
  const isLinux = !isMac && !isWin

  const appDataDir = isWin
    ? (env.APPDATA ?? join(homeDir, 'AppData', 'Roaming'))
    : isMac
      ? join(homeDir, 'Library', 'Application Support')
      : (env.XDG_CONFIG_HOME ?? join(homeDir, '.config'))

  const configDir = isWin
    ? appDataDir
    : isMac
      ? join(homeDir, 'Library', 'Application Support')
      : (env.XDG_CONFIG_HOME ?? join(homeDir, '.config'))

  return { homeDir, appDataDir, configDir, isMac, isWin, isLinux }
}

/**
 * Every place Claude Desktop might keep its MCP configuration, best first.
 *
 * Windows Claude can use a per-install directory under Claude-Data. Older
 * Store builds kept the config in the package's LocalCache, and Win32 builds
 * can use %APPDATA%\Claude.
 */
export function getClaudeDesktopConfigCandidates(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  explicitAppDataDir?: string,
  localAppDataDir?: string,
): string[] {
  const paths = getPlatformPaths(homeDir, platform)
  const roaming = join(explicitAppDataDir ?? paths.appDataDir, 'Claude', 'claude_desktop_config.json')
  if (!paths.isWin) return [roaming]

  // The machine's own LOCALAPPDATA belongs to the machine's own home. Asked
  // about any other home (a test's, another user's), it would point at this
  // user's real Store install: read as someone else's, and written to.
  const localAppData = localAppDataDir
    ?? (homeDir === os.homedir() ? process.env.LOCALAPPDATA : undefined)
    ?? join(homeDir, 'AppData', 'Local')
  const installations = (folder: string, ...segments: string[]): string[] => {
    const root = join(localAppData, folder)
    try {
      return readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name.toLowerCase().startsWith('claude_'))
        .map(entry => join(root, entry.name, ...segments, 'claude_desktop_config.json'))
    } catch { return [] }
  }

  return [
    ...installations('Claude-Data'),
    ...installations('Packages', 'LocalCache', 'Roaming', 'Claude'),
    roaming,
  ]
}

/**
 * Where Claude Desktop's MCP configuration should be read and written. An
 * config file that already exists wins over an install with no config yet.
 */
export function getClaudeDesktopConfigPath(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  explicitAppDataDir?: string,
  localAppDataDir?: string,
): string {
  const candidates = getClaudeDesktopConfigCandidates(homeDir, platform, explicitAppDataDir, localAppDataDir)
  return candidates.find(candidate => existsSync(candidate))
    ?? candidates.find(candidate => existsSync(join(candidate, '..')))
    ?? candidates[candidates.length - 1]
}

/**
 * Returns the platform-specific path for VS Code User-level global mcp.json.
 */
export function getVsCodeUserMcpPath(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  insiders = false,
  explicitAppDataDir?: string,
): string {
  const paths = getPlatformPaths(homeDir, platform)
  const appData = explicitAppDataDir ?? paths.appDataDir
  const appFolder = insiders ? 'Code - Insiders' : 'Code'
  return join(appData, appFolder, 'User', 'mcp.json')
}

/**
 * Returns the platform-specific path for Zed's settings.json.
 */
export function getZedConfigPath(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  explicitAppDataDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const paths = getPlatformPaths(homeDir, platform, env)
  if (paths.isWin) {
    return join(explicitAppDataDir ?? paths.appDataDir, 'Zed', 'settings.json')
  }
  // Zed deviates from the platform convention on macOS: it reads ~/.config/zed,
  // not Application Support. Redirect it in tests through homeDir.
  if (paths.isMac) {
    return join(homeDir, '.config', 'zed', 'settings.json')
  }
  // Linux: Zed reads the XDG config directory, which configDir already
  // resolves ($XDG_CONFIG_HOME, else ~/.config). Deliberately not
  // explicitAppDataDir - that parameter describes an application-data root,
  // which is a different location on macOS and only coincides with the config
  // directory on Linux. It applies to Windows alone here.
  return join(paths.configDir, 'zed', 'settings.json')
}

/** An IDE's settings folder: its product and release, unlike Toolbox, consent or shared caches. */
const JETBRAINS_PRODUCT = /^[A-Za-z]+(\d{4})\.(\d+)$/

/** AI Assistant took up ~/.ai/mcp/mcp.json in 2025.3. */
export function jetBrainsReadsMcpJson(directory: string): boolean {
  const release = JETBRAINS_PRODUCT.exec(basename(directory))
  return !!release && (Number(release[1]) > 2025 || release[1] === '2025' && Number(release[2]) >= 3)
}

/**
 * Finds all installed JetBrains product configuration directories.
 * e.g. ~/Library/Application Support/JetBrains/IntelliJIdea2025.2
 */
export function findJetBrainsDirectories(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  explicitAppDataDir?: string,
): string[] {
  const paths = getPlatformPaths(homeDir, platform)
  const appData = explicitAppDataDir ?? paths.appDataDir
  const jetbrainsRoot = join(appData, 'JetBrains')
  if (!existsSync(jetbrainsRoot)) return []

  try {
    const entries = readdirSync(jetbrainsRoot, { withFileTypes: true })
    return entries
      .filter(entry => entry.isDirectory() && JETBRAINS_PRODUCT.test(entry.name))
      .map(entry => join(jetbrainsRoot, entry.name))
  } catch {
    return []
  }
}

/**
 * Highest-versioned Node installed under a version manager's versions directory,
 * e.g. ~/.nvm/versions/node/v22.5.1/bin/node. Returns null when none is usable.
 */
function newestManagedNode(versionsDir: string): string | null {
  if (!existsSync(versionsDir)) return null
  try {
    const parsed = readdirSync(versionsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => ({
        name: entry.name,
        parts: entry.name.replace(/^v/, '').split('.').map(Number),
      }))
      .filter(candidate => candidate.parts.length > 0 && candidate.parts.every(Number.isFinite))
      .sort((a, b) =>
        (b.parts[0] - a.parts[0]) || (b.parts[1] - a.parts[1]) || (b.parts[2] - a.parts[2]))

    for (const candidate of parsed) {
      const binary = join(versionsDir, candidate.name, 'bin', 'node')
      if (existsSync(binary)) return binary
    }
  } catch {
    // An unreadable directory just means this manager cannot answer.
  }
  return null
}

/**
 * Resolves the absolute path to `node` for GUI applications.
 *
 * GUI desktop apps on macOS/Linux launched outside a shell often run with a
 * stripped system PATH (/usr/bin:/bin:/usr/sbin:/sbin) and cannot locate `node`
 * if it was installed by a version manager. Every manager listed here is
 * actually probed - fnm, nvm, Volta, asdf - plus Homebrew (both Apple Silicon
 * and Intel prefixes) and the system package.
 */
export function resolveNodeCommand(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  // Windows GUI apps inherit a usable PATH, and node.exe is not laid out this way.
  if (platform === 'win32') return 'node'

  const candidates = [
    // fnm: the `default` alias tracks whatever `fnm default` last selected.
    join(homeDir, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'node'),
    join(homeDir, '.fnm', 'aliases', 'default', 'bin', 'node'),
    join(homeDir, '.fnm', 'current', 'bin', 'node'),
    // nvm and asdf keep versions side by side; take the newest installed.
    newestManagedNode(join(homeDir, '.nvm', 'versions', 'node')),
    // Volta and asdf both expose a stable shim directory.
    join(homeDir, '.volta', 'bin', 'node'),
    join(homeDir, '.asdf', 'shims', 'node'),
    newestManagedNode(join(homeDir, '.asdf', 'installs', 'nodejs')),
    // Homebrew: Apple Silicon prefix first, then Intel, then the system.
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ].filter((candidate): candidate is string => typeof candidate === 'string')

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  // Last resort. This only helps when Ambio was launched from a shell that
  // already had node on PATH - in which case bare `node` would have worked
  // anyway - but it costs nothing and covers layouts not listed above.
  try {
    const found = execSync('command -v node 2>/dev/null', { encoding: 'utf8' }).trim()
    if (found && existsSync(found)) return found
  } catch {
    // No shell, or no node: fall through to the bare command.
  }

  return 'node'
}
