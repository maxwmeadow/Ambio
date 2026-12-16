import { useEffect, useRef, useState } from 'react'
import { InboxIcon } from './InboxIcon'
import { SESSION_STRIP_ACTIONS } from '../../shared/appMenu'
import type { RailChoice } from '../store/conversationPreferences'

export interface ConversationEntry {
  id: string; title: string; lastAt: number
  chat?: boolean; replyAt: number
  /** The agent is working on it, or waiting to start. */
  active: boolean; unread?: boolean
}

export function ConversationMenu({ entries, currentId, disabled, onOpen, onRename, onDelete, railOf, onRail }: {
  entries: ConversationEntry[]; currentId: string | null; disabled: boolean
  onOpen: (id: string) => void; onRename: (id: string, title: string) => void; onDelete: (id: string) => Promise<void>
  /** Where a conversation stands on the session strip, and changing it. */
  railOf?: (id: string) => { pinned: boolean; onStrip: boolean }
  onRail?: (id: string, choice: RailChoice | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [actions, setActions] = useState<string | null>(null)
  // A conversation's actions float over the list, below its ⋯, rather than inside the list where they would scroll.
  const [actionsAt, setActionsAt] = useState({ top: 0, right: 0 })
  const anchor = useRef<HTMLDivElement>(null)
  const current = entries.find(entry => entry.id === currentId)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node)) { setOpen(false); setEditing(null); setDeleting(null); setActions(null) } }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const unread = entries.filter(entry => entry.unread && entry.id !== currentId).length
  return <div ref={anchor} className="ambio-inbox__heading ambio-inbox__conversations" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); setOpen(false); setEditing(null); setDeleting(null); setActions(null) }
  }}>
    <button type="button" className="ambio-inbox__conversation-button" disabled={disabled || entries.length === 0} aria-haspopup="menu" aria-expanded={open}
      aria-label={`Conversation: ${current?.title ?? 'New conversation'}`} title="Open conversations" onClick={() => { setOpen(!open); setActions(null) }}>
      <h2>{current?.title ?? 'New conversation'}</h2>
      {unread > 0 && <span className="ambio-inbox__conversation-unread">{unread} new {unread === 1 ? 'reply' : 'replies'}</span>}
      {entries.length > 0 && <InboxIcon name="chevron" size={11} />}
    </button>
    {open && <div className="ambio-inbox__conversation-menu" role="menu" aria-label="Conversations" onScroll={() => setActions(null)}>
      {failure && <p role="alert">{failure}</p>}
      {entries.map(entry => <div className="ambio-inbox__conversation-row" key={entry.id}>
        {editing === entry.id ? <form onSubmit={event => { event.preventDefault(); if (title.trim()) { onRename(entry.id, title.trim()); setEditing(null) } }}>
          <input autoFocus aria-label="Conversation name" value={title} maxLength={120} onChange={event => setTitle(event.target.value)} />
          <button type="submit" disabled={!title.trim()}>Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button>
        </form> : <>
          <button className="ambio-inbox__conversation-entry" type="button" role="menuitemradio" aria-checked={entry.id === currentId}
            onClick={() => { onOpen(entry.id); setOpen(false); setActions(null) }} title={entry.title}>
            <strong>{entry.title}</strong>
            <time title={new Date(entry.lastAt).toLocaleString()}>{new Date(entry.lastAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
            {(entry.unread || entry.active) && <small data-attention={entry.unread || undefined}>{entry.unread && <span>New reply</span>}{entry.active && <span>Working</span>}</small>}
          </button>
          <details className="ambio-inbox__conversation-actions" open={actions === entry.id}><summary aria-label={`Actions for ${entry.title}`} onClick={event => {
              event.preventDefault()
              const at = event.currentTarget.getBoundingClientRect()
              setActionsAt({ top: at.bottom + 2, right: window.innerWidth - at.right })
              setActions(actions === entry.id ? null : entry.id)
            }}>⋯</summary>
            <div className="ambio-inbox__conversation-actions-menu" style={actionsAt}>
            <button type="button" disabled={disabled || busy} onClick={() => { setTitle(entry.title); setEditing(entry.id); setDeleting(null); setActions(null) }}>Rename</button>
            {railOf && onRail && (rail => <>
              <button type="button" onClick={() => { onRail(entry.id, rail.pinned ? null : 'pinned'); setActions(null) }}>{rail.pinned ? SESSION_STRIP_ACTIONS.unpin : SESSION_STRIP_ACTIONS.pin}</button>
              {!rail.pinned && <button type="button" onClick={() => { onRail(entry.id, rail.onStrip ? 'hidden' : 'shown'); setActions(null) }}>{rail.onStrip ? SESSION_STRIP_ACTIONS.remove : SESSION_STRIP_ACTIONS.show}</button>}
            </>)(railOf(entry.id))}
            <button type="button" disabled={disabled || busy || entry.active} title={entry.active ? 'Stop this conversation before deleting it' : undefined} onClick={() => { setDeleting(entry.id); setFailure(''); setActions(null) }}>Delete conversation</button>
            </div>
          </details>
        </>}
        {deleting === entry.id && <div className="ambio-inbox__conversation-delete"><p>Delete this conversation? Its messages will be removed. Sheets and code are kept.</p>
          <button type="button" disabled={busy} onClick={() => { setBusy(true); void onDelete(entry.id).then(() => setDeleting(null), error => setFailure(String(error))).finally(() => setBusy(false)) }}>{busy ? 'Deleting…' : 'Delete'}</button>
          <button type="button" disabled={busy} onClick={() => setDeleting(null)}>Keep conversation</button>
        </div>}
      </div>)}
    </div>}
  </div>
}
