import { useEffect, useState } from 'react'
import type { RemoteStatus } from '../../shared/remote/settings'
import { SITE_ORIGIN } from '../../shared/remote/accounts'
import '../styles/deviceSettings.css'

/**
 * Settings, Account: the Ambio account on this computer (DECISIONS
 * 2026-12-12). Signing in or creating one, the plan and this month's relay
 * use, Ambio Pro, the sign-in methods, signing out and deleting the account.
 * Ambio itself needs no account; only hosted services like the relay do.
 */

type Act = (work: () => Promise<RemoteStatus | void>) => Promise<void>

const METHODS: Record<string, string> = { apple: 'Apple', google: 'Google', github: 'GitHub', 'email-otp': 'Email code', passkey: 'Passkey' }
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
    <div className="ambio-devices ambio-account">
      {!account.signedIn ? (
        <section className="ambio-devices__section" aria-label="Sign in">
          <h3>Sign in or create an account</h3>
          <p className="ambio-settings__text">
            Ambio works on this computer without an account. A free Ambio account lets your phone reach this computer
            through Ambio’s relay, on any network, and holds Ambio Pro if you get it. Sign in with Apple, Google, GitHub
            or your email; if you don’t have an account yet, it’s made as you sign in.
          </p>
          <SignIn status={status} busy={busy} act={act} />
        </section>
      ) : (
        <>
          <section className="ambio-devices__section" aria-label="Your account">
            <h3>Your account</h3>
            <div className="ambio-settings__row">
              <div>
                <strong>{account.name || account.email || 'Signed in'}</strong>
                <small>{account.name && account.email ? `${account.email}. ` : ''}Signed in on this computer.</small>
              </div>
            </div>
            {!!account.signIns?.length && (
              <div className="ambio-settings__row">
                <div>
                  <strong>Ways to sign in</strong>
                  <small>{account.signIns.map(method => METHODS[method] ?? method).join(', ')}. Any of these signs in to this same account.</small>
                </div>
              </div>
            )}
          </section>

          <section className="ambio-devices__section" aria-label="Plan">
            <h3>Plan</h3>
            <Plan status={status} busy={busy} act={act} />
          </section>

          <section className="ambio-devices__section" aria-label="Signing out">
            <h3>This computer</h3>
            <div className="ambio-settings__row">
              <div>
                <strong>Sign out</strong>
                <small>
                  Phones can’t reach this computer through Ambio’s relay until you sign in again. At home and over Tailscale they still can.
                  {onOpenDevices && <> Paired phones are in <button type="button" className="ambio-account__link" onClick={onOpenDevices}>Devices</button>.</>}
                </small>
              </div>
              <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signOut())}>Sign out</button>
            </div>
            <DeleteAccount status={status} busy={busy} act={act} />
          </section>
        </>
      )}
      {(error || (account.signedIn && account.problem)) && <p className="ambio-devices__error" role="alert">{error || account.problem}</p>}
      <p className="ambio-settings__text ambio-account__legal">
        <a href={`${SITE_ORIGIN}/privacy`} target="_blank" rel="noreferrer">Privacy policy</a>
        <a href={`${SITE_ORIGIN}/terms`} target="_blank" rel="noreferrer">Terms of use</a>
        <a href={`${SITE_ORIGIN}/support`} target="_blank" rel="noreferrer">Support</a>
      </p>
    </div>
  )
}

/** Signing in through the browser, or the code to check while it is open. Devices uses it too. */
export function SignIn({ status, busy, act, label = 'Sign in or create an account' }: { status: RemoteStatus; busy: boolean; act: Act; label?: string }) {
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

/** The plan, this month's relay use, and buying or managing Ambio Pro. */
function Plan({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
  const { account } = status
  // On the trial the plan is Pro, but Pro can still be bought.
  const subscribed = account.plan === 'pro' && !account.trialEnds
  const used = account.relay && account.plan !== 'pro' ? Math.min(1, account.relay.used / Math.max(1, account.relay.allowance)) : undefined
  const plan = account.trialEnds ? `Ambio Pro trial, until ${day(account.trialEnds)}` : account.plan === 'pro' ? 'Ambio Pro' : 'Free'
  const detail = account.trialEnds ? 'The relay without a monthly limit. Afterwards the account moves to Free unless you get Ambio Pro.'
    : account.plan === 'pro' ? (account.billedBy === 'apple' ? 'Billed through the App Store. Change or cancel it in your iPhone’s Settings, under your name, Subscriptions.'
      : account.billedBy === 'paddle' ? 'Billed through Paddle.' : 'The relay without a monthly limit.')
    : 'Everything on this computer, plus a monthly allowance of Ambio’s relay.'
  return (
    <div className="ambio-devices__account">
      <div className="ambio-settings__row">
        <div>
          <strong>{plan}</strong>
          <small>{detail}</small>
        </div>
        {account.plan === 'pro' && account.billedBy === 'paddle' && (
          <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.managePro())}>Manage Ambio Pro</button>
        )}
      </div>
      {account.relay && used !== undefined && (
        <div className="ambio-devices__usage">
          <div className="ambio-devices__meter" role="meter" aria-label="Relay used this month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
            <span style={{ width: `${used * 100}%` }} data-full={!account.relay.allowed || undefined} />
          </div>
          <small>
            {account.relay.allowed
              ? `${size(account.relay.used)} of ${size(account.relay.allowance)} of relay used this month. Resets ${day(account.relay.resetsAt)}.`
              : `This month’s free relay is used. It works again ${day(account.relay.resetsAt)}, or now with Ambio Pro. At home and over Tailscale, everything still works.`}
          </small>
        </div>
      )}
      {account.relay?.reason === 'blocked' && <small className="ambio-devices__problem">This account can’t use the relay.</small>}
      {!subscribed && (account.canBuy ? (
        <div className="ambio-devices__pro">
          <div>
            <strong>Ambio Pro</strong>
            <small>
              The relay without a monthly limit, on every computer and phone on this account. $3.99 a month or $35.99 a year, renewing until you cancel.
              Sold by Paddle under Ambio’s <a href={`${SITE_ORIGIN}/terms`} target="_blank" rel="noreferrer">terms</a> and <a href={`${SITE_ORIGIN}/privacy`} target="_blank" rel="noreferrer">privacy policy</a>.
            </small>
          </div>
          <div className="ambio-devices__actions">
            <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('yearly'))}>$35.99 a year</button>
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('monthly'))}>$3.99 a month</button>
          </div>
        </div>
      ) : <small className="ambio-devices__note">Get Ambio Pro in the iPhone app, under Ambio account.</small>)}
    </div>
  )
}

/** Deleting the account, after saying what goes and what stays. */
function DeleteAccount({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
  const [confirming, setConfirming] = useState(false)
  const billedBy = status.account.plan === 'pro' && !status.account.trialEnds ? status.account.billedBy : undefined
  if (!confirming) {
    return (
      <div className="ambio-settings__row">
        <div>
          <strong>Delete account</strong>
          <small>Removes your Ambio account from Ambio’s servers. Ambio on this computer keeps working without it.</small>
        </div>
        <button type="button" className="ambio-settings__button ambio-settings__button--danger" disabled={busy} onClick={() => setConfirming(true)}>Delete account</button>
      </div>
    )
  }
  return (
    <div className="ambio-account__confirm" role="group" aria-label="Delete your Ambio account">
      <strong>Delete your Ambio account?</strong>
      <small>
        This deletes {status.account.email ?? 'the account'}, its sign-ins, plan and relay use for good, on every computer and phone.
        Your projects, maps and chats stay on this computer.
        {billedBy === 'apple' ? ' Cancel Ambio Pro in your iPhone’s Settings first: the App Store keeps billing until you do.'
          : billedBy === 'paddle' ? ' Cancel Ambio Pro first, under Manage Ambio Pro: Paddle keeps billing until you do.' : ''}
      </small>
      <div className="ambio-devices__actions">
        <button type="button" className="ambio-settings__button ambio-settings__button--danger" disabled={busy}
          onClick={() => void act(async () => { const next = await window.ambio.remote.deleteAccount(); setConfirming(false); return next })}>Delete for good</button>
        <button type="button" className="ambio-settings__button ambio-devices__quiet" disabled={busy} onClick={() => setConfirming(false)}>Keep my account</button>
      </div>
    </div>
  )
}
