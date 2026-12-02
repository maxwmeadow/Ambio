import { useEffect, useState, type PointerEvent } from 'react'
import { TUTORIAL_MOVE, TUTORIAL_PROJECT_ID, TOUR_STOPS } from '../../shared/tutorial'
import { commitMeaningEdits } from '../canvas/meaningActions'
import { useGraphStore } from '../store/graphStore'
import { useTutorialStore } from '../store/tutorialStore'

interface Drag { pointer: number; x: number; y: number; startX: number; startY: number }
interface Frame { left: number; top: number; width: number; height: number }

function nodeFrame(id: string | undefined): Frame | undefined {
  if (!id) return
  const node = document.querySelector(`[data-tutorial-target="canvas"] .react-flow__node[data-id="${CSS.escape(id)}"]`)
  if (!node || getComputedStyle(node).visibility !== 'visible') return
  const { left, top, width, height } = node.getBoundingClientRect()
  if (width && height) return { left, top, width, height }
}

function contains(frame: Frame, x: number, y: number) {
  return x >= frame.left && x <= frame.left + frame.width && y >= frame.top && y <= frame.top + frame.height
}

/** Restrict the gesture to one file and one receiving system. The drop uses
 * the same recorded assignment as an ordinary Floor drag. */
export function TourMoveFile() {
  const active = useTutorialStore(state => state.open && TOUR_STOPS[state.stop].practice === 'move-file')
  const done = useTutorialStore(state => state.practiced['move-file'])
  const file = useGraphStore(state => active ? state.files.find(item => item.relPath === TUTORIAL_MOVE.file) : undefined)
  const system = useGraphStore(state => active ? state.systems.find(item => item.name === TUTORIAL_MOVE.system) : undefined)
  const [frames, setFrames] = useState<{ source?: Frame; destination?: Frame }>({})
  const [drag, setDrag] = useState<Drag | null>(null)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(false)

  useEffect(() => {
    if (!active) return
    let frame = 0
    const measure = () => {
      const source = nodeFrame(file?.id)
      const destination = nodeFrame(system?.id)
      setFrames(old => (
        sameFrame(old.source, source) && sameFrame(old.destination, destination) ? old : { source, destination }
      ))
      frame = requestAnimationFrame(measure)
    }
    measure()
    return () => { cancelAnimationFrame(frame); setDrag(null); setRetry(false) }
  }, [active, file?.id, system?.id])

  useEffect(() => {
    if (active && !busy && file?.systemId && file.systemId === system?.id) useTutorialStore.getState().completePractice('move-file')
  }, [active, busy, file?.systemId, system?.id])

  if (!active || !file || !system) return null

  const move = async () => {
    if (busy || done || useGraphStore.getState().currentProject?.id !== TUTORIAL_PROJECT_ID) return
    setBusy(true)
    setRetry(false)
    const changed = await commitMeaningEdits(TUTORIAL_PROJECT_ID, [
      { op: 'assign', systemId: system.id, fileIds: [file.id] },
    ], 'Moved receipts.ts into Notifications', { announce: false })
    setBusy(false)
    if (changed) useTutorialStore.getState().completePractice('move-file')
    else setRetry(true)
  }

  const { source, destination } = frames
  const over = !!drag && !!destination && contains(destination, drag.x, drag.y)
  const finish = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag?.pointer !== event.pointerId) return
    setDrag(null)
    if (destination && contains(destination, event.clientX, event.clientY)
      && Math.hypot(drag.startX - event.clientX, drag.startY - event.clientY) > 6) void move()
    else setRetry(true)
  }

  return <>
    {destination && <div className="ambio-tour-drop" data-tutorial-target="practice-destination"
      data-ready={over || undefined} style={destination} />}
    {!done && source && <button type="button" className="ambio-tour-file" data-tutorial-target="practice-file"
      data-tour-action aria-label="Move receipts.ts to Notifications" style={source} disabled={busy}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setRetry(false)
        setDrag({ pointer: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY })
      }}
      onPointerMove={event => {
        if (drag?.pointer === event.pointerId) setDrag({ ...drag, x: event.clientX, y: event.clientY })
      }}
      onPointerUp={finish} onPointerCancel={() => setDrag(null)}
      onClick={event => { if (event.detail === 0) void move() }}>receipts.ts</button>}
    {drag && <div className="ambio-tour-file-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }} aria-hidden="true">receipts.ts</div>}
    {retry && !done && <span className="ambio-tour-drop-status" role="status">Drop receipts.ts inside Notifications to finish the move.</span>}
  </>
}

function sameFrame(a?: Frame, b?: Frame) {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)
}
