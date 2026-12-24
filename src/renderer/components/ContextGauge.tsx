import { useEffect, useRef, useState } from 'react'
import { contextLevel, contextLine, contextPercent, contextRows, contextWords, partColor, tokenCount, type ContextReading } from '../../shared/agentContext'
import '../styles/contextGauge.css'

const RADIUS = 5.5
const AROUND = 2 * Math.PI * RADIUS

/**
 * How full the agent's context window is, in the conversation's top bar. It
 * opens on hover, and stays open on a click, to what fills the window. A
 * client that does not say has no gauge.
 */
export function ContextGauge({ context, agent }: { context: ContextReading; agent: string }) {
  const [over, setOver] = useState(false)
  const [pinned, setPinned] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const open = over || pinned
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) { setPinned(false); setOver(false) } }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation(); setPinned(false); setOver(false)
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', escape, true) }
  }, [open])
  const percent = contextPercent(context)
  const level = contextLevel(context)
  const line = contextLine(context, agent)
  const rows = contextRows(context)
  const share = (tokens: number) => `${Math.min(100, tokens / context.window * 100)}%`
  return <div ref={area} className="ambio-context" data-level={level} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)}>
    <button type="button" className="ambio-context__toggle" aria-label={`Context ${percent}% full`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setPinned(!pinned)}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" data-compacting={context.compacting || undefined}>
        <circle cx="7" cy="7" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".28" />
        <circle cx="7" cy="7" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray={`${AROUND * percent / 100} ${AROUND}`} transform="rotate(-90 7 7)" />
      </svg>
      <span>{percent}%</span>
    </button>
    {open && <div className="ambio-context__panel" role="dialog" aria-label="Context">
      <h3>Context</h3>
      <p className="ambio-context__total"><strong>{percent}%</strong><span>{contextWords(context)}</span></p>
      <div className="ambio-context__bar" aria-hidden="true">
        {context.parts?.length && level !== 'full'
          ? context.parts.map(part => <i key={part.id} style={{ width: share(part.tokens), background: `light-dark(${partColor(part.id).join(', ')})` }} />)
          : <i data-whole style={{ width: share(context.used) }} />}
        {!!context.compactsAt && <b style={{ left: share(context.compactsAt) }} />}
      </div>
      {line && <p className="ambio-context__line">{line}</p>}
      {rows.length > 0 && <dl>
        {rows.map(row => <div key={row.id}>
          <dt>{!!context.parts?.length && <i data-free={row.free} style={row.free ? undefined : { background: `light-dark(${partColor(row.id).join(', ')})` }} />}{row.label}</dt>
          <dd>{tokenCount(row.tokens)}</dd>
        </div>)}
      </dl>}
    </div>}
  </div>
}
