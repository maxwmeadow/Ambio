import { spawnSync } from 'child_process'
import fs from 'fs'
import { delimiter, dirname, join } from 'path'

// The `ambio` terminal command: `ambio .` opens the current folder, like
// `code .`. It is a tiny script that launches the installed app with the
// arguments; a running Ambio receives them through its single-instance lock.

export interface CliInstallResult {
  ok: boolean
  /** Where the command was written. */
  path?: string
  /** What to do by hand when Ambio could not finish the job. */
  manual?: string
  detail: string
}

export function launcherScript(executable: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return `@echo off\r\nstart "" "${executable}" %*\r\n`
  }
  // nohup and the background job keep the app alive after the terminal closes.
  return `#!/bin/sh\n# Opens Ambio. Installed by Ambio (Settings → Advanced).\nnohup "${executable}" "$@" >/dev/null 2>&1 &\n`
}

/** A directory already on PATH that this user can write to, if there is one. */
export function writableDirOnPath(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string | null {
  const onPath = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const preferred = platform === 'win32'
    ? []
    : [join(home, '.local', 'bin'), join(home, 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const dir of preferred) {
    if (!onPath.includes(dir)) continue
    try {
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    } catch { /* not writable */ }
  }
  return null
}

/**
 * Add or remove one folder in the user's PATH with the script the installer
 * also runs (resources/windows/ambio-path.ps1), so both keep PATH the same
 * way. `key` is for tests: a scratch registry key instead of the real one.
 */
export function runPathScript(script: string, action: 'add' | 'remove' | 'check', folder: string, key?: string): boolean {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-Action', action, '-Folder', folder, ...(key ? ['-Key', key] : [])], { windowsHide: true, timeout: 30000 })
  return result.status === 0
}

export function installCliLauncher(options: {
  executable: string
  configDir: string
  env?: NodeJS.ProcessEnv
  home: string
  platform?: NodeJS.Platform
  /** Windows: the PATH script shipped with the app. */
  pathScript?: string
  /** Windows tests: a scratch registry key in place of the user's environment. */
  pathKey?: string
}): CliInstallResult {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const script = launcherScript(options.executable, platform)
  const name = platform === 'win32' ? 'ambio.cmd' : 'ambio'
  const binDir = join(options.configDir, 'bin')

  if (platform === 'win32') {
    // The installer puts the command beside the app (resources/windows/command-line.nsh);
    // a copy unpacked from the zip writes its own into Ambio's folder.
    const installerBin = join(dirname(options.executable), 'bin')
    const folder = fs.existsSync(join(installerBin, name)) ? installerBin : binDir
    if (folder === binDir) {
      fs.mkdirSync(binDir, { recursive: true })
      fs.writeFileSync(join(binDir, name), script)
      // Git Bash runs the extensionless one; PowerShell and cmd the .cmd.
      fs.writeFileSync(join(binDir, 'ambio'), launcherScript(options.executable, 'linux'))
    }
    const own = join(folder, name)
    if (options.pathScript && runPathScript(options.pathScript, 'add', folder, options.pathKey)) {
      return { ok: true, path: own, detail: 'The ambio command is on your PATH. Open a new terminal and run: ambio .' }
    }
    return {
      ok: false, path: own, manual: folder,
      detail: `Add ${folder} to your PATH (Settings → System → About → Advanced system settings → Environment Variables), then open a new terminal and run: ambio .`,
    }
  }

  // Always keep a copy in Ambio's own folder; it is what manual steps point at.
  fs.mkdirSync(binDir, { recursive: true })
  const own = join(binDir, name)
  fs.writeFileSync(own, script, { mode: 0o755 })

  const target = writableDirOnPath(env, options.home, platform)
  if (!target) {
    const command = `sudo ln -sf "${own}" /usr/local/bin/ambio`
    return { ok: false, path: own, manual: command, detail: `Run this once in a terminal to finish: ${command}` }
  }
  const installed = join(target, name)
  try { fs.rmSync(installed, { force: true }) } catch { /* replaced below */ }
  // A link keeps one copy to update. Where links are not permitted (some
  // mounted and locked-down file systems), the script itself is placed there.
  try { fs.symlinkSync(own, installed) } catch { fs.writeFileSync(installed, script, { mode: 0o755 }) }
  return { ok: true, path: installed, detail: `Installed ${installed}. Open a new terminal and run: ambio .` }
}
