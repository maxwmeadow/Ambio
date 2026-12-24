import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
