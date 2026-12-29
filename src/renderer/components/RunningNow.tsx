import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DeliveryRun } from '../../shared/agentDelivery'
import { taskRunning, type BackgroundTask } from '../../shared/backgroundTasks'
import { delegationMark, delegationTime, type Delegation } from '../../shared/teamTasks'
import { elapsed } from '../../shared/turnPresentation'
import { TurnLogo } from './AgentTurn'
import { InboxIcon } from './InboxIcon'
import { useNow } from './ui/useNow'
import '../styles/runningNow.css'

const ENDED = { completed: 'Finished', failed: 'Failed', stopped: 'Stopped' } as const
const words = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)

/** A delegation under way: what its agent does now, its conversation, and its Stop. */
export interface RunningDelegation {
  task: Delegation
  /** What its agent is doing, or why it waits. */
  now?: string
  open?: () => void
  stop: () => Promise<unknown>
}

/** One thing under way: what it is, how it goes, how long, and its own Stop. */
function RunningRow({ label, mark, title, detail, gold, time, expanded, onClick, onStop, children }: {
  label: string; mark: ReactNode; title: string; detail?: string; gold?: boolean; time: string
  /** Whether it is opened in place; unset for one that opens elsewhere. */
  expanded?: boolean
  onClick?: () => void
  onStop?: () => Promise<unknown>
  children?: ReactNode
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const stop = async () => {
    setBusy(true); setError('')
    try { await onStop!() } catch (failure) { setError(words(failure)) } finally { setBusy(false) }
  }
  return <section className="ambio-running__row" aria-label={`${label}: ${title}`}>
    <div className="ambio-running__head">
      <button type="button" className="ambio-running__open" aria-expanded={expanded} disabled={!onClick} title={title} onClick={onClick}>
        <span className="ambio-running__mark">{mark}</span>
        <strong>{title}</strong>
        {detail && <small data-gold={gold || undefined}>{detail}</small>}
        <time>{time}</time>
      </button>
      {onStop && <button type="button" className="ambio-running__stop" aria-label={`Stop ${title}`} title="Stop" disabled={busy} onClick={() => { void stop() }}><InboxIcon name="stop" size={11} /></button>}
    </div>
    {error && <p className="ambio-running__error" role="alert">{error}</p>}
    {children}
  </section>
}

function DelegationRow({ item: { task, now, open, stop } }: { item: RunningDelegation }) {
  const clock = useNow(true)
  const mark = delegationMark(task)
  const doing = mark === 'needs-you' ? 'Needs you' : now ? `${task.role}, ${now}` : task.role
  return <RunningRow label="Team task" mark={<TurnLogo clientId={task.client} className="ambio-running__logo" />} title={task.title}
    detail={doing} gold={mark !== 'working'} time={delegationTime(task, clock)} onClick={open} onStop={stop} />
}

/**
 * One thing the agent runs in the background: its name, how long, and its own
 * Stop. It opens to what the command has printed, or what a subagent is doing.
 */
function BackgroundTaskRow({ run, task, working }: { run: DeliveryRun; task: BackgroundTask; working: boolean }) {
  const [open, setOpen] = useState(false)
  const [output, setOutput] = useState<string>()
  const running = taskRunning(task)
  const now = useNow(running)
  useEffect(() => {
    if (!open) return
    let active = true
    const read = () => { void window.ambio.backgroundTaskOutput(run.workspaceId, run.key, task.id).then(text => { if (active) setOutput(text) }, () => { if (active) setOutput('') }) }
    read()
    const timer = running ? setInterval(read, 2000) : undefined
    return () => { active = false; clearInterval(timer) }
  }, [open, running, run.workspaceId, run.key, task.id])
  // Some agents can only stop their background work along with the reply under way.
  const canStop = running && (task.stop === 'task' || !working)
  return <RunningRow label="Background task" mark={<InboxIcon name="terminal" size={16} />} title={task.title}
    detail={running ? task.detail : ENDED[task.state as keyof typeof ENDED]} time={elapsed((task.endedAt ?? now) - task.startedAt)}
    expanded={open} onClick={() => setOpen(!open)} onStop={canStop ? () => window.ambio.stopBackgroundTask(run.workspaceId, run.key, task.id) : undefined}>
    {open && <div className="ambio-running__body">
      {output ? <pre className="ambio-running__output">{output}</pre>
        : output !== undefined && <p className="ambio-running__quiet">{task.detail ?? (running ? 'Nothing printed yet.' : 'It printed nothing.')}</p>}
    </div>}
  </RunningRow>
}

/**
 * Beside the client while anything this conversation started is under way: the
 * team's delegations, then what its agent runs in the background. It turns
 * gold when a delegation needs the person. With nothing running it is not
 * there at all.
 */
export function RunningNowButton({ team, tasks, working }: { team: RunningDelegation[]; tasks: { run: DeliveryRun; task: BackgroundTask }[]; working: (run: DeliveryRun) => boolean }) {
  const [open, setOpen] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation(); setOpen(false)
      area.current?.querySelector<HTMLButtonElement>('.ambio-running__toggle')?.focus()
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', escape, true) }
  }, [open])
  const count = team.length + tasks.length
  useEffect(() => { if (!count) setOpen(false) }, [count])
  if (!count) return null
  const needsYou = team.some(item => delegationMark(item.task) === 'needs-you')
  const label = `Running now, ${count}${needsYou ? ', a team task needs you' : ''}`
  return <div ref={area} className="ambio-running">
    <button type="button" className="ambio-inbox__icon ambio-running__toggle" data-gold={needsYou || undefined} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
      <InboxIcon name="tasks" size={14} /><span className="ambio-running__count">{count}</span>
    </button>
    {open && <div className="ambio-running__panel" role="dialog" aria-label="Running now">
      {team.length > 0 && <h3>Team</h3>}
      {team.map(item => <DelegationRow key={item.task.id} item={item.open ? { ...item, open: () => { setOpen(false); item.open!() } } : item} />)}
      {tasks.length > 0 && <h3>Background tasks</h3>}
      {tasks.map(({ run, task }) => <BackgroundTaskRow key={`${run.key}:${task.id}`} run={run} task={task} working={working(run)} />)}
    </div>}
  </div>
}
