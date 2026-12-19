/** Coalesce link lookups for a single mounted conversation. Keep the first
 * text on the existing wire format so an older computer still understands it.
 * The rest are IDs, not copies of answers the computer already has. */
export const REPLY_BATCH = 24
export interface ReplyLookup { paths: string[]; more?: string[][] }
type Entry = { answer: string; found: (paths: string[]) => void; retries: number }
type Lookup = (text: string, more: string[]) => Promise<ReplyLookup>

export class ReplyFiles {
  private readonly lookup: Lookup
  private readonly queue = new Map<string, Entry>()
  private timer?: ReturnType<typeof setTimeout>
  private online = false
  private busy = false
  private batch = true

  constructor(lookup: Lookup) { this.lookup = lookup }

  setOnline(value: boolean) {
    this.online = value
    if (value) this.schedule(0)
    else { clearTimeout(this.timer); this.timer = undefined }
  }

  watch(id: string, answer: string, found: (paths: string[]) => void) {
    // A candidate on the host is a filename with an extension or a link.
    if (!/\.[A-Za-z0-9]|\]\(/.test(answer)) return
    const entry = { answer, found, retries: 0 }
    this.queue.set(id, entry)
    this.schedule(0)
    return () => { if (this.queue.get(id) === entry) this.queue.delete(id) }
  }

  private schedule(delay: number) {
    if (!this.online || !this.queue.size || this.busy || this.timer !== undefined) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.resolve() }, delay)
  }

  private async resolve() {
    if (!this.online || !this.queue.size) return
    const group = Array.from(this.queue).slice(this.batch ? -REPLY_BATCH : -1).reverse()
    this.busy = true
    let delay = 400 // leave capacity for sending, approving and stopping
    try {
      const result = await this.lookup(group[0][1].answer, group.slice(1).map(([id]) => id))
      if (group.length > 1 && !result.more) this.batch = false
      const lists = [result.paths, ...(result.more ?? [])]
      for (let i = 0; i < group.length && i < lists.length; i++) {
        const [id, entry] = group[i]
        if (this.queue.get(id) !== entry) continue
        this.queue.delete(id)
        if (lists[i].length) entry.found(lists[i])
      }
    } catch (error) {
      const code = (error as { code?: string })?.code
      delay = 1200
      for (const [id, entry] of group) {
        if (this.queue.get(id) !== entry) continue
        if ((code === 'rate-limited' || code === 'unavailable') && entry.retries++ < 2) continue
        this.queue.delete(id)
      }
    } finally {
      this.busy = false
      this.schedule(delay)
    }
  }
}
