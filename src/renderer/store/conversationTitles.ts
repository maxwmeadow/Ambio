import { create } from 'zustand'

/**
 * What agents named this project's conversations (from their first reply, or
 * their own app's name for the session), by conversation id. A conversation
 * the person renamed keeps their name (conversationPreferences), and one no
 * agent has named is called by its first request.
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
    } catch { /* first requests stay the titles */ }
  },
}))

if (typeof window !== 'undefined') {
  window.ambio?.onConversationTitles?.(workspaceId => {
    if (useConversationTitles.getState().workspaceId === workspaceId) void useConversationTitles.getState().load(workspaceId)
  })
}
