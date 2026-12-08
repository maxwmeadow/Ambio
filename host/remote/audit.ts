/**
 * The durable record of consequential remote commands and decisions
 * (docs/REMOTE_AND_MOBILE_PLAN.md §7.5): who, from which device, did what to
 * what, and how it came out. Append-only JSON lines, one file per day, kept
 * 90 days. `agent:action` stays best-effort activity; this is the audit.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface AuditEntry {
  at: number
  principal: string
  device?: string
  op: string
  workspaceId?: string
  conversationId?: string
  target?: string
  outcome: 'accepted' | 'rejected' | 'conflict' | 'refused'
  detail?: string
}

const DAY = 24 * 60 * 60 * 1000
export const AUDIT_RETENTION_DAYS = 90

const fileDay = (at: number) => new Date(at).toISOString().slice(0, 10)

export class AuditLog {
  private readonly directory: string
  private pruned = ''

  constructor(directory: string) {
    this.directory = directory
  }

  /** Written synchronously, so an entry is on disk before the command's answer goes out. */
  append(entry: AuditEntry) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const day = fileDay(entry.at)
    fs.appendFileSync(path.join(this.directory, `audit-${day}.jsonl`), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    if (this.pruned !== day) this.prune(entry.at)
  }

  /** Newest first. */
  read(limit = 200): AuditEntry[] {
    const entries: AuditEntry[] = []
    for (const file of this.files().reverse()) {
      const lines = fs.readFileSync(path.join(this.directory, file), 'utf8').split('\n').filter(Boolean).reverse()
      for (const line of lines) {
        try { entries.push(JSON.parse(line)) } catch { /* a torn last line after a crash */ }
        if (entries.length >= limit) return entries
      }
    }
    return entries
  }

  prune(now = Date.now()) {
    const oldest = fileDay(now - AUDIT_RETENTION_DAYS * DAY)
    for (const file of this.files()) {
      if (file.slice('audit-'.length, 'audit-'.length + 10) < oldest) fs.rmSync(path.join(this.directory, file), { force: true })
    }
    this.pruned = fileDay(now)
  }

  private files(): string[] {
    try { return fs.readdirSync(this.directory).filter(name => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort() } catch { return [] }
  }
}
