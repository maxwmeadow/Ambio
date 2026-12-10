import { create } from 'zustand'
import { conversationKey, useConversationPreferences } from './conversationPreferences'

/**
 * What this project's conversations are called (from the agent's first reply,
 * its own app's name for the session, or the person), by conversation id. A
 * conversation no one has named is called by its first request. The names
 * the person gave live in main (electron/conversationTitles.ts), so a phone
 * sees and sets them too; the desktop's views read them from
 * conversationPreferences, which this keeps in step.
 */
interface ConversationTitlesStore {
  workspaceId: string | null
  titles: Record<string, string>
  load: (workspaceId: string) => Promise<void>
}

let loadToken = 0

export const useConversationTitles = create<ConversationTitlesStore>((set, get) => ({
  workspaceId: null,
  titles: {},
  load: async workspaceId => {
    const token = ++loadToken
    if (get().workspaceId !== workspaceId) set({ workspaceId, titles: {} })
    try {
      const titles = await window.ambio?.conversationTitles?.(workspaceId)
      if (token === loadToken && titles && typeof titles === 'object') set({ workspaceId, titles })
      const people = await window.ambio?.personTitles?.(workspaceId)
      if (token === loadToken && people && typeof people === 'object') await mirrorPersonTitles(workspaceId, people)
    } catch { /* first requests stay the titles */ }
  },
}))

const IMPORTED_KEY = 'ambio:person-titles-imported'

/**
 * Keeps the desktop's renamed conversations in step with the names main
 * keeps. The first time for a project, names given before main kept them are
 * handed to main; after that, main's names are the ones shown.
 */
async function mirrorPersonTitles(workspaceId: string, people: Record<string, string>) {
  const preferences = useConversationPreferences.getState()
  const prefix = conversationKey(workspaceId, '').slice(0, -2)
  const mine = Object.entries(preferences.items).flatMap(([key, item]) => {
    if (!key.startsWith(prefix)) return []
    try { const [, id] = JSON.parse(key) as [string, string]; return [[id, item.title] as const] } catch { return [] }
  })
  let imported: string[] = []
  try { imported = JSON.parse(localStorage.getItem(IMPORTED_KEY) ?? '[]') } catch { /* none yet */ }
  if (!imported.includes(workspaceId)) {
    for (const [id, title] of mine) {
      if (title && !people[id]) {
        people[id] = title
        await window.ambio?.renameConversation?.(workspaceId, id, title)
      }
    }
    try { localStorage.setItem(IMPORTED_KEY, JSON.stringify([...imported, workspaceId])) } catch { /* imported again next time, which changes nothing */ }
  }
  for (const [id, title] of mine) if (title && !people[id]) preferences.update(workspaceId, id, { title: undefined })
  for (const [id, title] of Object.entries(people)) preferences.update(workspaceId, id, { title })
}

/** Names a conversation for every client; an empty name gives it back its agent's. */
export async function renameConversation(workspaceId: string, conversationId: string, title: string) {
  useConversationPreferences.getState().update(workspaceId, conversationId, { title: title.trim() || undefined })
  await window.ambio?.renameConversation?.(workspaceId, conversationId, title)
}

if (typeof window !== 'undefined') {
  window.ambio?.onConversationTitles?.(workspaceId => {
    if (useConversationTitles.getState().workspaceId === workspaceId) void useConversationTitles.getState().load(workspaceId)
  })
}
