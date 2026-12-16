import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { InboxIcon } from './InboxIcon'
import { SidebarResizeHandle, type SidebarResize } from './SidebarResizeHandle'
import { attachmentReference } from '../../shared/attachments'
import { addressToUrl, MAX_BROWSER_TABS, type BrowserBounds, type BrowserDialog, type BrowserDownload, type BrowserPick, type BrowserSuggestion, type BrowserTabState, type LocalServer } from '../../shared/browser'
import { onBrowserUrls, takeAgentTabs, takeBrowserUrls } from '../browserLinks'

interface Tab extends Partial<BrowserTabState> {
  id: string
  /** Where the tab should be; it loads the first time the tab is shown. */
  target?: string
  started?: boolean
  /** Opened by an agent through the browser tool. */
  agent?: boolean
}

// Popups and dialogs that open over the panel. The page is a native view
// above the window's HTML, so it gives way to a picture of itself while one is open.
const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .ambio-select__list, details[open] > :not(summary)'

const savedKey = (workspaceId: string) => `ambio:browser-tabs:${workspaceId}`

function savedTabs(workspaceId: string): { tabs: Tab[]; active: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(savedKey(workspaceId)) ?? 'null') as { urls?: unknown; active?: unknown } | null
    const urls = Array.isArray(saved?.urls) ? saved.urls.filter((url): url is string => typeof url === 'string').slice(0, MAX_BROWSER_TABS) : []
    const tabs = (urls.length ? urls : ['']).map(url => ({ id: crypto.randomUUID(), target: url || undefined }))
    const index = typeof saved?.active === 'number' ? Math.min(Math.max(saved.active, 0), tabs.length - 1) : 0
    return { tabs, active: tabs[index].id }
  } catch {
    const tab = { id: crypto.randomUUID() }
    return { tabs: [tab], active: tab.id }
  }
}

const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

function downloadStatus(download: BrowserDownload) {
  if (download.state === 'completed') return size(download.received)
  if (download.state === 'cancelled') return 'Cancelled'
  if (download.state === 'interrupted') return 'Failed'
  return download.total ? `${size(download.received)} of ${size(download.total)}` : size(download.received)
}

const hostLabel = (url: string) => { try { return new URL(url).host } catch { return url } }

function tabLabel(tab: Tab) {
  if (tab.title) return tab.title
  const url = tab.url || tab.target
  if (!url) return 'New tab'
  try { return new URL(url).host || url } catch { return url }
}

export default function BrowserPanel({ workspaceId, open, visible, resize, onClose }: {
  workspaceId: string; open: boolean; visible: boolean; resize: SidebarResize; onClose: () => void
}) {
  const [initial] = useState(() => savedTabs(workspaceId))
  const [tabs, setTabs] = useState<Tab[]>(initial.tabs)
  const [active, setActive] = useState(initial.active)
  const [address, setAddress] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  const [snapshot, setSnapshot] = useState('')
  const [hidden, setHidden] = useState(true)
  const [find, setFind] = useState<{ text: string; active: number; matches: number } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const [suggestions, setSuggestions] = useState<BrowserSuggestion[]>([])
  const [highlight, setHighlight] = useState(-1)
  const [downloads, setDownloads] = useState<BrowserDownload[]>([])
  const [servers, setServers] = useState<LocalServer[] | null>(null)
  const [recent, setRecent] = useState<BrowserSuggestion[]>([])
  // Commenting on the page: picking, then writing about what was picked.
  const [annotating, setAnnotating] = useState(false)
  const [picked, setPicked] = useState<BrowserPick | null>(null)
  const [comment, setComment] = useState('')
  const [adding, setAdding] = useState(false)
  const commentInput = useRef<HTMLTextAreaElement>(null)
  // Dialogs pages are waiting on, by tab; the one in front shows.
  const [dialogs, setDialogs] = useState<Record<string, BrowserDialog>>({})
  const [dialogText, setDialogText] = useState('')
  const [quiet, setQuiet] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const addressInput = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const bridge = window.ambio?.browser
  const current = tabs.find(tab => tab.id === active) ?? tabs[0]
  const opened = useRef(tabs); opened.current = tabs
  const activeRef = useRef(active); activeRef.current = active

  function openFind() {
    setFind(state => state ?? { text: '', active: 0, matches: 0 })
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select() })
  }
  const closeFind = () => {
    if (current) bridge?.find(current.id, '')
    setFind(null)
  }

  const update = useCallback((id: string, patch: Partial<Tab>) => {
    setTabs(list => list.map(tab => tab.id === id ? { ...tab, ...patch } : tab))
  }, [])

  const load = useCallback((id: string, url: string) => {
    update(id, { target: url, started: true, error: undefined, loading: true })
    setAddress(text => { const { [id]: _drop, ...rest } = text; return rest })
    void bridge?.navigate(id, url).catch(error => update(id, { error: String(error), loading: false }))
  }, [bridge, update])

  const add = useCallback((url?: string) => {
    if (tabs.length >= MAX_BROWSER_TABS) return
    const tab: Tab = { id: crypto.randomUUID(), target: url }
    setTabs(list => [...list, tab])
    setActive(tab.id)
    if (!url) requestAnimationFrame(() => addressInput.current?.focus())
  }, [tabs.length])

  const remove = (id: string) => {
    void bridge?.close(id)
    const index = tabs.findIndex(tab => tab.id === id)
    const next = tabs.filter(tab => tab.id !== id)
    // Closing the last tab closes the panel, which opens again on an empty tab.
    if (!next.length) {
      const blank = { id: crypto.randomUUID() }
      setTabs([blank]); setActive(blank.id)
      onClose()
      return
    }
    setTabs(next)
    if (active === id) setActive(next[Math.min(index, next.length - 1)].id)
  }

  // Page events: state for the tab bar, new windows as tabs, Ctrl+L.
  useEffect(() => bridge?.onEvent(event => {
    if (event.type === 'state') update(event.id, event.state)
    else if (event.type === 'open') add(event.url)
    else if (event.type === 'focus-address' && event.id === active) { addressInput.current?.focus(); addressInput.current?.select() }
    else if (event.type === 'find' && event.id === active) openFind()
    else if (event.type === 'found' && event.id === active) setFind(state => state && { ...state, active: event.active, matches: event.matches })
    else if (event.type === 'dialog') {
      const { id, dialog } = event
      setDialogs(list => { const { [id]: _done, ...rest } = list; return dialog ? { ...rest, [id]: dialog } : rest })
      if (dialog) { setDialogText(dialog.value); setQuiet(false) }
    }
    else if (event.type === 'download') {
      setDownloads(list => [event.download, ...list.filter(item => item.id !== event.download.id)].slice(0, 4))
    }
  }), [active, add, bridge, update]) // openFind only touches state and refs

  // Links opened elsewhere in Ambio: reuse a tab already showing the page,
  // else the empty tab in front, else a new tab.
  useEffect(() => {
    const show = () => {
      for (const url of takeBrowserUrls()) {
        const list = opened.current
        const existing = list.find(tab => tab.url === url)
        const front = list.find(tab => tab.id === activeRef.current)
        if (existing) setActive(existing.id)
        else if (front && !front.started && !front.target) update(front.id, { target: url })
        else add(url)
      }
    }
    // An agent's tab: adopt it (in place of an empty tab in front), or bring it forward.
    const adopt = () => {
      for (const { id, agent } of takeAgentTabs()) {
        const list = opened.current
        if (!list.some(tab => tab.id === id)) {
          const front = list.find(tab => tab.id === activeRef.current)
          const tab: Tab = { id, started: true, agent }
          const next = front && !front.started && !front.target ? list.map(item => item === front ? tab : item) : [...list, tab]
          opened.current = next
          setTabs(next)
        }
        activeRef.current = id
        setActive(id)
        bridge?.agentTabShown(id, true)
      }
    }
    show(); adopt()
    return onBrowserUrls(() => { show(); adopt() })
  }, [add, bridge, update])

  useEffect(() => () => { for (const tab of opened.current) void bridge?.close(tab.id) }, [bridge])

  useEffect(() => {
    try {
      const urls = tabs.map(tab => tab.url || tab.target || '')
      localStorage.setItem(savedKey(workspaceId), JSON.stringify({ urls, active: Math.max(0, tabs.findIndex(tab => tab.id === active)) }))
    } catch { /* session only */ }
  }, [active, tabs, workspaceId])

  // A tab loads the first time it is shown.
  useEffect(() => {
    if (open && current?.target && !current.started) load(current.id, current.target)
  }, [current, load, open])

  useLayoutEffect(() => {
    if (!open || !panel.current) return
    restoreFocus.current = document.activeElement as HTMLElement
    const root = panel.current
    return () => {
      if (root.contains(document.activeElement)) restoreFocus.current?.focus({ preventScroll: true })
    }
  }, [open])

  // Keep the page over its slot. The slot moves with every panel and window
  // change; while a menu covers it or a divider is dragged, show a picture.
  const showing = !!(visible && open && current?.started && current.url && current.url !== 'about:blank')
  const currentId = current?.id
  useEffect(() => {
    const slot = viewport.current
    if (!bridge || !slot || !currentId) return
    const id = currentId
    if (!showing) { bridge.show(id, null); setHidden(true); return }
    const workbench = slot.closest<HTMLElement>('.ambio-project-workbench')
    const sidebar = slot.closest<HTMLElement>('.ambio-workbench-sidebar')
    let last = '', frame = 0, stable = 0, live = false, capturing = false, disposed = false
    const covered = (rect: DOMRect) => {
      if (workbench?.dataset.sidebarResizing) return true
      for (const element of document.querySelectorAll<HTMLElement>(OVERLAYS)) {
        if (slot.contains(element) || !element.getClientRects().length) continue
        if (intersects(element.getBoundingClientRect(), rect)) return true
      }
      return false
    }
    const place = (bounds: BrowserBounds | null) => {
      const key = JSON.stringify(bounds)
      if (key === last) return false
      last = key
      bridge.show(id, bounds)
      return true
    }
    const hide = () => {
      if (!live || capturing) return
      capturing = true
      void bridge.capture(id).then(picture => {
        capturing = false
        if (disposed) return
        if (picture) setSnapshot(picture)
        live = false; setHidden(true); place(null)
      })
    }
    const sync = () => {
      const slotRect = slot.getBoundingClientRect()
      const clip = sidebar?.getBoundingClientRect() ?? slotRect
      const left = Math.max(slotRect.left, clip.left, 0), right = Math.min(slotRect.right, clip.right, window.innerWidth)
      const top = Math.max(slotRect.top, 0), bottom = Math.min(slotRect.bottom, window.innerHeight)
      const visibleRect = new DOMRect(left, top, right - left, bottom - top)
      if (visibleRect.width < 2 || visibleRect.height < 2) { live = false; setHidden(true); return place(null) }
      if (covered(visibleRect)) { hide(); return false }
      live = true; setHidden(false)
      return place({ x: visibleRect.x, y: visibleRect.y, width: visibleRect.width, height: visibleRect.height })
    }
    // Follow motion frame by frame until the slot holds still.
    const tick = () => {
      frame = 0
      stable = sync() ? 0 : stable + 1
      if (stable < 8) frame = requestAnimationFrame(tick)
    }
    const kick = () => { stable = 0; if (!frame) frame = requestAnimationFrame(tick) }
    const resized = new ResizeObserver(kick)
    resized.observe(slot)
    if (sidebar) resized.observe(sidebar)
    const mutations = new MutationObserver(kick)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'hidden', 'style', 'data-sidebar-resizing', 'data-map-collapsed', 'aria-expanded'] })
    window.addEventListener('resize', kick)
    kick()
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      resized.disconnect(); mutations.disconnect(); window.removeEventListener('resize', kick)
      bridge.show(id, null)
    }
  }, [bridge, currentId, showing])

  // Tabs close with the panel's project.
  useEffect(() => () => { for (const tab of opened.current) void bridge?.close(tab.id) }, [bridge])

  // A picture and a search belong to the tab they were made in.
  useEffect(() => { setSnapshot(''); setFind(null); setAnnotating(false); setPicked(null); setComment('') }, [active])

  // While commenting, the page waits for the person to point at something.
  useEffect(() => {
    if (!annotating || picked || !bridge || !currentId || !showing) return
    let live = true
    void bridge.pick(currentId).then(found => {
      if (!live) return
      if (found) { setPicked(found); requestAnimationFrame(() => commentInput.current?.focus()) } else setAnnotating(false)
    })
    return () => { live = false; bridge.cancelPick(currentId) }
  }, [annotating, bridge, currentId, picked, showing])

  const addComment = async () => {
    if (!picked || !current || !comment.trim() || adding) return
    setAdding(true)
    try {
      const png = picked.image
      const code: string[] = []
      if (png && window.ambio?.saveAttachment) {
        const bytes = Uint8Array.from(atob(png), letter => letter.charCodeAt(0))
        code.push(attachmentReference(await window.ambio.saveAttachment(workspaceId, { kind: 'image', bytes, type: 'image/png', name: 'browser-comment.png' })))
      }
      const note = `On ${current.url} in the Browser panel, ${picked.description}:\n${comment.trim()}`
      window.dispatchEvent(new CustomEvent('ambio:open-agent-dispatch', { detail: { code, note } }))
      setPicked(null); setComment('')
    } finally {
      setAdding(false)
    }
  }

  const typed = current ? address[current.id] : undefined
  const shownAddress = typed ?? (current?.url && current.url !== 'about:blank' ? current.url : current?.target ?? '')

  // Address suggestions from history while typing.
  useEffect(() => {
    const text = editing ? typed?.trim() : ''
    if (!text || !bridge) { setSuggestions([]); setHighlight(-1); return }
    let stale = false
    const timer = setTimeout(() => {
      void bridge.suggest(text).then(found => { if (!stale) { setSuggestions(found); setHighlight(-1) } }).catch(() => {})
    }, 80)
    return () => { stale = true; clearTimeout(timer) }
  }, [bridge, editing, typed])

  const blank = !current?.started || !current.url || current.url === 'about:blank'

  // The new tab page: servers answering on this computer, and recent pages.
  const refreshStart = useCallback(() => {
    if (!bridge) return
    void bridge.localServers().then(setServers).catch(() => setServers([]))
    void bridge.suggest('').then(found => setRecent(found.slice(0, 6))).catch(() => {})
  }, [bridge])
  useEffect(() => {
    if (blank && visible && open) refreshStart()
  }, [blank, open, refreshStart, visible, active])

  const submit = () => {
    if (!current) return
    const chosen = suggestions[highlight]
    const url = chosen ? chosen.url : addressToUrl(typed ?? shownAddress)
    if (!url) return
    load(current.id, url)
    addressInput.current?.blur()
    bridge?.focus(current.id)
  }
  const listOpen = editing && suggestions.length > 0

  return (
    <aside ref={panel} className="ambio-browser" aria-label="Browser" hidden={!visible} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f' && !blank) { event.preventDefault(); openFind() }
    }}>
      <SidebarResizeHandle {...resize} label="Browser width" />
      <header className="ambio-workbench-sidebar__header ambio-browser__header">
        <div className="ambio-browser__tabs" role="tablist" aria-label="Browser tabs" onKeyDown={event => {
          if (!(event.target as HTMLElement).matches('[role=tab]')) return
          const index = tabs.findIndex(tab => tab.id === active)
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
          if (next < 0) return
          event.preventDefault(); setActive(tabs[next].id)
          document.getElementById(`browser-tab-${tabs[next].id}`)?.focus({ preventScroll: true })
        }}>
          {tabs.map(tab => {
            const label = tabLabel(tab)
            return <div key={tab.id} className="ambio-browser__tab" data-active={tab.id === active}>
              <button type="button" role="tab" id={`browser-tab-${tab.id}`} aria-selected={tab.id === active} aria-controls="ambio-browser-page"
                tabIndex={tab.id === active ? 0 : -1} title={tab.agent ? `Opened by an agent\n${tab.url || label}` : tab.url || label} onClick={() => setActive(tab.id)}>
                {tab.loading ? <span className="ambio-browser__spinner" aria-hidden="true" />
                  : tab.agent ? <AgentIcon />
                  : tab.favicon ? <img src={tab.favicon} alt="" width={14} height={14} onError={() => update(tab.id, { favicon: undefined })} />
                  : <GlobeIcon />}
                <span>{label}</span>
              </button>
              <button type="button" aria-label={`Close ${label}`} title="Close tab" onClick={() => remove(tab.id)}><InboxIcon name="close" size={13} /></button>
            </div>
          })}
        </div>
        <div className="ambio-browser__actions">
          <button type="button" className="ambio-workbench-sidebar__action" aria-label="New tab" title="New tab"
            disabled={tabs.length >= MAX_BROWSER_TABS} onClick={() => add()}><InboxIcon name="plus" /></button>
          <button type="button" className="ambio-workbench-sidebar__action" aria-label="Hide browser" title="Hide browser" onClick={onClose}><InboxIcon name="close" /></button>
        </div>
      </header>
      <form className="ambio-browser__bar" onSubmit={event => { event.preventDefault(); submit() }}>
        <button type="button" aria-label="Back" title="Back (Alt+Left)" disabled={!current?.canGoBack} onClick={() => current && bridge?.back(current.id)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <button type="button" aria-label="Forward" title="Forward (Alt+Right)" disabled={!current?.canGoForward} onClick={() => current && bridge?.forward(current.id)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
        </button>
        {current?.loading
          ? <button type="button" aria-label="Stop loading" title="Stop" onClick={() => current && bridge?.stop(current.id)}><InboxIcon name="stop" size={14} /></button>
          : <button type="button" aria-label="Reload" title="Reload (F5)" disabled={blank} onClick={() => current && bridge?.reload(current.id)}><InboxIcon name="retry" size={14} /></button>}
        <input ref={addressInput} className="ambio-browser__address" aria-label="Address" placeholder="Search or enter an address, like localhost:5173"
          spellCheck={false} autoComplete="off" value={shownAddress}
          role="combobox" aria-autocomplete="list" aria-expanded={listOpen} aria-controls="ambio-browser-suggestions"
          aria-activedescendant={listOpen && highlight >= 0 ? `ambio-browser-suggestion-${highlight}` : undefined}
          data-editing={editing || undefined}
          onFocus={event => { setEditing(true); event.currentTarget.select() }}
          onBlur={() => setEditing(false)}
          onChange={event => current && setAddress(text => ({ ...text, [current.id]: event.target.value }))}
          onKeyDown={event => {
            if (listOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              // -1 is the typed text; the arrows cycle through it and the suggestions.
              const last = suggestions.length - 1
              setHighlight(index => event.key === 'ArrowDown' ? (index >= last ? -1 : index + 1) : (index <= -1 ? last : index - 1))
              return
            }
            if (event.key !== 'Escape' || !current) return
            // Escape puts the page's own address back, closing any suggestions with it.
            if (listOpen) setSuggestions([])
            setAddress(text => { const { [current.id]: _drop, ...rest } = text; return rest })
            event.currentTarget.blur()
          }} />
        {listOpen && <ul id="ambio-browser-suggestions" className="ambio-browser__suggestions" role="listbox" aria-label="Suggestions">
          {suggestions.map((item, index) => <li key={item.url} id={`ambio-browser-suggestion-${index}`} role="option" aria-selected={index === highlight}
            onMouseDown={event => { event.preventDefault(); if (current) { load(current.id, item.url); addressInput.current?.blur() } }}
            onMouseEnter={() => setHighlight(index)}>
            <span>{item.title || hostLabel(item.url)}</span><small>{item.url}</small>
          </li>)}
        </ul>}
        {!!current?.zoom && Math.abs(current.zoom - 1) > 0.001 && <button type="button" className="ambio-browser__zoom"
          aria-label={`Zoom ${Math.round(current.zoom * 100)}%, reset`} title="Reset zoom (Ctrl+0)" onClick={() => bridge?.zoom(current.id, 'reset')}>
          {Math.round(current.zoom * 100)}%
        </button>}
        {current?.emulation && <button type="button" className="ambio-browser__zoom" aria-label={`Shown as ${current.emulation}, show the page as itself`}
          title={`An agent shows this page as ${current.emulation}. Click to show it as itself.`} onClick={() => bridge?.resetEmulation(current.id)}>{current.emulation.replace(/\s\d+×\d+/, '')}</button>}
        <button type="button" aria-label="Comment on the page" title="Comment on the page for Message Agent" aria-pressed={annotating} disabled={blank}
          onClick={() => { setAnnotating(on => !on); setPicked(null); setComment('') }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></svg>
        </button>
        <button type="button" aria-label="Open in default browser" title="Open in default browser" disabled={blank}
          onClick={() => current && bridge?.openExternal(current.id)}><InboxIcon name="open" size={14} /></button>
      </form>
      {find && current && <div className="ambio-browser__find" role="search" aria-label="Find in page">
        <input ref={findInput} aria-label="Find in page" placeholder="Find in page" spellCheck={false} value={find.text}
          onChange={event => {
            const text = event.target.value
            setFind({ text, active: 0, matches: 0 })
            bridge?.find(current.id, text)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); closeFind(); bridge?.focus(current.id) }
            else if (event.key === 'Enter' && find.text) { event.preventDefault(); bridge?.find(current.id, find.text, !event.shiftKey, true) }
          }} />
        <span className="ambio-browser__find-count" aria-live="polite">{find.text ? `${find.active} of ${find.matches}` : ''}</span>
        <button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!find.matches}
          onClick={() => bridge?.find(current.id, find.text, false, true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M18 15l-6-6-6 6" /></svg>
        </button>
        <button type="button" aria-label="Next match" title="Next match (Enter)" disabled={!find.matches}
          onClick={() => bridge?.find(current.id, find.text, true, true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
        <button type="button" aria-label="Close find" title="Close (Esc)" onClick={closeFind}><InboxIcon name="close" size={13} /></button>
      </div>}
      {current?.control && <div className="ambio-browser__control" role="status">
        <span>{current.control === 'agent' ? 'An agent is using this tab.' : 'You have control. The agent waits until you hand the tab back.'}</span>
        <button type="button" onClick={() => bridge?.setControl(current.id, current.control === 'agent' ? 'person' : 'agent')}>
          {current.control === 'agent' ? 'Take control' : 'Hand back'}
        </button>
      </div>}
      {annotating && current && <div className="ambio-browser__comment" role="group" aria-label="Comment on the page">
        {!picked ? <>
          <span>Click something on the page, or drag over an area.</span>
          <button type="button" onClick={() => setAnnotating(false)}>Done</button>
        </> : <>
          <small>{picked.kind === 'element' ? 'Element' : 'Area'}: {picked.description}</small>
          <textarea ref={commentInput} aria-label="Comment" placeholder="What should change here?" rows={2} value={comment}
            onChange={event => setComment(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void addComment() }
              if (event.key === 'Escape') { event.preventDefault(); setPicked(null); setComment('') }
            }} />
          <div>
            <button type="button" onClick={() => { setPicked(null); setComment('') }}>Cancel</button>
            <button type="button" className="ambio-browser__primary" disabled={!comment.trim() || adding} onClick={() => void addComment()}>Add to message</button>
          </div>
        </>}
      </div>}
      {current?.error && <p role="alert" className="ambio-browser__error">{current.error}</p>}
      <div id="ambio-browser-page" ref={viewport} className="ambio-browser__page" role="tabpanel"
        aria-labelledby={current ? `browser-tab-${current.id}` : undefined}>
        {blank && <div className="ambio-browser__start">
          <section aria-label="Running on this computer">
            <header>
              <h2>Running on this computer</h2>
              <button type="button" aria-label="Look for servers again" title="Look again" onClick={refreshStart}><InboxIcon name="retry" size={13} /></button>
            </header>
            {servers === null ? <p>Looking for local servers…</p>
              : servers.length ? <ul>{servers.map(server => <li key={server.url}>
                <button type="button" onClick={() => current && load(current.id, server.url)}>
                  <strong>{server.title || hostLabel(server.url)}</strong><small>{hostLabel(server.url)}</small>
                </button>
              </li>)}</ul>
              : <p>No dev server is answering on the usual ports. Start one in Terminal, or type its address above.</p>}
          </section>
          {recent.length > 0 && <section aria-label="Recent">
            <header><h2>Recent</h2></header>
            <ul>{recent.map(page => <li key={page.url}>
              <button type="button" onClick={() => current && load(current.id, page.url)}>
                <strong>{page.title || hostLabel(page.url)}</strong><small>{page.url}</small>
              </button>
            </li>)}</ul>
          </section>}
          <p className="ambio-browser__hint">Type an address, or a local port like 5173, above.</p>
        </div>}
        {!blank && hidden && snapshot && <img className="ambio-browser__snapshot" src={snapshot} alt="" />}
      </div>
      {current && dialogs[current.id] && (() => {
        const dialog = dialogs[current.id]
        const answer = (ok: boolean) => bridge?.answerDialog(current.id, ok, dialogText, quiet)
        return <div className="ambio-browser__dialog" role="alertdialog" aria-modal="false" aria-labelledby="ambio-browser-dialog-title" aria-describedby="ambio-browser-dialog-message">
          <form onSubmit={event => { event.preventDefault(); answer(true) }}>
            <strong id="ambio-browser-dialog-title">{dialog.origin || 'This page'} says</strong>
            <p id="ambio-browser-dialog-message">{dialog.message}</p>
            {dialog.kind === 'prompt' && <input aria-label="Answer" value={dialogText} autoFocus onChange={event => setDialogText(event.target.value)} />}
            <label><input type="checkbox" checked={quiet} onChange={event => setQuiet(event.target.checked)} /> Don't let this page show more dialogs</label>
            <div>
              {dialog.kind !== 'alert' && <button type="button" onClick={() => answer(false)}>Cancel</button>}
              <button type="submit" className="ambio-browser__primary" autoFocus={dialog.kind !== 'prompt'}>OK</button>
            </div>
          </form>
        </div>
      })()}
      {downloads.length > 0 && <ul className="ambio-browser__downloads" aria-label="Downloads">
        {downloads.map(download => <li key={download.id} data-state={download.state}>
          <div>
            <strong title={download.name}>{download.name}</strong>
            <small>{downloadStatus(download)}</small>
            {download.state === 'progressing' && <progress max={download.total || undefined} value={download.total ? download.received : undefined} />}
          </div>
          {download.state === 'completed' && <button type="button" onClick={() => bridge?.showDownload(download.id)}>Show in folder</button>}
          {download.state === 'progressing' && <button type="button" onClick={() => bridge?.cancelDownload(download.id)}>Cancel</button>}
          {download.state !== 'progressing' && <button type="button" className="ambio-browser__dismiss" aria-label={`Dismiss ${download.name}`} title="Dismiss"
            onClick={() => setDownloads(list => list.filter(item => item.id !== download.id))}><InboxIcon name="close" size={12} /></button>}
        </li>)}
      </ul>}
    </aside>
  )
}

function AgentIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-label="Opened by an agent" role="img">
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />
  </svg>
}

function GlobeIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
  </svg>
}
