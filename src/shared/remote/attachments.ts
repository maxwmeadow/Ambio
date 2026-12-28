/**
 * Photos and files a phone attaches to a message (WORK.md
 * `mobile-composer-attachments`). The phone uploads each one to the host in
 * chunks with `attachment.put`, small enough for the end-to-end frames of
 * plan §8.2, and the host keeps it with the project's other attachments
 * (src/shared/attachments.ts). `send` then names the uploads by id, never by
 * a path: the host resolves the ids it was given, so a device can only attach
 * what it uploaded itself.
 */

/** Largest photo or file a phone may attach: the same limit as the desktop's pasted images. */
export const REMOTE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024

/** Most attachments one message may carry. */
export const REMOTE_ATTACHMENTS_PER_MESSAGE = 10

/**
 * Bytes per chunk before base64. A multiple of 3, so each chunk's base64 is
 * whole on its own; 48 KiB of base64 leaves room for the frame around it
 * below Noise's 65,535-byte limit.
 */
export const UPLOAD_CHUNK_BYTES = 36 * 1024

const CHUNK_CHARS = (UPLOAD_CHUNK_BYTES / 3) * 4

/** What a phone sends for each chunk of an upload. */
export interface AttachmentChunk {
  workspaceId: string
  /** Chosen by the phone, unique per upload: letters, digits, `-` and `_`. */
  uploadId: string
  /** The file's name, as the person would know it. */
  name: string
  /** The file's MIME type, when the phone knows it. */
  type?: string
  /** The whole file's size in bytes. */
  size: number
  /** This chunk's place, from 0. */
  index: number
  count: number
  /** This chunk's bytes, base64. */
  data: string
}

/** One part of an attachment on a sent turn. Only its position, never a path, comes from the phone. */
export interface SentAttachmentChunk {
  index: number
  size: number
  data: string
}

/** What the host answers for each chunk: `done` once the last one is kept. */
export interface AttachmentProgress {
  uploadId: string
  received: number
  done: boolean
}

/** How an attachment is shown on a turn: no path, which stays on the computer. */
export interface SentAttachment {
  /** A clash is on the map, not a file: there is nothing to open. */
  kind: 'image' | 'file' | 'clash'
  label: string
}

export const sentAttachment = ({ kind, label }: { kind: string; label: string }): SentAttachment =>
  ({ kind: kind === 'image' || kind === 'clash' ? kind : 'file', label })

export const isUploadId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{8,64}$/.test(value)

/** A file's base64 split into chunks, each whole base64 on its own. */
export function base64Chunks(base64: string): string[] {
  if (!base64) return ['']
  const chunks: string[] = []
  for (let at = 0; at < base64.length; at += CHUNK_CHARS) chunks.push(base64.slice(at, at + CHUNK_CHARS))
  return chunks
}

/** How many bytes a base64 string holds. */
export function base64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return (base64.length / 4) * 3 - padding
}

/** A size as a person reads it: 340 KB, 4.2 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Why a file cannot be attached, or undefined when it can. */
export function attachmentProblem(size: number, attached: number): string | undefined {
  if (attached >= REMOTE_ATTACHMENTS_PER_MESSAGE) return `A message can carry ${REMOTE_ATTACHMENTS_PER_MESSAGE} attachments.`
  if (size > REMOTE_ATTACHMENT_MAX_BYTES) return `This is ${formatBytes(size)}; attachments can be up to ${formatBytes(REMOTE_ATTACHMENT_MAX_BYTES)}.`
  return undefined
}
