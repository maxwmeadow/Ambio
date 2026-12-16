import fs from 'node:fs'
import { Readable } from 'node:stream'
import { isVideoPath } from '../src/shared/attachments.ts'
import { localMediaPath } from '../src/shared/agentMessageFormat.ts'

/**
 * Videos an agent links in a reply are played from disk through Ambio's own
 * address (LOCAL_MEDIA_SCHEME): an image goes to the page whole, but a video
 * can be far larger and its player asks for the part it is seeking to. Only
 * video files are served, and no page may read them with fetch, so a web page
 * can at most play one it already knows the path of.
 */

const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }

/** The bytes a Range header asks for, inclusive, or null when it asks for none of the file. */
export function byteRange(header: string | null, size: number): { start: number; end: number } | null | undefined {
  if (!header) return undefined
  const range = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!range || !range[1] && !range[2]) return null
  if (!range[1]) {
    const suffix = Number(range[2])
    return suffix > 0 && size > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : null
  }
  const start = Number(range[1])
  const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}

/** The answer to one request for a local video: all of it, the part asked for, or why not. */
export function mediaResponse(url: string, rangeHeader: string | null): Response {
  const path = localMediaPath(url)
  if (!path || !isVideoPath(path)) return new Response('Only videos are served here.', { status: 403 })
  let size: number
  try {
    const stat = fs.statSync(path)
    if (!stat.isFile()) return new Response('Not a file.', { status: 404 })
    size = stat.size
  } catch { return new Response('This video is not on this computer.', { status: 404 }) }
  const type = VIDEO_TYPES[path.split('.').pop()!.toLowerCase()]
  const range = byteRange(rangeHeader, size)
  if (range === null) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  const body = size ? Readable.toWeb(fs.createReadStream(path, { start, end })) as ReadableStream : null
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(size ? end - start + 1 : 0),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    },
  })
}
