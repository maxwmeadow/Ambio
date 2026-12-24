import { useEffect, useState } from 'react'
import type { AgentSignInHost } from '../../shared/agentSignIn'
import { useAgentSignIns } from '../store/agentSignIns'
import { signInControls, signInPlanText, signInStatusText } from './agentSignInModel'
import '../styles/agentSignIn.css'

/** One agent's sign-in, for whatever draws it: its state, and the actions with their progress and failure. */
export function useAgentSignInFlow(hostId: AgentSignInHost | undefined) {
  const state = useAgentSignIns(hostId ? [hostId] : [])[hostId!] ?? (hostId ? { hostId, phase: 'checking' as const } : undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Each step of a sign-in starts clean.
  useEffect(() => { setError('') }, [state?.phase])
  const run = async (action: () => Promise<unknown>) => {
    setError('')
    setBusy(true)
    try { await action() }
    catch (error) { setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Sign-in action failed.') }
    finally { setBusy(false) }
  }
  return { hostId, state, busy, error, run }
}
export type AgentSignInFlow = ReturnType<typeof useAgentSignInFlow>

/** While the person is on the provider's page: the way back to it, and any code to carry across. */
export function AgentSignInDetails({ flow }: { flow: AgentSignInFlow }) {
  const { hostId, state, busy, run } = flow
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (state?.phase !== 'waiting') { setCode(''); setCopied(false) } }, [state?.phase])
  const api = window.ambio?.agentSignIn
  if (!api || !hostId || !state) return null
  const controls = signInControls(state)
  if (!controls.url && !controls.userCode && !controls.acceptsCode) return null
  return <div className="ambio-agent-sign-in__details">
    {controls.url && <div className="ambio-agent-sign-in__links">
      <a className="ambio-agent-sign-in__link" href={controls.url} target="_blank" rel="noreferrer">Open sign-in page</a>
      {controls.useDeviceCode && <button type="button" disabled={busy} className="ambio-agent-sign-in__link" onClick={() => void run(() => api.start(hostId, 'device-code'))}>Use a code instead</button>}
    </div>}
    {controls.userCode && <div className="ambio-agent-sign-in__device">
      <span>Enter this code on the sign-in page</span>
      <div className="ambio-agent-sign-in__code-row">
        <code className="ambio-agent-sign-in__code">{controls.userCode}</code>
        <button type="button" disabled={busy} className="ambio-agent-sign-in__button" onClick={() => void run(async () => {
          await navigator.clipboard.writeText(controls.userCode!)
          setCopied(true)
        })}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>}
    {controls.acceptsCode && <form className="ambio-agent-sign-in__code-row" onSubmit={event => {
      event.preventDefault()
      void run(() => api.submitCode(hostId, code))
    }}>
      <label className="ambio-agent-sign-in__field">
        <span>Code from the sign-in page</span>
        <input value={code} autoComplete="off" spellCheck={false} onChange={event => setCode(event.target.value)} />
      </label>
      <button type="submit" disabled={busy || !code.trim()} className="ambio-agent-sign-in__button ambio-agent-sign-in__button--primary">Continue</button>
    </form>}
  </div>
}

/** Compact cards offer recovery for a failed turn until its agent is signed in. */
export function AgentSignIn({ hostId, surface }: { hostId: AgentSignInHost; surface: 'guide' | 'turn' }) {
  const compact = surface === 'turn'
  const flow = useAgentSignInFlow(hostId)
  const { busy, error, run } = flow
  const state = flow.state!
  const api = window.ambio?.agentSignIn
  if (!api) return null
  const controls = signInControls(state, compact)
  if (!controls.visible) return null
  const status = signInStatusText(state, compact)
  const plan = signInPlanText(state)
  return <div className={`ambio-agent-sign-in ambio-agent-sign-in--${surface}`} data-phase={state.phase}>
    <div className="ambio-agent-sign-in__summary">
      {status && <div role="status" className="ambio-agent-sign-in__status">
        <span>{status}</span>
        {plan && <small>{plan}</small>}
      </div>}
      {controls.start && <button type="button" disabled={busy} className="ambio-agent-sign-in__button ambio-agent-sign-in__button--primary" onClick={() => void run(() => api.start(hostId))}>{controls.start}</button>}
      {controls.signOut && <button type="button" disabled={busy} className="ambio-agent-sign-in__button" onClick={() => void run(() => api.signOut(hostId))}>Sign out</button>}
      {controls.cancel && <button type="button" disabled={busy} className="ambio-agent-sign-in__button" onClick={() => void run(() => api.cancel(hostId))}>Cancel</button>}
    </div>
    <AgentSignInDetails flow={flow} />
    {error && <p role="alert" className="ambio-agent-sign-in__error">{error}</p>}
  </div>
}
