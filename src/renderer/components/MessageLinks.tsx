import { useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isHtmlPath, type FileLinkTarget } from '../../shared/agentMessageFormat'
import { fileName, isImagePath, isVideoPath } from '../../shared/attachments'
import { raiseNotice } from '../store/interruptionStore'
import { ImageLightbox } from './AttachmentImage'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'
import { copyText, revealLabel } from './fileActions'
import { LocalVideoLightbox } from './VideoPlayer'

const missing = (path: string) => raiseNotice('message-file', `${fileName(path)} is not on this computer`, `It was moved, renamed or deleted since the agent linked it: ${path}`)

function reveal(path: string) {
  void window.ambio.revealLinkedFile(path).then(found => { if (!found) missing(path) })
}

/** A right-click menu for something a message links. */
export function useLinkMenu(label: string, entries: () => ContextMenuEntry[]): { onContextMenu: (event: MouseEvent) => void; menu: ReactNode } {
  const [at, setAt] = useState<{ x: number; y: number }>()
  return {
    onContextMenu: event => { event.preventDefault(); event.stopPropagation(); setAt({ x: event.clientX, y: event.clientY }) },
    menu: at && createPortal(<ContextMenu label={label} x={at.x} y={at.y} onClose={() => setAt(undefined)}
      entries={entries().map(entry => entry === 'separator' ? entry : { ...entry, run: () => { setAt(undefined); entry.run() } })} />, document.body),
  }
}

/** What can be done with a file on this computer that a message names. */
export const fileEntries = (path: string, open: () => void): ContextMenuEntry[] => [
  { label: 'Open', run: open },
  { label: revealLabel(), run: () => reveal(path) },
  'separator',
  { label: 'Copy path', run: () => copyText(window.ambio?.platform === 'win32' ? path.replace(/\//g, '\\') : path) },
]

/**
 * A file an agent linked that is not one of the map's. A video or an image
 * opens large here, a page in the Browser panel, a document in its own app;
 * anything that could run as a program is shown in its folder instead. One
 * that is gone says so. Words an agent wrote read as a link, and a bare file
 * name as a file.
 */
export function FileLink({ target, label, children }: { target: FileLinkTarget; label: string; children: ReactNode }) {
  const [viewing, setViewing] = useState<'image' | 'video'>()
  const { absolute: path, relPath, lines } = target
  const name = fileName(path)
  const open = async () => {
    const [found] = await window.ambio.describeAttachments([path]).catch(() => [])
    if (!found) return missing(path)
    if (found.kind === 'folder') return reveal(path)
    if (isVideoPath(path)) return setViewing('video')
    if (isImagePath(path)) return setViewing('image')
    if (isHtmlPath(path)) return window.ambio.browser.openPage(path).catch(() => missing(path))
    if (!await window.ambio.openLinkedFile(path)) missing(path)
  }
  const { onContextMenu, menu } = useLinkMenu(name, () => fileEntries(path, () => { void open() }))
  const bare = !label || [name, relPath, path].some(own => own?.toLowerCase() === label.replace(/\\/g, '/').toLowerCase())
  return <>
    <button type="button" className={bare ? 'ambio-inbox__file-link' : 'ambio-inbox__link'} title={path} onClick={() => { void open() }} onContextMenu={onContextMenu}>
      {bare ? `${relPath ?? name}${lines ? `:${lines.replace('-', '–')}` : ''}` : children}
    </button>
    {menu}
    {viewing === 'image' && <ImageLightbox images={[{ path, label: label || name }]} start={0} onClose={() => setViewing(undefined)} />}
    {viewing === 'video' && <LocalVideoLightbox path={path} label={label || name} onClose={() => setViewing(undefined)} />}
  </>
}

/** A link to the web, which opens in the browser (the window's open handler), never inside Ambio. */
export function WebLink({ href, children }: { href?: string; children: ReactNode }) {
  const { onContextMenu, menu } = useLinkMenu('Link', () => [
    { label: 'Open link', run: () => { window.open(href, '_blank', 'noreferrer') } },
    { label: 'Copy link address', run: () => copyText(href!.replace(/^mailto:/i, '')) },
  ])
  if (!href) return <span>{children}</span>
  return <><a href={href} target="_blank" rel="noreferrer" title={href} onContextMenu={onContextMenu}>{children}</a>{menu}</>
}
