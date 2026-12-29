import { useEffect, useState } from 'react'
import type { AgentFailure } from '../../shared/agentFailure'
import { usageLimitWords } from '../../shared/turnPresentation'
import type { ResumeEntry, ResumeState } from '../../shared/agentResume'

// One subscription for every turn on screen: many turns, one IPC listener.
let shared: ResumeState = { enabled: true, entries: [] }
const listeners = new Set<(state: ResumeState) => void>()
let subscribed = false
function subscribe(listener: (state: ResumeState) => void) {
  listeners.add(listener)
  if (!subscribed && window.ambio?.resumeState) {
    subscribed = true
    const take = (state: ResumeState) => { shared = state; for (const each of listeners) each(state) }
    void window.ambio.resumeState().then(take, () => {})
    window.ambio.onResumeChanged(take)
  }
  return () => { listeners.delete(listener) }
}

/** Continuations planned in this project, kept current as they change (AGENT_TEAMS_PLAN §6). */
export function useResumeEntries(workspaceId: string | undefined): ResumeEntry[] {
  const [state, setState] = useState(shared)
  useEffect(() => subscribe(setState), [])
  return workspaceId ? state.entries.filter(entry => entry.workspaceId === workspaceId) : []
}

/** Whether conversations continue by themselves when their usage resets. */
export function useResumeEnabled(): [boolean, (enabled: boolean) => Promise<void>] {
  const [state, setState] = useState(shared)
  useEffect(() => subscribe(setState), [])
  return [state.enabled, enabled => window.ambio.setResumeEnabled(enabled)]
}

/**
 * The one line under a turn that ran out of usage, with Continue now and
 * Cancel while a continuation is planned. Not an error: the agent did nothing
 * wrong, and Ambio picks the conversation up again by itself.
 */
export function UsageLimitNotice({ failure, entry }: { failure: AgentFailure; entry?: ResumeEntry }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (failed) { setError(failed instanceof Error ? failed.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(failed)) }
    finally { setBusy(false) }
  }
  return <span className="ambio-usage-limit" role="status">
    <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M8 4.8V8l2.2 1.6" /></svg>
    <span>{usageLimitWords(failure, entry)}</span>
    {entry && <button type="button" disabled={busy} title={entry.state === 'scheduled' ? 'Try again without waiting for the reset' : undefined} onClick={() => void act(() => window.ambio.resumeNow(entry.id))}>Continue now</button>}
    {entry?.state === 'scheduled' && <button type="button" disabled={busy} title="Do not continue when usage resets" onClick={() => void act(() => window.ambio.cancelResume(entry.id))}>Cancel</button>}
    {error && <span className="ambio-usage-limit__error" role="alert">{error}</span>}
  </span>
}
