import { useState, type ReactNode } from 'react'
import { INSTALL_GUIDE, type DeliveryHost } from '../../shared/agentDelivery'
import type { AgentReadiness, AgentTone } from '../../shared/agentReadiness'
import { ConnectorLogo } from './ConnectorLogo'
import '../styles/agentCards.css'

/**
 * The pieces Settings → Agents and agent setup are both drawn with: a row of
 * agents whose border says whether each one can be used, and one card for the
 * chosen agent. The words beside every color say the same thing.
 */

export function AgentPills({ label, columns = 4, children }: { label: string; columns?: 4 | 5; children: ReactNode }) {
  return <div className="ambio-agent-pills" data-columns={columns} role="group" aria-label={label}>{children}</div>
}

export function AgentPill({ clientId, name, status, tone, selected, onSelect }: {
  clientId: string; name: string; status: string; tone: AgentTone; selected: boolean; onSelect: () => void
}) {
  return <button type="button" className="ambio-agent-pill" data-tone={tone} data-agent={clientId} aria-pressed={selected} onClick={onSelect}>
    <ConnectorLogo clientId={clientId} />
    <span>{name}<small>{status}</small></span>
  </button>
}

export function Spinner() { return <span className="ambio-agent-card__spinner" aria-hidden="true" /> }

export function AgentCard({ clientId, name, tone, detail, busy, action, children }: {
  clientId: string; name: string; tone: AgentTone; detail: string; busy?: boolean; action?: ReactNode; children?: ReactNode
}) {
  return <section className="ambio-agent-card" data-tone={tone} data-agent={clientId} aria-label={name}>
    <header className="ambio-agent-card__top">
      <ConnectorLogo clientId={clientId} />
      <div><h3>{name}</h3><p className="ambio-agent-card__status" role="status">{busy && <Spinner />}{detail}</p></div>
      {action && <div className="ambio-agent-card__actions">{action}</div>}
    </header>
    {children}
  </section>
}

/** One setting of the chosen agent. */
export function AgentRow({ title, titleId, text, note, children }: { title: string; titleId?: string; text?: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return <div className="ambio-agent-card__row">
    <div><strong id={titleId}>{title}</strong>{text && <small>{text}</small>}{note}</div>
    {children}
  </div>
}

/** One thing to do, in order: a check once done, and quiet until its turn. */
export function AgentStep({ number, state, title, text, action, children }: {
  number: number; state: 'done' | 'now' | 'wait'; title: string; text: ReactNode; action?: ReactNode; children?: ReactNode
}) {
  return <li className="ambio-agent-step" data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
    <i aria-hidden="true">{state === 'done' ? '✓' : number}</i>
    <div><strong>{title}{state === 'done' && <span className="ambio-visually-hidden"> (done)</span>}</strong><small>{text}</small></div>
    {state !== 'wait' && action && <div className="ambio-agent-card__actions">{action}</div>}
    {state !== 'wait' && children && <div className="ambio-agent-step__more">{children}</div>}
  </li>
}

/** Text to run or send somewhere else. */
export function CopyLine({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  // The main process writes reliably; the web clipboard refuses when the window is not focused.
  const copy = () => void (window.ambio?.copyText ? window.ambio.copyText(text) : navigator.clipboard.writeText(text))
    .then(() => setState('copied'), () => setState('failed')).then(() => setTimeout(() => setState('idle'), 1800))
  return <div className="ambio-agent-copy">
    <code>{text}</code>
    <button type="button" className="ambio-settings__button" aria-label={`Copy ${label}`} onClick={copy}>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy'}</button>
  </div>
}

/** What to do about an agent that is not installed or does not start. */
export function AgentProblem({ host, name, readiness, busy, onLocate, onAutomatic }: {
  host: DeliveryHost; name: string; readiness: AgentReadiness; busy?: boolean; onLocate: () => void; onAutomatic: () => void
}) {
  const { state, error } = readiness
  if (state !== 'missing' && state !== 'broken') return null
  const guide = INSTALL_GUIDE[host.id]
  return <div className="ambio-agent-card__help">
    {state === 'missing' && <p>Install {name}, then check again. Ambio finds it by itself.</p>}
    {error && <><p>{host.available ? 'It said:' : 'What went wrong:'}</p><code className="ambio-agent-card__error" role="alert">{error}</code></>}
    {state === 'broken' && host.available && <p>If it keeps happening, reinstalling {name} usually fixes it.</p>}
    <div className="ambio-agent-card__links">
      {guide && <a className="ambio-settings__link" href={guide} target="_blank" rel="noreferrer">Open install guide</a>}
      <button type="button" className="ambio-settings__link" disabled={busy} onClick={onLocate}>{state === 'missing' ? 'It’s installed somewhere else' : 'Use a different copy'}</button>
      {host.executableOverride && <button type="button" className="ambio-settings__link" disabled={busy} onClick={onAutomatic}>Find it automatically</button>}
    </div>
  </div>
}
