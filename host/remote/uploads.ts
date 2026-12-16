/**
 * Photos and files phones upload for their messages
 * (src/shared/remote/attachments.ts). Chunks are appended to a part file, so
 * an upload never sits in memory; the last chunk moves it into a folder of its
 * own in the project's attachments, where it keeps the name the person gave
 * it. Uploads belong to the device that made them: `send` can only name its
 * own, in the same project.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isImagePath, type Attachment } from '../../src/shared/attachments.ts'
import {
  REMOTE_ATTACHMENT_MAX_BYTES, REMOTE_ATTACHMENTS_PER_MESSAGE, UPLOAD_CHUNK_BYTES, isUploadId,
  type AttachmentChunk, type AttachmentProgress, type SentAttachmentChunk,
} from '../../src/shared/remote/attachments.ts'

/** An upload left unfinished this long is dropped. */
const UNFINISHED_MS = 15 * 60_000
/** A finished upload can be sent for this long. */
const FINISHED_MS = 24 * 60 * 60_000
/** Uploads one device may have under way at once. */
const UNDER_WAY_PER_OWNER = REMOTE_ATTACHMENTS_PER_MESSAGE * 2
const MAX_COUNT = Math.ceil(REMOTE_ATTACHMENT_MAX_BYTES / UPLOAD_CHUNK_BYTES) || 1

export class UploadProblem extends Error {}

interface Upload {
  owner: string
  workspaceId: string
  name: string
  size: number
  count: number
  received: number
  bytes: number
  part: string
  touched: number
  attachment?: Attachment
}

export class AttachmentUploads {
  private readonly directory: (workspaceId: string) => string
  private readonly now: () => number
  private readonly uploads = new Map<string, Upload>()

  constructor(directory: (workspaceId: string) => string, now: () => number = Date.now) {
    this.directory = directory
    this.now = now
  }

  /** Keeps one chunk. A chunk sent again (a retry after a lost answer) is accepted once. */
  put(owner: string, chunk: AttachmentChunk): AttachmentProgress {
    this.prune()
    const key = `${owner}:${chunk.uploadId}`
    let upload = this.uploads.get(key)
    if (!upload) {
      if (chunk.index !== 0) throw new UploadProblem('This upload has expired; attach the file again.')
      const underWay = [...this.uploads.values()].filter(item => item.owner === owner && !item.attachment).length
      if (underWay >= UNDER_WAY_PER_OWNER) throw new UploadProblem('Too many uploads are under way; wait for them to finish.')
      const staging = path.join(this.directory(chunk.workspaceId), '.uploads')
      fs.mkdirSync(staging, { recursive: true })
      upload = {
        owner, workspaceId: chunk.workspaceId, name: chunk.name, size: chunk.size, count: chunk.count,
        received: 0, bytes: 0, part: path.join(staging, `${randomUUID()}.part`), touched: this.now(),
      }
      fs.writeFileSync(upload.part, '')
      this.uploads.set(key, upload)
    }
    if (upload.workspaceId !== chunk.workspaceId || upload.name !== chunk.name || upload.size !== chunk.size || upload.count !== chunk.count) {
      throw new UploadProblem('This upload changed partway through; attach the file again.')
    }
    upload.touched = this.now()
    if (chunk.index < upload.received) return progress(chunk.uploadId, upload)
    if (chunk.index > upload.received) throw new UploadProblem(`Part ${chunk.index + 1} arrived before part ${upload.received + 1}; attach the file again.`)
    const bytes = Buffer.from(chunk.data, 'base64')
    if (bytes.byteLength > UPLOAD_CHUNK_BYTES || upload.bytes + bytes.byteLength > upload.size) {
      this.drop(key)
      throw new UploadProblem('This upload is larger than it said; attach the file again.')
    }
    fs.appendFileSync(upload.part, bytes)
    upload.bytes += bytes.byteLength
    upload.received += 1
    if (upload.received === upload.count) {
      if (upload.bytes !== upload.size) {
        this.drop(key)
        throw new UploadProblem('Part of this upload went missing; attach the file again.')
      }
      upload.attachment = this.keep(upload)
    }
    return progress(chunk.uploadId, upload)
  }

  /** The attachments a device's message names, in its project. */
  resolve(owner: string, workspaceId: string, uploadIds: readonly string[]): Attachment[] {
    this.prune()
    if (uploadIds.length > REMOTE_ATTACHMENTS_PER_MESSAGE) throw new UploadProblem(`A message can carry ${REMOTE_ATTACHMENTS_PER_MESSAGE} attachments.`)
    return [...new Set(uploadIds)].map(id => {
      const upload = this.uploads.get(`${owner}:${id}`)
      if (!upload || upload.workspaceId !== workspaceId) throw new UploadProblem('An attachment is no longer on the computer; attach it again.')
      if (!upload.attachment) throw new UploadProblem('An attachment is still uploading.')
      return upload.attachment
    })
  }

  /** Read only a kept upload. A link replacing the folder or file cannot take the read elsewhere. */
  read(workspaceId: string, attachment: Attachment, index: number): SentAttachmentChunk | undefined {
    const folder = path.dirname(attachment.path)
    if (!path.basename(folder).startsWith('phone-') || path.dirname(folder) !== path.resolve(this.directory(workspaceId))) return
    try {
      if (!fs.lstatSync(folder).isDirectory() || !fs.lstatSync(attachment.path).isFile()) return
      const fd = fs.openSync(attachment.path, 'r')
      try {
        const { size } = fs.fstatSync(fd)
        if (size > REMOTE_ATTACHMENT_MAX_BYTES || index >= Math.max(1, Math.ceil(size / UPLOAD_CHUNK_BYTES))) return
        const start = index * UPLOAD_CHUNK_BYTES
        const bytes = Buffer.alloc(Math.min(UPLOAD_CHUNK_BYTES, size - start))
        if (bytes.length && fs.readSync(fd, bytes, 0, bytes.length, start) !== bytes.length) return
        return { size, index, data: bytes.toString('base64') }
      } finally { fs.closeSync(fd) }
    } catch { return undefined }
  }

  private keep(upload: Upload): Attachment {
    const stamp = new Date(this.now()).toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
    const folder = path.join(this.directory(upload.workspaceId), `phone-${stamp}-${randomUUID().slice(0, 8)}`)
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, safeName(upload.name))
    fs.renameSync(upload.part, file)
    return { path: file, kind: isImagePath(file) ? 'image' : 'file', label: upload.name }
  }

  private drop(key: string) {
    const upload = this.uploads.get(key)
    this.uploads.delete(key)
    if (upload && !upload.attachment) fs.rmSync(upload.part, { force: true })
  }

  private prune() {
    const now = this.now()
    for (const [key, upload] of this.uploads) {
      if (now - upload.touched > (upload.attachment ? FINISHED_MS : UNFINISHED_MS)) this.drop(key)
    }
  }
}

const progress = (uploadId: string, upload: Upload): AttachmentProgress => ({ uploadId, received: upload.received, done: !!upload.attachment })

/** A name that is safe as one file on every system, keeping its extension. */
function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120)
  return cleaned && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned) ? cleaned : 'attachment'
}

/** Checks a chunk as it arrives from a device. */
export function parseChunk(input: Record<string, unknown>): AttachmentChunk {
  const { workspaceId, uploadId, name, type, size, index, count, data } = input
  if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 512) throw new UploadProblem('workspaceId must be a project id')
  if (!isUploadId(uploadId)) throw new UploadProblem('uploadId must be 8 to 64 letters, digits, - or _')
  if (typeof name !== 'string' || !name.trim() || name.length > 255) throw new UploadProblem('name must be a file name of 1 to 255 characters')
  if (type !== undefined && (typeof type !== 'string' || type.length > 255)) throw new UploadProblem('type must be a MIME type')
  if (!Number.isInteger(size) || (size as number) < 0) throw new UploadProblem('size must be a whole number of bytes')
  if ((size as number) > REMOTE_ATTACHMENT_MAX_BYTES) throw new UploadProblem('This file is larger than attachments can be.')
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_COUNT) throw new UploadProblem('count must be the number of parts')
  if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= (count as number)) throw new UploadProblem('index must be a part of the upload')
  if (typeof data !== 'string' || data.length > (UPLOAD_CHUNK_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new UploadProblem('data must be one part of the file, base64')
  return { workspaceId, uploadId, name: name.trim(), ...(type ? { type } : {}), size: size as number, index: index as number, count: count as number, data }
}
