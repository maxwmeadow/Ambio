import fs from 'fs'
import { randomBytes } from 'crypto'
import { dirname, isAbsolute, join, relative } from 'path'

/**
 * How another program starts Ambio's MCP servers, at any time and with Ambio
 * closed. The command is written into other apps' settings, so every path in
 * it has to be there tomorrow.
 */
export interface AppPlace {
  packaged: boolean
  platform: NodeJS.Platform
  execPath: string
  resourcesPath: string
  env: NodeJS.ProcessEnv
}

/** Set when this copy of Ambio runs from an AppImage, whose own files are mounted only while it is open. */
function appImage(place: AppPlace): { file: string; mount: string } | undefined {
  const { APPIMAGE: file, APPDIR: mount } = place.env
  if (!place.packaged || place.platform !== 'linux' || !file || !mount) return undefined
  // Between Windows drives, where the tests also run, there is no relative path and the whole one comes back.
  const inside = relative(mount, place.resourcesPath)
  return inside.startsWith('..') || isAbsolute(inside) ? undefined : { file, mount }
}

/** Why this copy of Ambio must not be written into another app's settings yet. */
export function temporaryPlace(place: AppPlace): string | undefined {
  if (!place.packaged || place.platform !== 'darwin') return undefined
  // macOS runs a quarantined app from a random read-only copy, and a disk image
  // is gone once it is ejected.
  return /\/AppTranslocation\//.test(place.execPath) || place.execPath.startsWith('/Volumes/')
    ? 'Ambio is running from a temporary place. Move Ambio to your Applications folder and open it from there, then add it to your agents.' : undefined
}

/** Copy a file into place unless the same one is there. A program running from the old copy keeps it. */
export function stableCopy(source: string, target: string): string {
  const from = fs.statSync(source)
  // Whole seconds: finer times do not survive being set on every file system.
  const stamp = Math.floor(from.mtimeMs / 1000)
  try {
    const to = fs.statSync(target)
    if (to.size === from.size && Math.floor(to.mtimeMs / 1000) === stamp) return target
  } catch { /* not there yet */ }
  fs.mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`
  try {
    fs.copyFileSync(source, temporary)
    fs.chmodSync(temporary, 0o755)
    fs.utimesSync(temporary, stamp, stamp)
    fs.renameSync(temporary, target)
  } finally { fs.rmSync(temporary, { force: true }) }
  return target
}

/**
 * The packaged launch: `archd mcp-run <runtime> <script>`. From an AppImage the
 * launcher is a copy outside the mount, the runtime is the AppImage file and
 * the script is named relative to it; archd starts the AppImage as Node and
 * loads the script from wherever that run mounts it.
 */
export function packagedLaunch(place: AppPlace, archd: string, script: string, launcherDir: string): { command: string; args: string[] } {
  const image = appImage(place)
  const path = join(place.resourcesPath, 'mcp', script)
  if (!image) return { command: archd, args: ['mcp-run', place.execPath, path] }
  return { command: stableCopy(archd, join(launcherDir, 'archd')), args: ['mcp-run', image.file, relative(image.mount, path)] }
}
