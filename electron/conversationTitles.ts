import fs from 'node:fs'
import { join } from 'node:path'
import type { ConversationTitleSource } from '../src/shared/conversationTitle.ts'

/**
 * What conversations are called, per workspace, by conversation (thread) id.
 * A name the agent's own app gave the session replaces the one the agent
 * wrote in its reply; the reverse never happens. A name the person gives a
 * conversation, on the desktop or a phone, is kept beside the agent's and
 * wins over both; clearing it brings the agent's back. Ambio chat
 * conversations are kept by their own id, without the host's `chat:` prefix.
 */
export interface StoredTitle { title?: string; source?: ConversationTitleSource; person?: string }

/** Longest name a person may give a conversation, as the desktop keeps it. */
export const PERSON_TITLE_MAX = 120

export class ConversationTitles {
  private readonly directory: string
  private readonly cache = new Map<string, Record<string, StoredTitle>>()
  constructor(directory: string) { this.directory = directory }

  private file(workspaceId: string) { return join(this.directory, `${workspaceId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`) }

  all(workspaceId: string): Record<string, StoredTitle> {
    const cached = this.cache.get(workspaceId)
    if (cached) return cached
    const saved: Record<string, StoredTitle> = {}
    try {
      const value = JSON.parse(fs.readFileSync(this.file(workspaceId), 'utf8'))
      if (value && typeof value === 'object') {
        for (const [id, item] of Object.entries(value as Record<string, any>)) {
          const agent = typeof item?.title === 'string' && (item.source === 'agent' || item.source === 'native')
          const person = typeof item?.person === 'string' && item.person.trim()
          if (agent || person) saved[id] = { ...(agent ? { title: item.title, source: item.source } : {}), ...(person ? { person: item.person } : {}) }
        }
      }
    } catch { /* none yet */ }
    this.cache.set(workspaceId, saved)
    return saved
  }

  get(workspaceId: string, conversationId: string): string | undefined {
    const stored = this.all(workspaceId)[conversationId]
    return stored?.person ?? stored?.title
  }

  /** Every conversation's name, the person's first. */
  names(workspaceId: string): Record<string, string> {
    return Object.fromEntries(Object.entries(this.all(workspaceId)).flatMap(([id, stored]) => {
      const name = stored.person ?? stored.title
      return name ? [[id, name]] : []
    }))
  }

  /** The names the person gave. */
  people(workspaceId: string): Record<string, string> {
    return Object.fromEntries(Object.entries(this.all(workspaceId)).flatMap(([id, stored]) => (stored.person ? [[id, stored.person]] : [])))
  }

  /** Keeps a name an agent gave; true when it changed what the conversation is called. */
  set(workspaceId: string, conversationId: string, title: string, source: ConversationTitleSource): boolean {
    const name = title.trim()
    if (!name || !conversationId) return false
    const titles = this.all(workspaceId)
    const current = titles[conversationId]
    if (current?.title && (current.title === name || (current.source === 'native' && source === 'agent'))) return false
    titles[conversationId] = { ...current, title: name, source }
    this.save(workspaceId, titles)
    return !current?.person
  }

  /** Keeps the person's name for a conversation; an empty one clears it. True when it changed. */
  rename(workspaceId: string, conversationId: string, title: string): boolean {
    const name = title.replace(/\s+/g, ' ').trim().slice(0, PERSON_TITLE_MAX)
    if (!conversationId) return false
    const titles = this.all(workspaceId)
    const current = titles[conversationId]
    if ((current?.person ?? '') === name) return false
    if (name) titles[conversationId] = { ...current, person: name }
    else if (current?.title) titles[conversationId] = { title: current.title, source: current.source }
    else delete titles[conversationId]
    this.save(workspaceId, titles)
    return true
  }

  private save(workspaceId: string, titles: Record<string, StoredTitle>) {
    try {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      const file = this.file(workspaceId)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(titles), { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch { /* kept for this session */ }
  }
}
