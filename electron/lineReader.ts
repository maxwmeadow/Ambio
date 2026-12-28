import { StringDecoder } from 'node:string_decoder'

/**
 * The longest line an agent may write. One message is one line, and it can
 * carry a generated image or a large tool result whole, so this is far above
 * any of them: it only keeps an agent that never ends its line from filling
 * the memory.
 */
export const LINE_LIMIT = 64 * 1024 * 1024

/**
 * Whole lines from what a process writes, however it was cut into chunks. A
 * line over the limit is left out and reported through `tooLong`, never lost
 * without a word: something may be waiting for it.
 */
export class LineReader {
  private decoder = new StringDecoder('utf8')
  /** The unfinished line, in pieces, so a long one is not joined and searched again with every chunk. */
  private parts: string[] = []
  private length = 0
  private skipping = false
  private tooLong: () => void
  private limit: number

  constructor(tooLong: () => void, limit = LINE_LIMIT) { this.tooLong = tooLong; this.limit = limit }

  /** The lines this chunk completes. */
  push(chunk: Buffer): string[] { return this.take(this.decoder.write(chunk)) }

  /** The last line, when the process ended without ending it. */
  end(): string[] {
    const lines = this.take(this.decoder.end())
    if (this.length) lines.push(this.finish())
    this.skipping = false
    return lines
  }

  private take(text: string): string[] {
    const lines: string[] = []
    let start = 0
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', start)) {
      this.hold(text.slice(start, end))
      if (!this.skipping) lines.push(this.finish())
      this.skipping = false
      start = end + 1
    }
    this.hold(text.slice(start))
    return lines
  }

  private hold(part: string): void {
    if (this.skipping || !part) return
    this.parts.push(part); this.length += part.length
    if (this.length <= this.limit) return
    this.parts = []; this.length = 0; this.skipping = true
    this.tooLong()
  }

  private finish(): string {
    const line = this.parts.join('')
    this.parts = []; this.length = 0
    return line.endsWith('\r') ? line.slice(0, -1) : line
  }
}
