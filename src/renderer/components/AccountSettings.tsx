import { useEffect, useState } from 'react'
import type { RemoteStatus } from '../../shared/remote/settings'
import '../styles/deviceSettings.css'

/**
 * Settings, Account: the Ambio account on this computer (DECISIONS
 * 2026-12-12). Signing in or creating one, the plan and this month's relay
 * use, Ambio Pro, the sign-in methods, signing out and deleting the account.
 * Ambio itself needs no account; only hosted services like the relay do.
 */

type Act = (work: () => Promise<RemoteStatus | void>) => Promise<void>

const METHODS: Record<string, string> = { apple: 'Apple', google: 'Google', github: 'GitHub', 'email-otp': 'Email', passkey: 'Passkey' }
const MB = 1024 * 1024
const size = (bytes: number) => bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })

export function AccountSettings({ onOpenDevices }: { onOpenDevices?: () => void }) {
  const [status, setStatus] = useState<RemoteStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!window.ambio?.remote) return
    let live = true
    const refresh = () => { void window.ambio.remote.status().then(next => { if (live) setStatus(next) }, failure => { if (live) setError(String(failure?.message ?? failure)) }) }
    refresh()
    // The plan and usage are fetched again each time Account opens.
    void window.ambio.remote.refreshAccount().then(next => { if (live) setStatus(next) }, () => {})
    const off = window.ambio.remote.onChanged(refresh)
    return () => { live = false; off() }
  }, [])

  const act: Act = async work => {
    setBusy(true)
    setError('')
    try {
      const next = await work()
      if (next) setStatus(next)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(failure))
    } finally {
      setBusy(false)
    }
  }

  if (!window.ambio?.remote) return <p className="ambio-settings__text">Accounts are not available in this build.</p>
  if (!status) return <p className="ambio-settings__text">Loading.</p>
  const { account } = status

  return (
    <div className="ambio-account">
      {!account.signedIn ? (
        <section className="ambio-settings__card ambio-account__welcome" aria-label="Sign in">
          <h3>Sign in to Ambio</h3>
          <p>New here? Signing in creates your free account.</p>
          <SignIn status={status} busy={busy} act={act} />
        </section>
      ) : (
        <>
          <section className="ambio-settings__card ambio-account__profile" aria-label="Your account">
            <span className="ambio-account__avatar" aria-hidden="true">{initial(account)}</span>
            <div className="ambio-account__who">
              <strong>{account.name || account.email || 'Ambio account'}</strong>
              {account.name && account.email && <span>{account.email}</span>}
              {!!account.signIns?.length && (
                <ul className="ambio-account__methods" aria-label="Ways to sign in">
                  {account.signIns.map(method => <li key={method}>{METHODS[method] ?? method}</li>)}
                  {account.canAdd?.map(provider => (
                    <li key={provider} className="ambio-account__add">
                      <button type="button" disabled={busy} aria-label={`Add ${METHODS[provider] ?? provider} sign-in`}
                        onClick={() => void act(() => window.ambio.remote.addSignIn(provider as 'apple' | 'google' | 'github'))}>+ {METHODS[provider] ?? provider}</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <Plan status={status} busy={busy} act={act} />

          <div className="ambio-settings__row">
            <div><strong>Sign out</strong><small>Your projects and maps stay on this computer.</small></div>
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signOut())}>Sign out</button>
          </div>
          <DeleteAccount status={status} busy={busy} act={act} />
        </>
      )}
      {(error || (account.signedIn && account.problem)) && <p className="ambio-devices__error" role="alert">{error || account.problem}</p>}
    </div>
  )
}

const initial = (account: RemoteStatus['account']) => (account.name || account.email || 'A').trim().charAt(0).toUpperCase()

/** The account at the bottom of Settings' sections: who is signed in, or Sign in. */
export function AccountNavButton({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const [account, setAccount] = useState<RemoteStatus['account']>()
  useEffect(() => {
    if (!window.ambio?.remote) return
    let live = true
    const refresh = () => { void window.ambio.remote.status().then(next => { if (live) setAccount(next.account) }, () => {}) }
    refresh()
    const off = window.ambio.remote.onChanged(refresh)
    return () => { live = false; off() }
  }, [])
  if (!window.ambio?.remote) return null
  const signedIn = !!account?.signedIn
  return (
    <button type="button" className="ambio-account__nav" aria-current={active ? 'page' : undefined} data-active={active || undefined} onClick={onOpen}
      aria-label={signedIn ? `Account, ${account?.email ?? 'signed in'}` : 'Account, sign in'}>
      <span className="ambio-account__avatar ambio-account__avatar--small" aria-hidden="true">{signedIn && account ? initial(account) : '?'}</span>
      <span className="ambio-account__nav-text">
        <strong>{signedIn ? (account?.name || account?.email || 'Account') : 'Sign in'}</strong>
        <small>{signedIn ? (account?.plan === 'pro' ? 'Ambio Pro' : 'Free') : 'Ambio account'}</small>
      </span>
    </button>
  )
}

/** Signing in through the browser, or the code to check while it is open. Devices uses it too. */
export function SignIn({ status, busy, act, label = 'Continue in your browser' }: { status: RemoteStatus; busy: boolean; act: Act; label?: string }) {
  const { account } = status
  if (account.pending) {
    return (
      <>
        <p className="ambio-settings__text">Finish in your browser. Check it shows <strong className="ambio-devices__code">{account.pending.userCode}</strong>.</p>
        <div className="ambio-devices__actions">
          <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signIn())}>Open the browser again</button>
          <button type="button" className="ambio-settings__button ambio-devices__quiet" disabled={busy} onClick={() => void act(async () => window.ambio.remote.cancelSignIn())}>Cancel</button>
        </div>
        {account.problem && <small className="ambio-devices__problem">{account.problem}</small>}
      </>
    )
  }
  return (
    <>
      <div className="ambio-devices__actions">
        <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy} onClick={() => void act(() => window.ambio.remote.signIn())}>{label}</button>
      </div>
      {account.problem && <small className="ambio-devices__problem">{account.problem}</small>}
    </>
  )
}

/** The plan, this month's relay use, and getting or managing Ambio Pro. */
function Plan({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
  const { account } = status
  // On the trial the plan is Pro, but Pro can still be bought.
  const subscribed = account.plan === 'pro' && !account.trialEnds
  const pro = account.plan === 'pro'
  const used = account.relay ? Math.min(1, account.relay.used / Math.max(1, account.relay.allowance)) : undefined
  const plan = account.trialEnds ? 'Ambio Pro trial' : account.plan === 'pro' ? 'Ambio Pro' : 'Free'
  const note = account.trialEnds ? `Until ${day(account.trialEnds)}`
    : account.plan === 'pro' ? (account.billedBy === 'apple' ? 'Billed by the App Store' : account.billedBy === 'paddle' ? 'Billed by Paddle' : '')
    : ''
  return (
    <section className="ambio-settings__card ambio-account__plan" aria-label="Plan">
      <div className="ambio-account__plan-head">
        <div>
          <span className="ambio-account__label">Plan</span>
          <strong>{plan}</strong>
          {note && <small>{note}</small>}
        </div>
        {account.plan === 'pro' && account.billedBy === 'paddle' && !account.trialEnds && (
          <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.managePro())}>Manage</button>
        )}
        {account.plan === 'pro' && account.billedBy === 'apple' && !account.trialEnds && <small>Manage it in your iPhone’s Settings</small>}
      </div>
      {account.relay && used !== undefined && account.relay.reason !== 'blocked' && (
        <div className="ambio-devices__usage">
          {/* Pro has no allowance to measure against, only a fair-use ceiling, so it shows the amount alone. */}
          {(!pro || !account.relay.allowed) && (
            <div className="ambio-devices__meter" role="meter" aria-label="Relay used this month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
              <span style={{ width: `${used * 100}%` }} data-full={!account.relay.allowed || undefined} />
            </div>
          )}
          <small>
            {!account.relay.allowed
              ? pro ? `Relay paused until ${day(account.relay.resetsAt)} after unusually heavy use. Home Wi-Fi and Tailscale still work.`
                : account.relay.reason === 'allowance' ? `Relay used up. What is running finishes on your phone, then the relay pauses until ${day(account.relay.resetsAt)}.`
                : `Relay stopped until ${day(account.relay.resetsAt)}. Home Wi-Fi and Tailscale still work.`
              : pro ? `${size(account.relay.used)} relay used this month`
                : `${size(account.relay.used)} of ${size(account.relay.allowance)} relay this month, resets ${day(account.relay.resetsAt)}`}
          </small>
        </div>
      )}
      {account.relay?.reason === 'blocked' && <small className="ambio-devices__problem">This account can’t use the relay.</small>}
      {!subscribed && (account.canBuy ? (
        <div className="ambio-account__upgrade">
          <div>
            <strong>Ambio Pro</strong>
            <small>Unlimited relay on all your devices.</small>
          </div>
          <div className="ambio-devices__actions">
            <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('yearly'))}>$35.99 a year</button>
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('monthly'))}>$3.99 a month</button>
          </div>
        </div>
      ) : <small>Get Ambio Pro in the iPhone app.</small>)}
    </section>
  )
}

/** Deleting the account, after saying what goes and what stays. */
function DeleteAccount({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
  const [confirming, setConfirming] = useState(false)
  const billedBy = status.account.plan === 'pro' && !status.account.trialEnds ? status.account.billedBy : undefined
  if (!confirming) {
    return (
      <div className="ambio-settings__row">
        <div><strong>Delete account</strong><small>Erases your sign-ins, plan and relay use for good.</small></div>
        <button type="button" className="ambio-settings__button ambio-settings__button--danger" disabled={busy} onClick={() => setConfirming(true)}>Delete…</button>
      </div>
    )
  }
  return (
    <div className="ambio-account__confirm" role="group" aria-label="Delete your Ambio account">
      <strong>Delete your account for good?</strong>
      <small>
        Your sign-ins, plan and relay use are erased. Projects on this computer stay.
        {billedBy === 'apple' ? ' Cancel Ambio Pro in your iPhone’s Settings first.' : billedBy === 'paddle' ? ' Ambio Pro is cancelled now.' : ''}
      </small>
      <div className="ambio-devices__actions">
        <button type="button" className="ambio-settings__button ambio-settings__button--danger" disabled={busy}
          onClick={() => void act(async () => { const next = await window.ambio.remote.deleteAccount(); setConfirming(false); return next })}>Delete account</button>
        <button type="button" className="ambio-settings__button ambio-devices__quiet" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div>
  )
}
