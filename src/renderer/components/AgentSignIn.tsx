import { useEffect, useState } from 'react'
import type { AgentSignInHost, AgentSignInView } from '../../shared/agentSignIn'
import { agentSignInModel } from './agentSignInModel'
import '../styles/agentSignIn.css'

export function AgentSignIn({ hostId, compact }: { hostId: AgentSignInHost; compact?: boolean }) {
  const [state, setState] = useState<AgentSignInView>({ hostId, phase: 'checking' })
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const api = window.ambio.agentSignIn
  useEffect(() => {
    if (!api) return
    let active = true
    const receive = (next: AgentSignInView) => {
      if (!active || next.hostId !== hostId) return
      setState(next)
      if (!next.acceptsCode) { setCode(''); setSubmitted(false) }
    }
    const status = (refresh = false) => void api.status(hostId, refresh).then(receive, () => {
      receive({ hostId, phase: 'failed', message: 'Could not check sign-in status.' })
    })
    const unsubscribe = api.onChanged(receive)
    const focus = () => status(true)
    window.addEventListener('focus', focus)
    status(compact === true)
    return () => { active = false; unsubscribe(); window.removeEventListener('focus', focus) }
  }, [api, compact, hostId])
  if (!api) return null

  const view = agentSignInModel(state.hostId === hostId ? state : { hostId, phase: 'checking' })
  const act = async (action: () => Promise<AgentSignInView | void>) => {
    setError('')
    setBusy(true)
    try { const result = await action(); if (result) setState(result) }
    catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Could not update sign-in.'
      setError(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''))
    } finally { setBusy(false) }
  }
  return <div className={`ambio-agent-sign-in${compact ? ' ambio-agent-sign-in--compact' : ''}`}>
    <div className="ambio-agent-sign-in__row">
      <span role="status">{view.text}</span>
      {view.start && <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => api.start(hostId))}>{view.start}</button>}
      {view.signOut && <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => api.signOut(hostId))}>Sign out</button>}
      {view.cancel && <button type="button" className="ambio-settings__button" onClick={() => void act(() => api.cancel(hostId))}>Cancel</button>}
    </div>
    {view.url && <a href={view.url} target="_blank" rel="noopener noreferrer">Open sign-in page again</a>}
    {view.userCode && <div className="ambio-agent-sign-in__row">
      <code>{view.userCode}</code>
      <button type="button" className="ambio-settings__button" onClick={() => void act(() => window.ambio.copyText(view.userCode!))}>Copy</button>
    </div>}
    {view.acceptsCode && <form className="ambio-agent-sign-in__row" onSubmit={event => {
      event.preventDefault()
      void act(async () => {
        await api.submitCode(hostId, code)
        setCode('')
        setSubmitted(true)
      })
    }}>
      <input type="text" aria-label="One-time sign-in code" placeholder="Paste the one-time code" autoComplete="off" spellCheck={false}
        value={code} disabled={submitted} onChange={event => setCode(event.target.value)} />
      <button type="submit" className="ambio-settings__button" disabled={busy || submitted || !code.trim()}>Continue</button>
    </form>}
    {error && <span role="alert">{error}</span>}
  </div>
}
