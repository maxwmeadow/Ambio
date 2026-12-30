/**
 * Whether the person can see Ambio now, which is when it tells them things in
 * its own window and not with a system notification. Having the keyboard is not
 * the question: a window in plain sight on another display does not have it.
 */
import { execFile } from 'node:child_process'
import { powerMonitor, type BrowserWindow } from 'electron'

/** How much of the window has to show, in percent. A sliver behind a browser is not in sight. */
export const IN_SIGHT = 50

export type PresenceWindow = Pick<BrowserWindow, 'isDestroyed' | 'isVisible' | 'isMinimized' | 'isFocused' | 'getNativeWindowHandle'> & {
  webContents: Pick<BrowserWindow['webContents'], 'executeJavaScript'>
}

export interface PresenceSources {
  platform: NodeJS.Platform
  locked: () => boolean
  /** Percent of a Windows window nothing covers (archd window-shown). */
  shown: (handle: string) => Promise<number>
}

/** Where it cannot be known, it is out of sight: a notification too many is better than one missed. */
export async function inSight(window: PresenceWindow | null | undefined, sources: PresenceSources): Promise<boolean> {
  if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized() || sources.locked()) return false
  if (window.isFocused()) return true
  try {
    if (sources.platform === 'win32') {
      const handle = window.getNativeWindowHandle()
      return await sources.shown((handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString()) >= IN_SIGHT
    }
    // macOS hides the page of a window others cover. Linux does not say.
    if (sources.platform === 'darwin') return await window.webContents.executeJavaScript('document.visibilityState') === 'visible'
  } catch { /* Not known. */ }
  return false
}

export function presenceSources(archd: () => string): PresenceSources {
  return {
    platform: process.platform,
    locked: () => powerMonitor.getSystemIdleState(3600) === 'locked',
    shown: handle => new Promise((resolve, reject) => {
      execFile(archd(), ['window-shown', handle], { timeout: 3000, windowsHide: true }, (error, stdout) => {
        const share = Number.parseInt(stdout, 10)
        if (error || !Number.isFinite(share)) reject(error ?? new Error('archd did not say how much of the window shows'))
        else resolve(share)
      })
    }),
  }
}
