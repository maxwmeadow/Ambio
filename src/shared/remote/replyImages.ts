/**
 * Images agents put in their replies, read by a phone (WORK.md
 * `mobile-reply-images`). A reply names an image the desktop's way,
 * `![caption](path)` read by messageImageSource; web images load directly,
 * and a file on the computer comes back from the host with `image.read`, in
 * chunks the size of `attachment.put`'s, so each answer fits the end-to-end
 * frames of plan §8.2. The host serves only an image a reply in that
 * conversation names, inside the project, the turn's worktree or Codex's own
 * generated images, up to the attachments' size limit.
 */
import { messageImageSource, repairImagePaths } from '../agentMessageFormat.ts'
import { REMOTE_ATTACHMENT_MAX_BYTES, UPLOAD_CHUNK_BYTES, formatBytes } from './attachments.ts'

/** Largest image a phone reads: the same limit as what it uploads. */
export const REPLY_IMAGE_MAX_BYTES = REMOTE_ATTACHMENT_MAX_BYTES
/** Bytes per answer before base64: the same as an upload's chunk. */
export const REPLY_IMAGE_CHUNK_BYTES = UPLOAD_CHUNK_BYTES

/** What a phone asks for: the image `src` as the turn's reply wrote it, and which chunk. */
export interface ReplyImageRequest {
  conversationId: string
  turnId: string
  src: string
  /** Which chunk, from 0. */
  index: number
}

/** One chunk of an image. */
export interface ReplyImageChunk {
  /** The file's name. */
  name: string
  /** Its MIME type. */
  type: string
  /** The whole file's size in bytes. */
  size: number
  index: number
  count: number
  /** This chunk's bytes, base64. */
  data: string
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
}

/** An image file's MIME type by its extension, or undefined for anything else. */
export function imageType(path: string): string | undefined {
  return IMAGE_TYPES[(path.split(/[\\/]/).pop() ?? '').split('.').pop()?.toLowerCase() ?? '']
}

/** How many chunks an image of this size comes in. */
export const replyImageChunks = (size: number) => Math.max(1, Math.ceil(size / REPLY_IMAGE_CHUNK_BYTES))

/** Why an image of this size is not read, or undefined when it is. */
export function replyImageTooLarge(name: string, size: number): string | undefined {
  return size > REPLY_IMAGE_MAX_BYTES ? `${name} is ${formatBytes(size)}; images can be up to ${formatBytes(REPLY_IMAGE_MAX_BYTES)}.` : undefined
}

/** What a phone says when the image is not there. */
export const missingImageText = (name: string) => `${name} is not on this computer.`

/** An image link's target: `<...>` written with spaces, or a plain one, with any title after it. */
const IMAGE_LINK = /!\[(?:[^\]\\]|\\.)*\]\(\s*(?:<([^>\n]*)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g

/**
 * Every file a reply shows as an image, resolved as messageImageSource reads
 * them against `projectRoot`. The host checks a phone's request against these,
 * so it can read only what an agent put in a reply.
 */
export function replyImagePaths(text: string, projectRoot?: string): string[] {
  const paths: string[] = []
  for (const match of repairImagePaths(text).matchAll(IMAGE_LINK)) {
    const source = messageImageSource((match[1] ?? match[2] ?? '').replace(/\\([^\w\s])/g, '$1'), projectRoot)
    if (source?.kind === 'file' && !paths.includes(source.path)) paths.push(source.path)
  }
  return paths
}

/** Reads one chunk of a reply's image from the computer. */
export type ReadImageChunk = (request: ReplyImageRequest) => Promise<ReplyImageChunk>

/** Images read before, kept on the device with their conversation. */
export interface KeptReplyImages {
  find(request: Omit<ReplyImageRequest, 'index'>): Promise<string | undefined>
  /** Keeps an image just read; its new address, or undefined when it could not be kept. */
  keep(request: Omit<ReplyImageRequest, 'index'>, type: string, data: string): Promise<string | undefined>
}

export type LoadedReplyImage =
  | { state: 'ready'; uri: string; name: string }
  | { state: 'missing'; name: string; message: string }
  | { state: 'failed'; name: string; message: string }

/**
 * The phone's reply images from one computer, kept by path: an image shown in
 * several replies, or again after scrolling, is read once. A failure other
 * than a missing file is not kept, so it is tried again next time.
 */
export class ReplyImageCache {
  private readonly read: ReadImageChunk
  private readonly kept?: KeptReplyImages
  private readonly loaded = new Map<string, Promise<LoadedReplyImage>>()
  private readonly settled = new Map<string, LoadedReplyImage>()

  constructor(read: ReadImageChunk, kept?: KeptReplyImages) {
    this.read = read
    this.kept = kept
  }

  /** The image at `path` (messageImageSource's), asked for as `src` in a turn of a conversation. */
  load(path: string, request: Omit<ReplyImageRequest, 'index'>): Promise<LoadedReplyImage> {
    const cached = this.loaded.get(path)
    if (cached) return cached
    const name = path.split('/').pop() || path
    const loading = this.fetch(request).then(
      (image): LoadedReplyImage => ({ state: 'ready', uri: image, name }),
      (failure: unknown): LoadedReplyImage => {
        const code = (failure as { code?: unknown } | undefined)?.code
        if (code !== 'not-found') { this.loaded.delete(path); return { state: 'failed', name, message: failure instanceof Error ? failure.message : String(failure) } }
        return { state: 'missing', name, message: missingImageText(name) }
      },
    ).then(result => {
      if (this.loaded.get(path) === loading) this.settled.set(path, result)
      return result
    })
    this.loaded.set(path, loading)
    return loading
  }

  /** The image at `path` if it was read already (or found missing), without asking. */
  peek(path: string): LoadedReplyImage | undefined {
    return this.settled.get(path)
  }

  private async fetch(request: Omit<ReplyImageRequest, 'index'>): Promise<string> {
    const before = await this.kept?.find(request).catch(() => undefined)
    if (before) return before
    const first = await this.read({ ...request, index: 0 })
    const parts = [first.data]
    for (let index = 1; index < first.count; index++) {
      const chunk = await this.read({ ...request, index })
      if (chunk.size !== first.size || chunk.count !== first.count) throw new Error(`${first.name} changed while it was read; try again.`)
      parts.push(chunk.data)
    }
    // Whole chunks are a multiple of three bytes, so their base64 joins into the file's.
    const data = parts.join('')
    return await this.kept?.keep(request, first.type, data).catch(() => undefined) ?? `data:${first.type};base64,${data}`
  }
}
