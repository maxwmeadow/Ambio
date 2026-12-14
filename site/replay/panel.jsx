import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { CasePanel } from '../../src/renderer/components/CasePanel'
import { useGraphStore } from './session'
import '../../src/renderer/styles/investigations.css'
import './panel.css'

function Source({ fixed }) {
  const dialog = useRef(null)
  useEffect(() => { dialog.current.showModal() }, [])
  return <dialog ref={dialog} aria-label="search.py" onClose={useGraphStore.getState().closeSource}>
    <form method="dialog"><strong>search.py</strong><button>Close</button></form>
    <pre>{'def visible_files(files, query):\n    ' + (fixed
      ? 'return [name for name in files if query in name]'
      : 'files[:] = [name for name in files if query in name]\n    return files')}</pre>
  </dialog>
}

function Example() {
  const host = useRef(null)
  const replay = useGraphStore(state => state.replay)
  const source = useGraphStore(state => state.source)
  // Begin with the recorded evidence visible. Leave subsequent disclosures
  // and navigation to CasePanel, including its replay timer.
  useEffect(() => {
    if (replay?.frameCursor === 1) {
      const evidence = host.current.querySelector('.ambio-case__step .ambio-case__run')
      if (evidence) evidence.open = true
    }
  }, [replay?.frameCursor])
  if (!replay) return <button className="reopen" onClick={() => useGraphStore.getState().replaySeekFrame(0)}>
    Reopen investigation
  </button>
  return <div ref={host} className="desktop">
    <CasePanel />
    {source && <Source fixed={replay.frameCursor >= 3} />}
  </div>
}

const host = document.querySelector('ambio-replay')
const sheet = document.createElement('link')
sheet.rel = 'stylesheet'
sheet.href = '/replay/panel.css'
sheet.onload = () => {
  const mount = document.createElement('div')
  host.shadowRoot.querySelector('slot').replaceWith(mount)
  createRoot(mount).render(<Example />)
}
host.attachShadow({ mode: 'open' }).append(sheet, document.createElement('slot'))
