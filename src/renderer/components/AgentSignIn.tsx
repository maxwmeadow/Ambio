import { useEffect, useState } from 'react'
import type { AgentSignInHost, AgentSignInState } from '../../shared/agentSignIn'
import { agentSignInView } from './agentSignInModel'
import '../styles/agentSignIn.css'

export function AgentSignIn({ hostId, compact = false, canSignOut = false }: {
  hostId: AgentSignInHost
  compact?: boolean
  canSignOut?: boolean
}) {
  const api = window.ambio.agentSignIn
  const [state, setState] = useState<AgentSignInState>({ hostId, phase: 'checking' })
  const [code, setCode] = useState('')
  const [problem, setProblem] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const current = state.hostId === hostId ? state : { hostId, phase: 'checking' as const }
  const view = agentSignInView(current, canSignOut)

  useEffect(() => {
    if (!api) return
    let mounted = true
    let revision = 0
    const show = (next: AgentSignInState) => {
      revision++
      setState(next)
      if (!next.acceptsCode) { setCode(''); setProblem('') }
    }
    const unsubscribe = api.onChanged(next => { if (next.hostId === hostId) show(next) })
    const read = (refresh: boolean) => {
      const before = revision
      void api.status(hostId, refresh).then(next => {
        if (mounted && before === revision) show(next)
      }, () => {
        if (mounted && before === revision) show({ hostId, phase: 'failed', message: 'Could not check sign-in. Try again.' })
      })
    }
    const focus = () => read(true)
    read(compact)
    window.addEventListener('focus', focus)
    return () => { mounted = false; unsubscribe(); window.removeEventListener('focus', focus) }
  }, [api, hostId, compact])

  if (!api) return null
  const act = (operation: 'start' | 'cancel' | 'signOut') => {
    setProblem('')
    void api[operation](hostId).catch(() => setProblem('Could not update sign-in. Try again.'))
  }
  const submit = async () => {
    if (!code.trim() || submitting) return
    setProblem('')
    setSubmitting(true)
    try { await api.submitCode(hostId, code); setCode('') }
    catch { setProblem('That is not the code from the sign-in page.') }
    finally { setSubmitting(false) }
  }
  const button = compact ? 'ambio-inbox__turn-action' : 'ambio-settings__button'
  return <div className="ambio-agent-sign-in">
    <div className="ambio-agent-sign-in__row">
      {view.message && <span role="status">{view.message}</span>}
      {view.start && <button type="button" className={button} onClick={() => act('start')}>{view.start}</button>}
      {view.signOut && <button type="button" className={button} onClick={() => act('signOut')}>Sign out</button>}
      {view.cancel && <button type="button" className={button} onClick={() => act('cancel')}>Cancel</button>}
    </div>
    {view.url && <a className="ambio-agent-sign-in__link" href={view.url} target="_blank" rel="noreferrer">Open sign-in page</a>}
    {view.userCode && <div className="ambio-agent-sign-in__row">
      <code>{view.userCode}</code>
      <button type="button" className={button} onClick={() => {
        void window.ambio.copyText(view.userCode!).catch(() => setProblem('Could not copy the code.'))
      }}>Copy</button>
    </div>}
    {view.acceptsCode && <div className="ambio-agent-sign-in__row">
      <input type="text" aria-label="Sign-in code" autoComplete="off" spellCheck={false} maxLength={8192}
        placeholder="Paste the code" value={code} onChange={event => { setCode(event.target.value); setProblem('') }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void submit() }
        }} />
      <button type="button" className={button} disabled={submitting || !code.trim()} onClick={() => void submit()}>Continue</button>
    </div>}
    {problem && <span role="alert">{problem}</span>}
  </div>
}
