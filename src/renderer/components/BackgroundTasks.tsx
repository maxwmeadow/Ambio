import { useEffect, useState } from 'react'
import type { DeliveryRun } from '../../shared/agentDelivery'
import { taskRunning, type BackgroundTask } from '../../shared/backgroundTasks'
import { elapsed } from '../../shared/turnPresentation'
import { InboxIcon } from './InboxIcon'
import { Chevron } from './ui/Chevron'
import '../styles/teamView.css'

const ENDED = { completed: 'Finished', failed: 'Failed', stopped: 'Stopped' } as const
const words = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)

/**
 * One thing the agent runs in the background: its name, how long, and its own
 * Stop. It opens to what the command has printed, or what a subagent is doing.
 */
export function BackgroundTaskRow({ run, task, working }: { run: DeliveryRun; task: BackgroundTask; working: boolean }) {
  const [open, setOpen] = useState(false)
  const [output, setOutput] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now)
  const running = taskRunning(task)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  useEffect(() => {
    if (!open) return
    let active = true
    const read = () => { void window.ambio.backgroundTaskOutput(run.workspaceId, run.key, task.id).then(text => { if (active) setOutput(text) }, () => { if (active) setOutput('') }) }
    read()
    const timer = running ? setInterval(read, 2000) : undefined
    return () => { active = false; clearInterval(timer) }
  }, [open, running, run.workspaceId, run.key, task.id])
  const body = `background-task-${run.key.slice(0, 12)}-${task.id}`
  // Some agents can only stop their background work along with the reply under way.
  const canStop = running && (task.stop === 'task' || !working)
  const stop = async () => {
    setBusy(true); setError('')
    try { await window.ambio.stopBackgroundTask(run.workspaceId, run.key, task.id) } catch (failure) { setError(words(failure)) } finally { setBusy(false) }
  }
  return <section className="ambio-team__task" data-state={running ? 'working' : task.state === 'completed' ? 'done' : task.state} aria-label={`Background task: ${task.title}`}>
    <div className="ambio-team__task-head">
      <button type="button" className="ambio-team__task-toggle" aria-expanded={open} aria-controls={body} title={task.title} onClick={() => setOpen(!open)}>
        <Chevron expanded={open} size={10} />
        <strong>{task.title}</strong>
        <span className="ambio-team__state" data-state={running ? 'working' : task.state === 'completed' ? 'done' : task.state}>
          {running ? task.detail && <span className="ambio-team__now">{task.detail}</span> : <span>{ENDED[task.state as keyof typeof ENDED]}</span>}
          <time>{elapsed((task.endedAt ?? now) - task.startedAt)}</time>
        </span>
      </button>
      {canStop && <button type="button" className="ambio-team__icon ambio-team__stop" aria-label={`Stop ${task.title}`} title="Stop" disabled={busy} onClick={() => { void stop() }}><InboxIcon name="stop" size={11} /></button>}
    </div>
    {error && <p className="ambio-team__error" role="alert">{error}</p>}
    {open && <div className="ambio-team__task-body" id={body}>
      {output ? <pre className="ambio-team__output">{output}</pre>
        : output !== undefined && <p className="ambio-team__quiet">{task.detail ?? (running ? 'Nothing printed yet.' : 'It printed nothing.')}</p>}
    </div>}
  </section>
}
