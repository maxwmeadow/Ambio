import { useEffect, useMemo, useRef, useState } from 'react'
import { clashGroups, clashName, clashPlace, clashReferences, clashRequest, type ClashSide, type MapClash } from '../../shared/mapClash'
import { commitMeaningEdits } from '../canvas/meaningActions'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { useBranchMapStore } from '../store/branchMapStore'
import { useCheckoutStore } from '../store/checkoutStore'
import { useConversationPreferences } from '../store/conversationPreferences'
import { useGraphStore } from '../store/graphStore'
import { branchLabel } from './branchMapModel'
import { ConnectorLogo } from './ConnectorLogo'
import { buildSessions } from './sessionListModel'
import { Chevron } from './ui/Chevron'

const keyOf = (clash: MapClash) => `${clash.into}\n${clash.from}\n${clash.subject}\n${clash.id}`

/**
 * What two branches put in different places, one row each, one column per
 * branch. A pick applies at once and stays shown until the table closes, so
 * it can be changed. A column's header takes all of that branch's.
 */
export function MapClashTable({ clashes, onClose, onKept }: {
  clashes: readonly MapClash[]
  onClose: () => void
  /** Whether settled rows are still on show: the table stays for them. */
  onKept: (kept: boolean) => void
}) {
  // Every clash seen while this is open, in the order it was seen.
  const [seen, setSeen] = useState<MapClash[]>([])
  const [picked, setPicked] = useState<Record<string, ClashSide>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => setSeen(current => {
    const fresh = new Map(clashes.map(clash => [keyOf(clash), clash]))
    const known = current.map(clash => fresh.get(keyOf(clash)) ?? clash)
    const have = new Set(known.map(keyOf))
    return [...known, ...clashes.filter(clash => !have.has(keyOf(clash)))]
  }), [clashes])
  const open = useMemo(() => new Set(clashes.map(keyOf)), [clashes])
  // One settled elsewhere, by an agent or on the map, leaves the table.
  const rows = seen.filter(clash => open.has(keyOf(clash)) || picked[keyOf(clash)])
  const kept = rows.length > clashes.length
  useEffect(() => { onKept(kept); return () => onKept(false) }, [kept, onKept])

  const files = useGraphStore(s => s.files)
  // A settled file can still go to the other side: it is on the map by one name.
  const fileOf = (clash: MapClash) => {
    if (clash.subject !== 'file') return undefined
    const found = files.filter(file => file.relPath.replace(/\\/g, '/') === clash.id)
    return found.length === 1 ? found[0] : undefined
  }
  const pick = async (wanted: readonly MapClash[], side: ClashSide) => {
    const still = wanted.filter(clash => open.has(keyOf(clash)))
    const moved = wanted.filter(clash => !open.has(keyOf(clash)) && picked[keyOf(clash)] !== side && fileOf(clash))
    if (busy || !still.length && !moved.length) return
    setBusy(true)
    const show = (list: readonly MapClash[]) => setPicked(current => ({ ...current, ...Object.fromEntries(list.map(clash => [keyOf(clash), side])) }))
    try {
      if (still.length && await useBranchMapStore.getState().resolve(still, side)) show(still)
      if (moved.length) {
        const edits = moved.map(clash => ({ op: 'assign' as const, fileIds: [fileOf(clash)!.id], systemId: (side === 'ours' ? clash.oursId : clash.theirsId) || null }))
        if (await commitMeaningEdits(useBranchMapStore.getState().workspaceId, edits, 'Moved to the other branch\'s place', { announce: false })) show(moved)
      }
    } finally { setBusy(false) }
  }

  return <div className="ambio-map-clash">
    {clashGroups(rows).map(group => {
      const side = (which: ClashSide, name: string) => <th scope="col">
        <button type="button" disabled={busy} title={`Take all of ${name}'s`} aria-label={`Take all of ${name}'s`} onClick={() => { void pick(group.clashes, which) }}>{name}</button>
      </th>
      return <table key={`${group.into}\n${group.from}`} aria-label={`Map clash between ${branchLabel(group.into)} and ${branchLabel(group.from)}`}>
        <thead><tr>
          <th scope="col">{group.clashes.every(clash => clash.subject === 'file') ? 'File' : group.clashes.every(clash => clash.subject === 'system') ? 'System' : 'On the map'}</th>
          {side('ours', branchLabel(group.into))}
          {side('theirs', branchLabel(group.from))}
        </tr></thead>
        <tbody>{group.clashes.map(clash => {
          const key = keyOf(clash), settled = !open.has(key)
          const cell = (which: ClashSide) => {
            const place = clashPlace(clash, which)
            return <td><button type="button" aria-pressed={picked[key] === which} title={place}
              disabled={busy || settled && picked[key] !== which && !fileOf(clash)} onClick={() => { void pick([clash], which) }}>{place}</button></td>
          }
          return <tr key={key}><th scope="row" title={clash.subject === 'file' ? clash.id : clash.label}>{clashName(clash)}</th>{cell('ours')}{cell('theirs')}</tr>
        })}</tbody>
      </table>
    })}
    <footer>
      {clashes.length > 0 && <GiveClash clashes={clashes} onGiven={onClose} />}
      <button type="button" className="ambio-map-clash__end" onClick={onClose}>{clashes.length ? 'Later' : 'Done'}</button>
    </footer>
  </div>
}

/** Opens a conversation with the clash attached and the request written, ready to send. */
function giveClash(workspaceId: string, clashes: readonly MapClash[], threadId: string | null) {
  useConversationPreferences.setState({ requested: { workspaceId, threadId } })
  window.dispatchEvent(new CustomEvent('ambio:open-agent-dispatch', { detail: { code: clashReferences(clashes), note: clashRequest(clashes) } }))
}

function GiveClash({ clashes, onGiven }: { clashes: readonly MapClash[]; onGiven: () => void }) {
  const [choosing, setChoosing] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const projectRoot = useGraphStore(s => s.currentProject?.rootPath ?? '')
  const published = useAgentSessionStore(s => s.workspaceId === workspaceId ? s.sessions : null)
  const locked = useAgentSessionStore(s => s.locked)
  const checkouts = useCheckoutStore(s => s.snapshot?.checkouts)
  // Whoever made the branch knows it best, so it is offered first.
  const sessions = useMemo(() => {
    const from = new Set(clashes.map(clash => clash.from))
    return buildSessions(published ?? [], checkouts ?? [], projectRoot)
      .map(session => ({ ...session, made: !!session.branch && from.has(session.branch) }))
      .sort((a, b) => Number(b.made) - Number(a.made))
  }, [published, checkouts, projectRoot, clashes])
  useEffect(() => {
    if (!choosing) return
    menu.current?.querySelector('button')?.focus()
    const outside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setChoosing(false) }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [choosing])
  const give = (threadId: string | null) => { giveClash(workspaceId, clashes, threadId); onGiven() }
  return <div className="ambio-map-clash__give">
    {choosing && <div ref={menu} role="menu" aria-label="Give to an agent" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setChoosing(false); button.current?.focus(); return }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      const items = [...event.currentTarget.querySelectorAll('button')]
      items[(items.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }}>
      <div className="ambio-map-clash__agents">{sessions.map(session => <button key={session.id} type="button" role="menuitem" title={session.title} onClick={() => give(session.id)}>
        <ConnectorLogo clientId={session.agent} className="ambio-map-clash__logo" onDark /><span>{session.title}</span>
        {(session.made || session.state === 'working') && <small>{session.made ? 'made this branch' : 'working'}</small>}
      </button>)}</div>
      <button type="button" role="menuitem" onClick={() => give(null)}><span>New conversation</span></button>
    </div>}
    <button ref={button} type="button" aria-haspopup="menu" aria-expanded={choosing} disabled={locked} onClick={() => setChoosing(!choosing)}>
      Give to an agent<Chevron size={11} direction="up" />
    </button>
  </div>
}
