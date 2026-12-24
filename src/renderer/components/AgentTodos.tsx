import { useEffect, useRef, useState } from 'react'
import { todoProgress, type AgentTodo, type AgentTodoList } from '../../shared/agentTodos'
import '../styles/agentTodos.css'

const TURN = 2 * Math.PI * 6

function Mark({ state }: { state: AgentTodo['state'] }) {
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {state === 'done' ? <path d="M3 8.5l3.2 3L13 4.5" />
      : state === 'dropped' ? <path d="M4.5 8h7" />
        : <><circle cx="8" cy="8" r="5.5" strokeWidth={state === 'active' ? 2 : 1.6} />{state === 'active' && <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />}</>}
  </svg>
}

const SAID = { done: 'Done', active: 'In progress', pending: 'To do', dropped: 'Dropped' } as const

/**
 * Beside the client while its agent keeps a to-do list: how far it has come and
 * the step it is on, opening to every step. With no list it is not there.
 */
export function AgentTodosButton({ list, working }: { list: AgentTodoList | undefined; working: boolean }) {
  const [open, setOpen] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation(); setOpen(false)
      area.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', escape, true) }
  }, [open])
  useEffect(() => { if (!list) setOpen(false) }, [list])
  if (!list) return null
  const { done, total, finished, current } = todoProgress(list)
  const step = current && (working && current.state === 'active' && current.active || current.text)
  const label = `To-do, ${done} of ${total} done${step ? `: ${step}` : ''}`
  return <div ref={area} className="ambio-todos">
    <button type="button" className="ambio-inbox__icon ambio-todos__toggle" data-state={finished ? 'done' : working ? 'working' : 'stopped'}
      aria-label={label} title={step ?? label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
      {finished
        ? <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="currentColor" /><path className="ambio-todos__tick" d="M5 8.3l2 2 4-4.3" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        : <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="8" cy="8" r="6" strokeOpacity=".22" /><circle cx="8" cy="8" r="6" strokeDasharray={`${TURN * done / total} ${TURN}`} transform="rotate(-90 8 8)" />
        </svg>}
      {/* Short of room, the step wraps out of sight and the count stays. */}
      <span className="ambio-todos__words"><span className="ambio-todos__count">{done}/{total}</span>{step && <span className="ambio-todos__now">{step}</span>}</span>
    </button>
    {open && <div className="ambio-todos__panel" role="dialog" aria-label="To-do">
      <ol>
        {list.items.map(item => <li key={item.id} data-state={item.state} aria-current={item === current && item.state === 'active' ? 'step' : undefined}>
          <span className="ambio-todos__mark" role="img" aria-label={SAID[item.state]}><Mark state={item.state} /></span>
          <span><span className="ambio-todos__text">{item.text}</span>{list.note && item === current && <small>{list.note}</small>}</span>
        </li>)}
      </ol>
    </div>}
  </div>
}
