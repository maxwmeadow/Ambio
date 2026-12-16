// Local links opened anywhere in Ambio (agent replies, documents, the
// terminal) arrive here from main. The workbench shows them in its Browser
// panel; with no project open they go to the default browser instead.

const queue: string[] = []
const agentQueue: { id: string; agent: boolean }[] = []
const listeners = new Set<() => void>()
let showPanel: (() => void) | undefined

/** The workbench registers how to open its Browser panel, and clears it on leaving. */
export function setBrowserPanelOpener(open: (() => void) | undefined): void {
  showPanel = open
}

/** URLs waiting for the panel, oldest first; taking them empties the queue. */
export function takeBrowserUrls(): string[] {
  return queue.splice(0)
}

/** Tabs an agent opened or used, oldest first; taking them empties the queue. */
export function takeAgentTabs(): { id: string; agent: boolean }[] {
  return agentQueue.splice(0)
}

export function onBrowserUrls(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

window.ambio?.browser?.onOpenRequest(url => {
  if (!showPanel) { window.ambio.browser.openRequestUnhandled(url); return }
  queue.push(url)
  showPanel()
  for (const listener of listeners) listener()
})

window.ambio?.browser?.onAgentTab?.(tab => {
  if (!showPanel) { window.ambio.browser.agentTabShown(tab.id, false); return }
  agentQueue.push(tab)
  showPanel()
  for (const listener of listeners) listener()
})
