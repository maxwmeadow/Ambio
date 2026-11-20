import { useEffect, useState } from 'react'
import type { AgentSignInHost, AgentSignInState } from '../../shared/agentSignIn'
import { signInControls, signInPlanText, signInStatusText } from './agentSignInModel'
import '../styles/agentSignIn.css'

/** Compact cards offer recovery for a failed turn until its agent is signed in. */
export function AgentSignIn({ hostId, surface }: { hostId: AgentSignInHost; surface: 'settings' | 'guide' | 'turn' }) {
  const compact = surface === 'turn'
  const [state, setState] = useState<AgentSignInState>({ hostId, phase: 'checking' })
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const api = window.ambio?.agentSignIn

  useEffect(() => {
    if (!api) return
    let current = true
    let generation = 0
    const receive = (state: AgentSignInState) => {
      if (state.hostId !== hostId) return
      generation++
      setState(state)
      if (state.phase !== 'waiting') { setCode(''); setCopied(false) }
      setError('')
    }
    const refresh = () => {
      const request = ++generation
      void api.status(hostId).then(state => {
        if (current && request === generation) receive(state)
      }, () => {
        if (current && request === generation) receive({ hostId, phase: 'failed', message: 'Could not check sign-in status.' })
      })
    }
    setState({ hostId, phase: 'checking' })
    const unsubscribe = api.onChanged(receive)
    refresh()
    window.addEventListener('focus', refresh)
    return () => { current = false; unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [api, hostId])

  if (!api || state.hostId !== hostId) return null
  const controls = signInControls(state, compact)
  if (!controls.visible) return null
  const status = signInStatusText(state, compact)
  const plan = signInPlanText(state)
  const run = async (action: () => Promise<unknown>) => {
    setError('')
    setBusy(true)
    try { await action() }
    catch (error) { setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Sign-in action failed.') }
    finally { setBusy(false) }
  }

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
    {(controls.url || controls.userCode || controls.acceptsCode) && <div className="ambio-agent-sign-in__details">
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
    </div>}
    {error && <p role="alert" className="ambio-agent-sign-in__error">{error}</p>}
  </div>
}
