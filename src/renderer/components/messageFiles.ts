import { attachmentReference, fileName } from '../../shared/attachments'
import { raiseNotice } from '../store/interruptionStore'
import { loadPreview } from './AttachmentImage'

/**
 * What a file or image already in a conversation can do besides open: be
 * copied, and go with the next message. The message box listens for the
 * event, so any part of the app can hand it something.
 */

const reason = (cause: unknown) => cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(cause)

/** Attaches a file on this computer to the message being written. */
export async function attachToMessage(path: string): Promise<void> {
  const [found] = await window.ambio.describeAttachments([path]).catch(() => [])
  if (!found) return raiseNotice('message-file', `${fileName(path)} is not on this computer`, `It was moved, renamed or deleted: ${path}`)
  window.dispatchEvent(new CustomEvent('ambio:open-agent-dispatch', { detail: { code: [attachmentReference(found)] } }))
}

/** Puts the picture itself on the clipboard, as other apps paste it. */
export async function copyImage(path: string): Promise<void> {
  try {
    const image = new Image()
    image.src = await loadPreview(path)
    await image.decode()
    // Drawn again as PNG: the clipboard takes no SVG, WebP or GIF.
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    const png = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'))
    if (!png) throw new Error('The image could not be read.')
    await window.ambio.copyImage(new Uint8Array(await png.arrayBuffer()))
  } catch (cause) {
    raiseNotice('copy-image', `Could not copy ${fileName(path)}`, reason(cause))
  }
}

/** Marks a drag as a file from the conversation, by its path on this computer. */
const DRAGGED_FILE = 'application/x-ambio-file'

export function dragFile(transfer: DataTransfer, path: string): void {
  transfer.setData(DRAGGED_FILE, path)
  transfer.effectAllowed = 'copy'
}

export const carriesFile = (transfer: DataTransfer) => transfer.types.includes(DRAGGED_FILE)
export const draggedFile = (transfer: DataTransfer) => transfer.getData(DRAGGED_FILE)
