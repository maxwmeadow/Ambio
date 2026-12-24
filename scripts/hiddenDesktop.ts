import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { join } from 'node:path'

/** One argument as Windows programs parse their command line. */
export function quoteArgument(value: string): string {
  if (value && !/[\s"]/.test(value)) return value
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/**
 * Runs a command on a Windows desktop nobody is looking at
 * (hidden-desktop.ps1). `root` is the repository.
 */
export function runOnHiddenDesktop(root: string, command: string[], options: SpawnSyncOptions = {}) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'hidden-desktop.ps1')], {
    stdio: 'inherit', windowsHide: true, ...options,
    env: { ...process.env, ...options.env, AMBIO_HIDDEN_DESKTOP: '1', AMBIO_DESKTOP_COMMAND: command.map(quoteArgument).join(' ') },
  })
}

/**
 * Called by playwright.config.ts. App tests open real windows, which took a
 * person at the computer out of what they were doing. On Windows the run
 * starts itself again on a hidden desktop, however it was started. CI has
 * nobody at the screen; AMBIO_E2E_VISIBLE=1 shows the windows on purpose.
 */
export function keepTestsOffScreen(root: string): void {
  if (process.platform !== 'win32' || process.env.CI || process.env.AMBIO_HIDDEN_DESKTOP || process.env.AMBIO_E2E_VISIBLE === '1') return
  // An editor's test runner talks to the process it started, so it cannot be moved.
  if (process.argv[2] !== 'test') throw new Error('These tests open windows. Run them with "npx playwright test", which keeps them off your screen, or set AMBIO_E2E_VISIBLE=1 to see them.')
  const { status, error } = runOnHiddenDesktop(root, [process.execPath, ...process.execArgv, ...process.argv.slice(1)])
  // Never fall back to the person's screen.
  if (error) throw error
  process.exit(status ?? 1)
}
