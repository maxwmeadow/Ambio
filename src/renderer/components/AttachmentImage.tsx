import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { InboxIcon } from './InboxIcon'
import { dragFile } from './messageFiles'
import { fileEntries, useFileMenu } from './fileMenu'
import { Chevron } from './ui/Chevron'
import { ImageStage } from './ImageStage'

/**
 * Attached images, seen in the message box and in sent messages: a thumbnail,
 * and the image large on click. The page cannot load a file from disk, so the
 * main process reads it (attachments:preview); each image is read once.
 */

const previews = new Map<string, Promise<string>>()

export function loadPreview(path: string): Promise<string> {
  let preview = previews.get(path)
  if (!preview) {
    preview = window.ambio.previewAttachment(path)
    // A failed read is tried again next time: the file may be back.
    preview.catch(() => previews.delete(path))
    previews.set(path, preview)
  }
  return preview
}

export function useAttachmentPreview(path: string): { src?: string; failed: boolean } {
  const [state, setState] = useState<{ src?: string; failed: boolean }>({ failed: false })
  useEffect(() => {
    let active = true
    setState({ failed: false })
    loadPreview(path).then(src => { if (active) setState({ src, failed: false }) }, () => { if (active) setState({ failed: true }) })
    return () => { active = false }
  }, [path])
  return state
}

/** The thumbnail inside an image chip; an image icon until it loads, or if it cannot. */
export function AttachmentThumbnail({ path }: { path: string }) {
  const { src } = useAttachmentPreview(path)
  return <span className="ambio-inbox__thumb" aria-hidden="true">
    {src ? <img src={src} alt="" onDragStart={event => dragFile(event.dataTransfer, path)} /> : <InboxIcon name="image" size={18} />}
  </span>
}

/**
 * The frame images and videos are seen large in, over everything. Escape, the
 * close button or a click outside closes it.
 */
export function Lightbox({ path, label, kind, note, menuOpen, onClose, children }: { path: string; label: string; kind: 'image' | 'video'; note?: ReactNode; /** A menu is over it, and takes the keys. */ menuOpen?: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (menuOpen) return
    const keys = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Nothing behind the viewer hears it. A video that fills the screen leaves that first.
      event.preventDefault()
      event.stopPropagation()
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      else onClose()
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [onClose, menuOpen])
  return createPortal(<div className="ambio-lightbox" data-kind={kind} role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <figure className="ambio-lightbox__frame" role="dialog" aria-modal="true" aria-label={label}>
      <figcaption>
        <span title={path}>{label}</span>
        {note}
        <button type="button" onClick={() => { void window.ambio.openAttachment(path).catch(() => {}) }}>Open</button>
        <button type="button" className="ambio-lightbox__close" aria-label={`Close ${kind}`} onClick={onClose}><InboxIcon name="close" size={14} /></button>
      </figcaption>
      <div className="ambio-lightbox__image">{children}</div>
    </figure>
  </div>, document.body)
}

/**
 * Images large over everything, one at a time: the arrows (or
 * the arrow keys) step through the others attached alongside.
 */
export function ImageLightbox({ images, start, onClose }: { images: ReadonlyArray<{ path: string; label: string }>; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(Math.min(Math.max(0, start), images.length - 1))
  const { path, label } = images[index]
  const { src, failed } = useAttachmentPreview(path)
  const many = images.length > 1
  const { onContextMenu, menu } = useFileMenu(label, () => fileEntries(path, { attached: onClose }))
  const step = (by: number) => setIndex(current => (current + by + images.length) % images.length)
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (many && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); event.stopPropagation(); step(event.key === 'ArrowLeft' ? -1 : 1) }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [many])
  return <Lightbox path={path} label={label} kind="image" onClose={onClose} menuOpen={!!menu}
    note={many && <small aria-live="polite">{index + 1} of {images.length}</small>}>
    {src ? <ImageStage src={src} label={label} held={!!menu} onContextMenu={onContextMenu} onClose={onClose} /> : <p>{failed ? 'This image is no longer on this computer.' : 'Loading…'}</p>}
    {menu}
    {many && <>
      <button type="button" className="ambio-lightbox__step" data-side="previous" aria-label="Previous image" onClick={() => step(-1)}><Chevron size={18} direction="left" /></button>
      <button type="button" className="ambio-lightbox__step" data-side="next" aria-label="Next image" onClick={() => step(1)}><Chevron size={18} direction="right" /></button>
    </>}
  </Lightbox>
}
