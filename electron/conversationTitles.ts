import fs from 'node:fs'
import { join } from 'node:path'
import type { ConversationTitleSource } from '../src/shared/conversationTitle.ts'

/**
 * The names agents gave their conversations, per workspace, by conversation
 * (thread) id. A name the agent's own app gave the session replaces the one
 * the agent wrote in its reply; the reverse never happens. A name the person
 * gives a conversation lives with the conversation's other preferences in the
 * renderer and wins over both.
 */
export interface StoredTitle { title: string; source: ConversationTitleSource }

export class ConversationTitles {
  private readonly directory: string
  private readonly cache = new Map<string, Record<string, StoredTitle>>()
  constructor(directory: string) { this.directory = directory }

  private file(workspaceId: string) { return join(this.directory, `${workspaceId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`) }

  all(workspaceId: string): Record<string, StoredTitle> {
    const cached = this.cache.get(workspaceId)
    if (cached) return cached
    let saved: Record<string, StoredTitle> = {}
    try {
      const value = JSON.parse(fs.readFileSync(this.file(workspaceId), 'utf8'))
      if (value && typeof value === 'object') saved = Object.fromEntries(Object.entries(value).filter(([, item]: [string, any]) =>
        typeof item?.title === 'string' && (item.source === 'agent' || item.source === 'native')) as Array<[string, StoredTitle]>)
    } catch { /* none yet */ }
    this.cache.set(workspaceId, saved)
    return saved
  }

  get(workspaceId: string, conversationId: string): string | undefined {
    return this.all(workspaceId)[conversationId]?.title
  }

  /** Keeps a name; true when it changed what the conversation is called. */
  set(workspaceId: string, conversationId: string, title: string, source: ConversationTitleSource): boolean {
    const name = title.trim()
    if (!name || !conversationId) return false
    const titles = this.all(workspaceId)
    const current = titles[conversationId]
    if (current && (current.title === name || (current.source === 'native' && source === 'agent'))) return false
    titles[conversationId] = { title: name, source }
    try {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      const file = this.file(workspaceId)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(titles), { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch { /* kept for this session */ }
    return true
  }
}
