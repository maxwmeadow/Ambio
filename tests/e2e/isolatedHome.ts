import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const homes: string[] = []
process.on('exit', () => {
  for (const home of homes) try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* still held; it is in the temporary folder */ }
})

/**
 * The environment of a home of its own, for one launch of Ambio. Without it a
 * spec opens the profile of the person at the computer: it starts from the
 * sidebar, drafts and settings they left, and saves over them.
 */
export function isolatedHomeEnv(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), 'ambio-e2e-home-'))
  homes.push(home)
  const APPDATA = join(home, 'AppData', 'Roaming'), LOCALAPPDATA = join(home, 'AppData', 'Local')
  for (const dir of [APPDATA, LOCALAPPDATA]) mkdirSync(dir, { recursive: true })
  return { HOME: home, USERPROFILE: home, APPDATA, LOCALAPPDATA }
}

/**
 * A PATH with the system's folders and Git's after `first`, and nothing else
 * installed here. An agent on this computer would be found on the full PATH:
 * on Windows Ambio looks for a claude.exe in every folder before any npm package.
 */
export function pathWithoutAgents(...first: string[]): string {
  const windows = process.platform === 'win32'
  const git = (process.env.PATH ?? '').split(delimiter).find(dir => dir && existsSync(join(dir, windows ? 'git.exe' : 'git')))
  const system = windows ? [join(process.env.SystemRoot ?? 'C:/Windows', 'System32')] : ['/usr/bin', '/bin']
  return [...first, ...system, ...(git ? [git] : [])].join(delimiter)
}

/**
 * For a spec that runs Ambio as a person does, without AMBIO_E2E. That Ambio
 * keeps the agents it finds up to date, and closing it with the test once cut
 * off an update of the developer's own Codex and left it broken. So it finds
 * none, and `home` has updates turned off for any outside PATH.
 */
export function withoutRealAgents(home: string): Record<string, string> {
  mkdirSync(join(home, '.ambio'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'settings.json'), JSON.stringify({ updateAgents: false }))
  return { PATH: pathWithoutAgents() }
}
