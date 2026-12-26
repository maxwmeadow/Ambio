import { useState, type ReactNode } from 'react'
import { isHtmlPath, type FileLinkTarget } from '../../shared/agentMessageFormat'
import { fileName, isImagePath, isVideoPath } from '../../shared/attachments'
import { ImageLightbox } from './AttachmentImage'
import { copyText } from './fileActions'
import { fileEntries, missingFile, revealFile, useFileMenu } from './fileMenu'
import { LocalVideoLightbox } from './VideoPlayer'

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
    if (!found) return missingFile(path)
    if (found.kind === 'folder') return revealFile(path)
    if (isVideoPath(path)) return setViewing('video')
    if (isImagePath(path)) return setViewing('image')
    if (isHtmlPath(path)) return window.ambio.browser.openPage(path).catch(() => missingFile(path))
    if (!await window.ambio.openLinkedFile(path)) missingFile(path)
  }
  const { onContextMenu, menu } = useFileMenu(name, () => fileEntries(path, { open: () => { void open() } }))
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
  const { onContextMenu, menu } = useFileMenu('Link', () => [
    { label: 'Open link', run: () => { window.open(href, '_blank', 'noreferrer') } },
    { label: 'Copy link address', run: () => copyText(href!.replace(/^mailto:/i, '')) },
  ])
  if (!href) return <span>{children}</span>
  return <><a href={href} target="_blank" rel="noreferrer" title={href} onContextMenu={onContextMenu}>{children}</a>{menu}</>
}
