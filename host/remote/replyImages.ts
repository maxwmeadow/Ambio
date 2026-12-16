/**
 * Reads an image an agent's reply names for a phone
 * (src/shared/remote/replyImages.ts). The phone names the image as the reply
 * wrote it; the host resolves it with the desktop's rule against where the
 * turn worked, and serves it only when a reply in that turn shows it and it
 * lies in the project, the turn's worktree or Codex's generated images. Each
 * answer is one chunk, read from disk as it is asked for.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { messageImageSource } from '../../src/shared/agentMessageFormat.ts'
import type { ErrorCode } from '../../src/shared/remote/protocol.ts'
import {
  REPLY_IMAGE_CHUNK_BYTES, imageType, missingImageText, replyImageChunks, replyImagePaths, replyImageTooLarge,
  type ReplyImageChunk,
} from '../../src/shared/remote/replyImages.ts'

export class ReplyImageProblem extends Error {
  readonly code: ErrorCode
  constructor(message: string, code: ErrorCode) {
    super(message)
    this.code = code
  }
}

/** Where Codex keeps the images it generates (`$CODEX_HOME/generated_images`). */
export function codexGeneratedImages(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'generated_images')
}

export interface ReplyImageScope {
  /** The reply texts of the turn the phone shows the image in. */
  texts: string[]
  /** Where the turn's agent worked; its paths were shortened against it. */
  rootPath?: string
  /** The folders an image may be read from: the project, the turn's worktree, Codex's generated images. */
  roots: string[]
}

const real = (target: string) => { try { return fs.realpathSync.native(target) } catch { return path.resolve(target) } }
const under = (target: string, root: string) => {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
/** Whether `target` lies in `root`, as written or with links followed. */
const inside = (target: string, root: string) => under(target, path.resolve(root)) || under(target, real(root))

/** One chunk of the image `src`, or a ReplyImageProblem saying why not. */
export function readReplyImage(scope: ReplyImageScope, src: string, index: number): ReplyImageChunk {
  const source = messageImageSource(src, scope.rootPath)
  if (!source || source.kind !== 'file') throw new ReplyImageProblem('Only images in a reply can be shown.', 'invalid')
  const type = imageType(source.path)
  if (!type) throw new ReplyImageProblem('Only images in a reply can be shown.', 'invalid')
  const named = scope.texts.some(text => replyImagePaths(text, scope.rootPath).includes(source.path))
  if (!named) throw new ReplyImageProblem('No reply in this conversation shows that image.', 'forbidden')
  const target = path.resolve(source.path)
  const name = path.basename(target)
  const outside = () => new ReplyImageProblem(`${name} is outside this project, so it is not shown on other devices.`, 'forbidden')
  if (!scope.roots.some(root => inside(target, root))) throw outside()
  let stat: fs.Stats
  try { stat = fs.statSync(target) } catch { throw new ReplyImageProblem(missingImageText(name), 'not-found') }
  if (!stat.isFile()) throw new ReplyImageProblem(missingImageText(name), 'not-found')
  // Links followed: what is read must itself be inside an allowed folder.
  const resolved = real(target)
  if (!scope.roots.some(root => inside(resolved, root))) throw outside()
  const tooLarge = replyImageTooLarge(name, stat.size)
  if (tooLarge) throw new ReplyImageProblem(tooLarge, 'invalid')
  const count = replyImageChunks(stat.size)
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new ReplyImageProblem(`${name} has ${count} parts; part ${index + 1} was asked for.`, 'invalid')
  const start = index * REPLY_IMAGE_CHUNK_BYTES
  const bytes = Buffer.alloc(Math.min(REPLY_IMAGE_CHUNK_BYTES, stat.size - start))
  const fd = fs.openSync(resolved, 'r')
  try { fs.readSync(fd, bytes, 0, bytes.length, start) } finally { fs.closeSync(fd) }
  return { name, type, size: stat.size, index, count, data: bytes.toString('base64') }
}
