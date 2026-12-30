import { useEffect, useMemo, useRef, useState } from 'react'
import { isAway, type ProjectNews, type ProjectNewsItem } from '../../shared/projectNews'
import { requestOpenRecent } from '../app/commands'
import { useConversationPreferences } from '../store/conversationPreferences'
import { resolveInterruption, useInterruptionStore } from '../store/interruptionStore'
import { useProjectNewsStore } from '../store/projectNewsStore'

const NOTICE = (item: ProjectNewsItem) => `project-news:${item.workspaceId}:${item.threadId}`
/** How long news of a finished turn is seen before it goes. Its project stays marked in the switcher. */
const SEEN_MS = 10_000

/** Opens the project a conversation is in, at that conversation. */
function openNews({ workspaceId, threadId }: ProjectNewsItem) {
  useConversationPreferences.setState({ requested: { workspaceId, threadId } })
  requestOpenRecent(workspaceId)
}

function raise(item: ProjectNewsItem, setAside?: () => void) {
  const open = () => { resolveInterruption(NOTICE(item)); openNews(item) }
  useInterruptionStore.getState().raise({
    id: NOTICE(item), kind: item.kind === 'waiting' ? 'decision' : item.kind === 'failed' ? 'failure' : 'notice', agent: item.agent, everywhere: true,
    title: item.text, body: `${item.title}, in ${item.project}`, createdAt: item.at,
    actions: [{ label: 'Open', primary: true, run: open }, ...(setAside ? [{ label: 'Later', run: setAside }] : [])],
    ...(setAside ? {} : { seenForMs: SEEN_MS }),
  })
}

/**
 * Agents work on in the projects that are not open. One that finishes or
 * needs the person says so here, in whichever project is, and as a system
 * notification while Ambio is in the background. Renders nothing.
 */
export function useProjectNews(open: string | null) {
  const waiting = useProjectNewsStore(state => state.waiting)
  const [later, setLater] = useState<ReadonlySet<string>>(new Set())
  const current = useRef(open)
  current.current = open

  useEffect(() => {
    if (!window.ambio?.onProjectNews) return
    const { heard } = useProjectNewsStore.getState()
    let live = true, told = false
    const known = new Set<string>()
    const system = (item: ProjectNewsItem) => {
      if (document.hasFocus()) return
      void window.ambio.notify({ title: item.title, body: `${item.project}: ${item.reply ?? item.text}`, tag: NOTICE(item), workspaceId: item.workspaceId, threadId: item.threadId })
    }
    const unsubscribe = window.ambio.onProjectNews((news: ProjectNews) => {
      told = true
      heard(news, current.current)
      for (const item of news.waiting) {
        // The open project's requests are asked by its own agents; away from Ambio, nobody sees those either.
        if (!known.has(item.id)) system(item)
        known.add(item.id)
      }
      for (const item of news.ended.filter(item => isAway(item, current.current))) { raise(item); system(item) }
    })
    // What waited before this window opened is listed, not announced.
    void window.ambio.projectNews().then(items => {
      if (!live) return
      for (const item of items) known.add(item.id)
      if (!told) heard({ waiting: items, ended: [] }, current.current)
    }, () => {})
    return () => { live = false; unsubscribe() }
  }, [])

  useEffect(() => {
    if (!open) return
    for (const item of useProjectNewsStore.getState().ended) if (item.workspaceId === open) resolveInterruption(NOTICE(item))
    useProjectNewsStore.getState().opened(open)
  }, [open])

  // One notice per conversation, for its oldest request. It goes when that is answered, here or on a phone.
  const asked = useMemo(() => {
    const byConversation = new Map<string, ProjectNewsItem>()
    for (const item of waiting) if (isAway(item, open) && !later.has(item.id) && !byConversation.has(NOTICE(item))) byConversation.set(NOTICE(item), item)
    return byConversation
  }, [waiting, open, later])
  const raised = useRef(new Map<string, string>())
  useEffect(() => {
    for (const id of raised.current.keys()) if (!asked.has(id)) { resolveInterruption(id); raised.current.delete(id) }
    for (const [id, item] of asked) {
      if (raised.current.get(id) === item.id) continue
      raised.current.set(id, item.id)
      raise(item, () => setLater(items => new Set([...items, item.id])))
    }
  }, [asked])
}
