import { useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { fileName, isImagePath } from '../../shared/attachments'
import { raiseNotice } from '../store/interruptionStore'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'
import { copyText, revealLabel } from './fileActions'
import { attachToMessage, copyImage } from './messageFiles'

export const missingFile = (path: string) => raiseNotice('message-file', `${fileName(path)} is not on this computer`, `It was moved, renamed or deleted since the agent linked it: ${path}`)

export function revealFile(path: string) {
  void window.ambio.revealLinkedFile(path).then(found => { if (!found) missingFile(path) })
}

/** A right-click menu for something a conversation shows or links. */
export function useFileMenu(label: string, entries: () => ContextMenuEntry[]): { onContextMenu: (event: MouseEvent) => void; menu: ReactNode } {
  const [at, setAt] = useState<{ x: number; y: number }>()
  return {
    onContextMenu: event => { event.preventDefault(); event.stopPropagation(); setAt({ x: event.clientX, y: event.clientY }) },
    menu: at && createPortal(<ContextMenu label={label} x={at.x} y={at.y} onClose={() => setAt(undefined)}
      entries={entries().map(entry => entry === 'separator' ? entry : { ...entry, run: () => { setAt(undefined); entry.run() } })} />, document.body),
  }
}

/**
 * What can be done with a file on this computer that a conversation shows.
 * `attached` runs once it went to the message box; false for one already there.
 */
export function fileEntries(path: string, { open, attached }: { open?: () => void; attached?: false | (() => void) } = {}): ContextMenuEntry[] {
  return [
    ...(open ? [{ label: 'Open', run: open }] : []),
    ...(attached === false ? [] : [{ label: 'Add to message', run: () => { void attachToMessage(path).then(() => attached?.()) } }]),
    { label: revealLabel(), run: () => revealFile(path) },
    'separator',
    ...(isImagePath(path) ? [{ label: 'Copy image', run: () => { void copyImage(path) } }] : []),
    { label: 'Copy path', run: () => copyText(window.ambio?.platform === 'win32' ? path.replace(/\//g, '\\') : path) },
  ]
}
