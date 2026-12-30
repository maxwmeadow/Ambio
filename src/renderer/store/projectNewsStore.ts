import { create } from 'zustand'
import type { ProjectNews, ProjectNewsItem } from '../../shared/projectNews'

/**
 * News of every project's conversations, as the host sends it. The open
 * project's own lists and asks come from its own stores; this is for the
 * others, whose agents work on unseen.
 */
interface ProjectNewsState {
  /** Every request open now, in any project. */
  waiting: ProjectNewsItem[]
  /** Turns that ended in a project since it was last open. */
  ended: ProjectNewsItem[]
  /** `open`: the project in front, whose ended turns its own list shows. */
  heard: (news: ProjectNews, open: string | null) => void
  opened: (workspaceId: string) => void
}

export const useProjectNewsStore = create<ProjectNewsState>(set => ({
  waiting: [], ended: [],
  heard: (news, open) => set(state => {
    const added = news.ended.filter(item => item.workspaceId !== open)
    const again = new Set(added.map(item => `${item.workspaceId}\0${item.threadId}`))
    return { waiting: news.waiting, ended: added.length ? [...state.ended.filter(item => !again.has(`${item.workspaceId}\0${item.threadId}`)), ...added] : state.ended }
  }),
  opened: workspaceId => set(state => state.ended.some(item => item.workspaceId === workspaceId) ? { ended: state.ended.filter(item => item.workspaceId !== workspaceId) } : state),
}))
