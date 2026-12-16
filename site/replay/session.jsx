import { create } from 'zustand'
import { caseReplayFrames } from '../../src/renderer/store/caseFile'
import runs from './runs.json'

const name = 'Files missing after clearing search'
const anchors = [runs[0].watched[0].anchor]
const hypothesis = {
  id: 'H1', status: 'open', anchors,
  text: 'Filtering for .py files might be editing the original list. If so, clearing the search will only have the filtered files left to work with.'
}
const events = [
  ['hypothesis', { hypothesis }],
  ['run', { run: runs[0] }],
  ['verdict', { hypothesis: { ...hypothesis, status: 'confirmed',
    verdict: 'The first call removes design.md from the input. The second call receives that same list, already down to two files.' } }],
  ['run', { run: runs[1] }],
  ['conclusion', { conclusion: {
    rootCause: 'The filter assigns to files[:], replacing the contents of the caller’s list. Clearing the query cannot bring back files that are already gone.',
    fix: 'Return a new list of matches. The same test now restores all three files when the search is cleared.',
    verified: runs[1].id, anchors
  } }]
].map(([type, payload], i) => ({ type: 'investigation:' + type, offsetMs: i * 1400, payload }))

const frames = caseReplayFrames('search', name, 0, events)
function position(frameCursor, playing = false) {
  const { file, eventIndex } = frames[frameCursor]
  return {
    caseFile: file,
    replay: { id: file.id, name, frames, events, cursor: eventIndex, frameCursor,
      playing: playing && frameCursor < frames.length - 1 }
  }
}

// Match the small slice of graphStore used by the desktop replay. No workspace
// is opened. The panel's source links open the file as it was at that step.
export const useGraphStore = create((set, get) => ({
  ...position(1),
  source: false,
  replaySeekFrame: index => set(position(index)),
  replayNext() {
    const next = get().replay.frameCursor + 1
    if (next >= frames.length) return false
    set(position(next, true))
    return true
  },
  setReplayPlaying: playing => set(position(get().replay.frameCursor, playing)),
  stopReplay: () => set({ caseFile: null, replay: null }),
  openSource: () => set({ ...position(get().replay.frameCursor), source: true }),
  closeSource: () => set({ source: false })
}))

export const useShowOnMap = () => useGraphStore(state => state.openSource)
// The example has plain text entries and no chat links or Markdown.
export function AgentMessageContent({ text }) {
  return <div className="ambio-inbox__prose"><p>{text}</p></div>
}

// The desktop's saved-case loader is unreachable in a replay-only session.
export function apiGetInvestigation() {
  throw new Error('No desktop workspace in the web replay')
}
