import { useEffect, useState } from 'react'
import { USAGE_WARNING_PERCENT, usageWarning, type ClientUsage, type UsageWindow } from '../../shared/agentUsage'
import { InboxIcon } from './InboxIcon'

/** When a window resets, in the person's own time. */
function resetLabel(window: UsageWindow): string {
  if (window.resetsAt) {
    const at = new Date(window.resetsAt)
    if (!Number.isNaN(at.getTime())) return `resets ${at.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
  }
  return window.resetsText ? `resets ${window.resetsText}` : ''
}

/**
 * /usage: how much of each agent's plan limits is used, for every agent
 * Ambio can start. Read fresh each time it opens (electron/agentUsage.ts);
 * a client that gives no numbers says where its limits are shown.
 */
export function UsagePanel({ onClose }: { onClose: () => void }) {
  const [usage, setUsage] = useState<ClientUsage[] | null>(null)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    let active = true
    void window.ambio.listAgentUsage().then(list => { if (active) setUsage(list) }, error => { if (active) setFailed(error instanceof Error ? error.message : String(error)) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() } }
    window.addEventListener('keydown', close, true)
    return () => window.removeEventListener('keydown', close, true)
  }, [onClose])
  return <section className="ambio-usage" role="dialog" aria-label="Usage limits">
    <header>
      <strong>Usage limits</strong>
      <button type="button" className="ambio-inbox__icon" aria-label="Close usage limits" onClick={onClose}><InboxIcon name="close" size={14} /></button>
    </header>
    {failed && <p className="ambio-usage__note">{failed}</p>}
    {!usage && !failed && <p className="ambio-usage__note" role="status">Asking each agent…</p>}
    {usage?.length === 0 && <p className="ambio-usage__note">No agent Ambio can start is installed.</p>}
    {usage?.map(client => <article key={client.hostId} className="ambio-usage__client" data-state={client.state} data-warning={usageWarning(client) || undefined}>
      <h4>{client.label}{client.plan && <small>{client.plan}</small>}</h4>
      {client.windows.map(window => {
        const near = window.usedPercent >= USAGE_WARNING_PERCENT
        return <div key={window.label} className="ambio-usage__window" data-near={near || undefined}>
          <div className="ambio-usage__row"><span>{window.label}</span><span>{Math.round(window.usedPercent)}% used</span></div>
          <div className="ambio-usage__bar" role="meter" aria-label={`${client.label}, ${window.label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(window.usedPercent)}>
            <span style={{ width: `${Math.min(100, window.usedPercent)}%` }} />
          </div>
          {resetLabel(window) && <small>{resetLabel(window)}</small>}
        </div>
      })}
      {client.text && <pre className="ambio-usage__text">{client.text}</pre>}
      <p className="ambio-usage__note">{client.note}</p>
    </article>)}
  </section>
}
