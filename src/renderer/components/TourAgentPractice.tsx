import { useEffect, useRef, useState } from 'react'
import { TUTORIAL_PROJECT_ID, TUTORIAL_QUESTION } from '../../shared/tutorial'
import type { AgentCursor } from '../canvas/agentCursors'
import { useGraphStore } from '../store/graphStore'
import { useTutorialStore } from '../store/tutorialStore'
import { InboxIcon } from './InboxIcon'

const CURSOR_ID = 'harbor-tutorial'
const STOPS = ['Api', 'Commerce', 'Storage'] as const

function describeStep(index: number) {
  return ['Reading the checkout route', 'Following the order through Commerce', 'Checking where the order is stored'][index]
}

function showCursor(index: number) {
  const graph = useGraphStore.getState()
  if (graph.currentProject?.id !== TUTORIAL_PROJECT_ID) return
  const system = graph.systems.find(item => item.name === STOPS[index])
  const now = Date.now()
  const cursor: AgentCursor = {
    id: CURSOR_ID, agent: 'ambio-chat', name: 'Demo agent', color: '#2f7d72', ordinal: 1,
    verb: 'reading', subject: STOPS[index], phrase: describeStep(index),
    running: true, targets: system ? [system.id] : [], moveKey: index + 1, at: now,
  }
  useGraphStore.setState({ agentCursors: { ...graph.agentCursors, [CURSOR_ID]: cursor } })
}

function clearCursor() {
  const { [CURSOR_ID]: cursor, ...other } = useGraphStore.getState().agentCursors
  if (cursor) useGraphStore.setState({ agentCursors: other })
}

/** A local scripted conversation. It has no connection, inbox or delivery API. */
export function TourAgentPractice() {
  const done = useTutorialStore(state => state.practiced.agent)
  const [step, setStep] = useState(-1)
  const timers = useRef<number[]>([])
  useEffect(() => () => {
    for (const timer of timers.current) window.clearTimeout(timer)
    clearCursor()
  }, [])

  const send = () => {
    if (step >= 0 || done) return
    setStep(0)
    showCursor(0)
    timers.current = [1, 2, 3].map(index => window.setTimeout(() => {
      setStep(index)
      if (index < STOPS.length) showCursor(index)
      else {
        clearCursor()
        useTutorialStore.getState().completePractice('agent')
      }
    }, index * 950))
  }

  return <aside className="ambio-inbox ambio-tour-agent nodrag nowheel" aria-label="Agent practice" data-tutorial-target="practice-agent">
    <header className="ambio-workbench-sidebar__header ambio-inbox__header">
      <span className="ambio-inbox__brand"><InboxIcon name="agent" size={18} /></span>
      <strong>Message agent</strong>
      <span className="ambio-tour-agent__label">Scripted demo</span>
    </header>
    <div className="ambio-inbox__history" aria-label="Practice messages">
      {step < 0 && !done ? <div className="ambio-inbox__empty">
        <h3>Trace a checkout</h3>
        <p>Send the example question, then follow the cursor on the map.</p>
      </div> : <article className="ambio-inbox__message">
        <div className="ambio-inbox__user"><span className="ambio-inbox__entry-label">YOU</span><p>{TUTORIAL_QUESTION}</p></div>
        <div className="ambio-tour-agent__reply" aria-live="polite">
          <span className="ambio-inbox__entry-label">DEMO AGENT</span>
          {done ? <p>Api receives the request. Commerce prices the order and charges the card. Storage saves the result. You can follow an agent cursor like this in your own projects.</p>
            : <p>{describeStep(step)}…</p>}
        </div>
      </article>}
    </div>
    <form className="ambio-tour-agent__compose" onSubmit={event => { event.preventDefault(); send() }}>
      <label htmlFor="harbor-tour-message">Practice message</label>
      <textarea id="harbor-tour-message" value={step < 0 && !done ? TUTORIAL_QUESTION : ''} readOnly rows={2} />
      <button type="submit" className="ambio-tour__button ambio-tour__button--primary" data-tour-action disabled={step >= 0 || !!done}>Send</button>
    </form>
  </aside>
}
