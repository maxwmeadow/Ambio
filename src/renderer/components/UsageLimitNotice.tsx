import { useEffect, useState } from 'react'
import { resetWords, type AgentFailure } from '../../shared/agentFailure'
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

/** What a turn that ran out of usage says, and what will happen next. */
export function usageLimitWords(agent: string, failure: AgentFailure, entry: ResumeEntry | undefined): string {
  const when = resetWords(entry?.resetAt ?? failure.resetAt)
  if (entry?.state === 'scheduled') {
    return when ? `${agent} is out of usage. It resets at ${when}; Ambio will continue then.`
      : `${agent} is out of usage. Ambio will continue once it resets.`
  }
  if (entry?.state === 'gave-up') return `${agent} is out of usage, and it has not reset in a day.`
  return when ? `${agent} is out of usage. It resets at ${when}.` : `${agent} is out of usage.`
}

/**
 * The quiet line under a turn that ran out of usage, with Continue now and
 * Don't continue while a continuation is planned. Not an error: the agent
 * did nothing wrong, and Ambio picks the conversation up again by itself.
 */
export function UsageLimitNotice({ agent, failure, entry }: { agent: string; failure: AgentFailure; entry?: ResumeEntry }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (failed) { setError(failed instanceof Error ? failed.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(failed)) }
    finally { setBusy(false) }
  }
  return <div className="ambio-usage-limit" role="status">
    <p>{usageLimitWords(agent, failure, entry)}</p>
    {entry && <div className="ambio-usage-limit__actions">
      <button type="button" className="ambio-inbox__turn-action" disabled={busy} onClick={() => void act(() => window.ambio.resumeNow(entry.id))}>Continue now</button>
      {entry.state === 'scheduled' && <button type="button" className="ambio-inbox__turn-link" disabled={busy} onClick={() => void act(() => window.ambio.cancelResume(entry.id))}>Don't continue</button>}
    </div>}
    {error && <p className="ambio-usage-limit__error" role="alert">{error}</p>}
  </div>
}
