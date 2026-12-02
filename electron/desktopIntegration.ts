import { execFile } from 'child_process'
import fs from 'fs'
import { isAbsolute, join } from 'path'
import manifest from '../package.json' with { type: 'json' }

export interface DesktopIntegrationStatus { available: boolean; enabled: boolean; detail?: string }

const DESKTOP_FILE = 'com.ambio.app-appimage.desktop'
const OWNER = 'X-Ambio-AppImageIntegration=true'

function desktopValue(value: string): string {
  if (/[\x00-\x1f]/.test(value)) throw new Error('The path contains a control character and cannot be registered.')
  return value.replace(/\\/g, '\\\\')
}

function desktopArgument(value: string): string {
  // Escape for Exec quoting, then for the Desktop Entry value as a whole.
  return `"${desktopValue(value.replace(/["`$\\]/g, '\\$&').replace(/%/g, '%%'))}"`
}

export function appImageDesktopEntry(executable: string, icon: string): string {
  // GLib validates the first Exec word before expanding field codes. Using a
  // fixed executable lets even a literal percent in the AppImage path round
  // trip. The path and file arguments are positional, never shell source.
  const forward = desktopArgument('exec "$0" "$@"')
  const command = desktopArgument(executable)
  return [
    '[Desktop Entry]',
    OWNER,
    'Name=Ambio',
    'Type=Application',
    'Terminal=false',
    `Icon=${desktopValue(icon)}`,
    `Exec=/bin/sh -c ${forward} ${command} --no-sandbox %U`,
    'StartupWMClass=Ambio',
    `Categories=${manifest.build.linux.category};`,
    `MimeType=${[...manifest.build.linux.mimeTypes, 'x-scheme-handler/ambio'].join(';')};`,
    '',
  ].join('\n')
}

/** The AppImage is portable. Offer the same desktop entry to the user's shell if requested. */
export function appImageDesktopIntegration(options: {
  executable: string | undefined
  home: string
  dataHome: string | undefined
  icon: string
}, action?: 'enable' | 'disable' | 'refresh'): DesktopIntegrationStatus {
  const { executable } = options
  if (!executable || !isAbsolute(executable)) return { available: false, enabled: false }
  const data = options.dataHome && isAbsolute(options.dataHome) ? options.dataHome : join(options.home, '.local', 'share')
  const apps = join(data, 'applications')
  const entry = join(apps, DESKTOP_FILE)
  const iconDir = join(data, 'ambio-appimage')
  const icon = join(iconDir, 'icon.png')
  let previous: string | null = null
  let enabled = false
  try {
    try {
      if (!fs.lstatSync(entry).isFile()) throw new Error('Ambio’s desktop entry is already present and managed outside the app.')
      previous = fs.readFileSync(entry, 'utf8')
      enabled = previous.split(/\r?\n/).includes(OWNER)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (!action || action === 'refresh' && !enabled) return { available: true, enabled }
    if (previous && !enabled) throw new Error('Ambio’s desktop entry is already present and managed outside the app.')
    if (action === 'disable') {
      if (!enabled) return { available: true, enabled: false }
      fs.unlinkSync(entry)
      enabled = false
      fs.rmSync(icon, { force: true })
    } else {
      const desktop = appImageDesktopEntry(executable, icon)
      if (desktop === previous && fs.existsSync(icon)) return { available: true, enabled: true }
      fs.mkdirSync(apps, { recursive: true })
      fs.mkdirSync(iconDir, { recursive: true })
      fs.copyFileSync(options.icon, icon)
      const temporary = join(apps, `.${DESKTOP_FILE}.${process.pid}.tmp`)
      fs.writeFileSync(temporary, desktop, { flag: 'wx' })
      try { fs.renameSync(temporary, entry) } finally { fs.rmSync(temporary, { force: true }) }
      enabled = true
    }
    execFile('update-desktop-database', [apps], { timeout: 2000 }, () => { /* Some desktops use their own cache. */ })
    return { available: true, enabled }
  } catch (error) {
    return { available: true, enabled, detail: error instanceof Error ? error.message : String(error) }
  }
}
