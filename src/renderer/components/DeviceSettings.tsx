import { useEffect, useMemo, useState, type ReactNode } from 'react'
import qrcode from 'qrcode-generator'
import { Select } from './ui/Select'
import { DisclosureSummary } from './ui/Chevron'
import type { EffectiveCapability } from '../../shared/remote/changes'
import { CAPABILITY_LIMITS } from '../../shared/remote/routes'
import { relayUrlProblem, type RemoteDeviceView, type RemotePairing, type RemoteStatus } from '../../shared/remote/settings'
import { isRelayRoute } from '../../shared/remote/protocol'
import { HOSTED_RELAY, SITE_ORIGIN, isHostedRelay } from '../../shared/remote/accounts'
import '../styles/deviceSettings.css'

/**
 * Settings, Devices (docs/REMOTE_AND_MOBILE_PLAN.md §8.1). Until a phone is
 * paired, a setup in three steps: sign in to the Ambio account, connect this
 * computer to Ambio's relay, pair the phone. Afterwards, how phones reach this
 * computer, the paired devices and the account. Tailscale and a relay of one's
 * own are under Other ways to connect.
 */

type Act = (work: () => Promise<RemoteStatus | void>) => Promise<void>
/** How phones reach this computer: Ambio's relay (the default), a relay of one's own, or Tailscale alone. */
type Mode = 'ambio' | 'custom' | 'tailscale'

const LIMITS = CAPABILITY_LIMITS
const limitLabel = (value: EffectiveCapability) => LIMITS.find(limit => limit.value === value)?.label ?? value

function when(at: number | undefined) {
  if (!at) return 'never'
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(at).toLocaleDateString()
}

const modeOf = (status: RemoteStatus): Mode => status.relay ? (isHostedRelay(status.relay.url) ? 'ambio' : 'custom') : status.enabled ? 'tailscale' : 'ambio'
const tailscaleAddresses = (status: RemoteStatus) => status.routes.filter(route => !isRelayRoute(route)).map(route => route.replace(/^ws:\/\//, ''))
/** Whether phones can reach this computer the way it is set up. */
const reachable = (status: RemoteStatus, mode: Mode) => status.listening && (mode === 'tailscale' ? tailscaleAddresses(status).length > 0 : status.relay?.state === 'online')

export function DeviceSettings() {
  const [status, setStatus] = useState<RemoteStatus>()
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!window.ambio?.remote) return
    let live = true
    const refresh = () => { void window.ambio.remote.status().then(next => { if (live) setStatus(next) }, failure => { if (live) setError(String(failure?.message ?? failure)) }) }
    refresh()
    void window.ambio.listRecentProjects().then(list => { if (live) setProjects(list.map(project => ({ id: project.id, name: project.name }))) })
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

  if (!window.ambio?.remote) return <p className="ambio-settings__text">Remote access is not available in this build.</p>
  if (!status) return <p className="ambio-settings__text">Loading.</p>

  const mode = modeOf(status)
  return (
    <div className="ambio-devices">
      {status.devices.length
        ? <Overview status={status} mode={mode} projects={projects} busy={busy} act={act} />
        : <Setup status={status} mode={mode} projects={projects} busy={busy} act={act} />}
      {error && <p className="ambio-devices__error" role="alert">{error}</p>}
      <OtherWays status={status} mode={mode} busy={busy} act={act} />
    </div>
  )
}

/* ---------- Setup: until a phone is paired ---------- */

interface PageProps { status: RemoteStatus; mode: Mode; projects: Array<{ id: string; name: string }>; busy: boolean; act: Act }

/** Turns remote access on, through Ambio's relay unless another way was chosen. */
const connect = (status: RemoteStatus, mode: Mode) => async () => {
  if (mode === 'ambio' && !status.relay) await window.ambio.remote.setRelay(HOSTED_RELAY)
  return window.ambio.remote.setEnabled(true)
}

function Setup({ status, mode, projects, busy, act }: PageProps) {
  const signedIn = status.account.signedIn
  const connected = reachable(status, mode)
  const steps: Array<{ key: string; title: string; done: boolean; summary: ReactNode; body: ReactNode }> = []

  if (mode === 'ambio') {
    steps.push({
      key: 'account', title: 'Sign in to Ambio', done: signedIn,
      summary: signedIn ? `Signed in${status.account.email ? ` as ${status.account.email}` : ''}.` : 'Use the same account as the Ambio app on your phone. It’s free.',
      body: <SignIn status={status} busy={busy} act={act} />,
    })
  }
  steps.push({
    key: 'connect',
    title: mode === 'tailscale' ? 'Turn on remote access' : 'Connect this computer',
    done: connected,
    summary: connected ? connectedText(status, mode) : mode === 'tailscale'
      ? 'Your phone reaches this computer directly over your Tailscale network.'
      : 'Your phone reaches this computer through the relay, on Wi-Fi or cellular. Everything is encrypted between your phone and this computer.',
    body: <Connect status={status} mode={mode} busy={busy} act={act} />,
  })
  steps.push({
    key: 'pair', title: 'Pair your phone', done: false,
    summary: 'Choose what the phone may use, then scan the code with the Ambio app.',
    body: <PairForm projects={projects} busy={busy} act={act} />,
  })

  const current = steps.findIndex(step => !step.done)
  return (
    <section className="ambio-devices__setup" aria-label="Set up remote access">
      <h3 className="ambio-devices__title">Use Ambio from your phone</h3>
      <p className="ambio-settings__text">Follow your agents, answer their questions and send new work from anywhere, while Ambio is open on this computer.</p>
      <ol className="ambio-devices__steps">
        {steps.map((step, index) => {
          const state = step.done ? 'done' : index === current ? 'current' : 'later'
          return (
            <li key={step.key} className="ambio-devices__step" data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="ambio-devices__marker" aria-hidden="true">{step.done ? <Check /> : index + 1}</span>
              <div className="ambio-devices__step-body">
                <strong>{step.title}</strong>
                <small>{step.summary}</small>
                {state === 'current' && <div className="ambio-devices__step-action">{step.body}</div>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Check() {
  return <svg viewBox="0 0 16 16" width="12" height="12"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

function connectedText(status: RemoteStatus, mode: Mode) {
  if (mode === 'tailscale') return `On, at ${tailscaleAddresses(status).join(' and ')} on Tailscale.`
  return mode === 'ambio' ? 'Connected to Ambio’s relay.' : 'Connected to your relay.'
}

function SignIn({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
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
        <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy} onClick={() => void act(() => window.ambio.remote.signIn())}>Sign in with your browser</button>
      </div>
      {account.problem && <small className="ambio-devices__problem">{account.problem}</small>}
    </>
  )
}

function Connect({ status, mode, busy, act }: { status: RemoteStatus; mode: Mode; busy: boolean; act: Act }) {
  const trouble = status.problem ?? (status.relay?.state === 'offline' ? status.relay.error ?? 'The relay could not be reached.' : undefined)
  const connecting = status.enabled && !trouble && (status.relay?.state === 'connecting' || !status.listening)
  return (
    <>
      <div className="ambio-devices__actions">
        <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy || connecting}
          onClick={() => void act(connect(status, mode))}>
          {connecting ? 'Connecting…' : trouble ? 'Try again' : mode === 'tailscale' ? 'Turn on' : 'Connect'}
        </button>
      </div>
      {trouble && <small className="ambio-devices__problem">{trouble}</small>}
    </>
  )
}

/* ---------- Pairing ---------- */

function PairForm({ projects, busy, act, onCancel }: { projects: Array<{ id: string; name: string }>; busy: boolean; act: Act; onCancel?: () => void }) {
  const [chosen, setChosen] = useState<string[]>([])
  const [limit, setLimit] = useState<EffectiveCapability>('edits')
  const [pairing, setPairing] = useState<RemotePairing>()
  useEffect(() => { setChosen(current => current.length ? current : projects.slice(0, 1).map(project => project.id)) }, [projects])

  if (pairing) return <PairingCode pairing={pairing} onDone={() => { setPairing(undefined); onCancel?.() }} onAgain={() => setPairing(undefined)} />
  return (
    <div className="ambio-devices__pair">
      <div className="ambio-devices__field">
        <strong id="pair-projects">Projects it can use</strong>
        {projects.length === 0
          ? <small>Open a project first, then pair.</small>
          : (
            <div className="ambio-devices__projects" role="group" aria-labelledby="pair-projects">
              {projects.map(project => (
                <label key={project.id}>
                  <input type="checkbox" checked={chosen.includes(project.id)}
                    onChange={event => setChosen(current => event.target.checked ? [...current, project.id] : current.filter(id => id !== project.id))} />
                  {project.name}
                </label>
              ))}
            </div>
          )}
      </div>
      <div className="ambio-devices__field">
        <strong>Most its agents may do</strong>
        <div className="ambio-devices__limit">
          <Select value={limit} label="Most its agents may do" options={LIMITS.map(item => ({ value: item.value, label: item.label }))} onChange={setLimit} />
          <small>{LIMITS.find(item => item.value === limit)?.detail}</small>
        </div>
      </div>
      <div className="ambio-devices__actions">
        <button type="button" className="ambio-settings__button ambio-devices__primary" disabled={busy || !chosen.length}
          onClick={() => void act(async () => { setPairing(await window.ambio.remote.pair(chosen, limit)) })}>
          Show pairing code
        </button>
        {onCancel && <button type="button" className="ambio-settings__button ambio-devices__quiet" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  )
}

function PairingCode({ pairing, onDone, onAgain }: { pairing: RemotePairing; onDone: () => void; onAgain: () => void }) {
  const svg = useMemo(() => {
    const code = qrcode(0, 'M')
    code.addData(pairing.url)
    code.make()
    return code.createSvgTag({ cellSize: 4, margin: 4, scalable: true })
  }, [pairing.url])
  const [left, setLeft] = useState(() => Math.max(0, pairing.expiresAt - Date.now()))
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, pairing.expiresAt - Date.now())), 1000)
    return () => clearInterval(timer)
  }, [pairing.expiresAt])
  const expired = left <= 0
  return (
    <div className="ambio-devices__pairing">
      {expired
        ? <div className="ambio-devices__qr ambio-devices__qr--expired">Expired</div>
        : <div className="ambio-devices__qr" role="img" aria-label="Pairing code: scan it with the Ambio app" dangerouslySetInnerHTML={{ __html: svg }} />}
      <div>
        <strong>{expired ? 'This code expired' : 'Scan with the Ambio app'}</strong>
        <small>
          {expired ? 'Codes last five minutes and work once.' : <>Open Ambio on your iPhone and scan this code. If it already has a computer, tap the computer, then Pair another computer. Expires in {Math.floor(left / 60_000)}:{String(Math.floor(left / 1000) % 60).padStart(2, '0')}.</>}
        </small>
        <div className="ambio-devices__actions">
          {expired && <button type="button" className="ambio-settings__button ambio-devices__primary" onClick={onAgain}>Make a new code</button>}
          <button type="button" className="ambio-settings__button ambio-devices__quiet" onClick={onDone}>{expired ? 'Close' : 'Done'}</button>
        </div>
      </div>
    </div>
  )
}

/* ---------- Overview: once a phone is paired ---------- */

function Overview({ status, mode, projects, busy, act }: PageProps) {
  const [pairing, setPairing] = useState(false)
  const names = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects])
  return (
    <>
      <StatusHeader status={status} mode={mode} busy={busy} act={act} />

      <section className="ambio-devices__section" aria-label="Paired devices">
        <div className="ambio-devices__section-head">
          <h3>Paired devices</h3>
          {!pairing && <button type="button" className="ambio-settings__button" disabled={busy || !status.listening} onClick={() => setPairing(true)}>Pair another phone</button>}
        </div>
        {pairing && <PairForm projects={projects} busy={busy} act={act} onCancel={() => setPairing(false)} />}
        {status.devices.map(device => (
          <DeviceRow key={device.id} device={device} projects={names} onRevoke={() => void act(() => window.ambio.remote.revoke(device.id))} />
        ))}
      </section>

      {mode === 'ambio' && status.relay && (
        <section className="ambio-devices__section" aria-label="Ambio account">
          <h3>Ambio account</h3>
          <Account status={status} busy={busy} act={act} />
        </section>
      )}

      {(window.ambio.platform === 'win32' || window.ambio.platform === 'darwin') && (
        <label className="ambio-settings__row ambio-settings__toggle">
          <div>
            <strong id="remote-keep-awake-label">Keep this computer awake</strong>
            <small id="remote-keep-awake-description">While it’s plugged in, so your phone can reach it. The display can still turn off.</small>
          </div>
          <input type="checkbox" role="switch" aria-labelledby="remote-keep-awake-label" aria-describedby="remote-keep-awake-description"
            disabled={!status.enabled || busy} checked={status.keepAwakeWhilePluggedIn}
            onChange={event => { const enabled = event.target.checked; void act(() => window.ambio.remote.setKeepAwakeWhilePluggedIn(enabled)) }} />
        </label>
      )}
    </>
  )
}

/** How phones reach this computer now, with the remote access switch and the next thing to do when something is wrong. */
function StatusHeader({ status, mode, busy, act }: { status: RemoteStatus; mode: Mode; busy: boolean; act: Act }) {
  const needsSignIn = mode === 'ambio' && !status.account.signedIn
  const trouble = status.problem ?? (status.relay?.state === 'offline' ? status.relay.error ?? 'The relay could not be reached.' : undefined)
  const ok = reachable(status, mode)
  const tone = !status.enabled ? 'off' : ok ? 'ok' : needsSignIn || trouble ? 'problem' : 'pending'
  const title = !status.enabled ? 'Remote access is off'
    : needsSignIn ? 'Sign in to use Ambio’s relay'
    : ok ? (mode === 'tailscale' ? 'Your phones can reach this computer on Tailscale' : 'Your phones can reach this computer anywhere')
    : trouble ? 'Your phones can’t reach this computer'
    : 'Connecting'
  const detail = !status.enabled ? 'Paired phones can’t connect until you turn it back on.'
    : needsSignIn ? 'This computer is signed out of your Ambio account.'
    : ok ? connectedText(status, mode)
    : trouble ?? (mode === 'tailscale' ? 'Starting remote access.' : 'Connecting to the relay.')
  return (
    <div className="ambio-devices__status" data-tone={tone}>
      <span className="ambio-devices__dot" aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
        {status.enabled && needsSignIn && <div className="ambio-devices__step-action"><SignIn status={status} busy={busy} act={act} /></div>}
      </div>
      <label className="ambio-settings__toggle ambio-devices__switch">
        <span className="ambio-devices__sr">Remote access</span>
        <input type="checkbox" role="switch" disabled={busy} checked={status.enabled}
          onChange={event => { const enabled = event.target.checked; void act(() => window.ambio.remote.setEnabled(enabled)) }} />
      </label>
    </div>
  )
}

function DeviceRow({ device, projects, onRevoke }: { device: RemoteDeviceView; projects: Map<string, string>; onRevoke: () => void }) {
  const names = device.grants.projects.map(id => projects.get(id) ?? 'A removed project')
  return (
    <div className="ambio-settings__row" aria-label={`Device ${device.name}`}>
      <div>
        <strong>{device.name}{device.connected ? <span className="ambio-devices__online">Connected</span> : null}</strong>
        <small>{names.join(', ')}</small>
        <small>Up to {limitLabel(device.grants.ceiling).toLowerCase()}. {device.grants.approve ? 'Can answer permission requests.' : 'Can’t answer permission requests.'} Last seen {when(device.lastSeenAt)}.</small>
      </div>
      <button type="button" className="ambio-settings__button ambio-settings__button--danger" onClick={onRevoke}>Remove</button>
    </div>
  )
}

const MB = 1024 * 1024
const size = (bytes: number) => bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`

/** The Ambio account, for Ambio's relay: plan, this month's use, Ambio Pro. */
function Account({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: Act }) {
  const { account } = status
  // The plan and usage are fetched again when Settings opens.
  useEffect(() => { if (account.signedIn) void window.ambio.remote.refreshAccount() }, [account.signedIn])
  if (!account.signedIn) return <SignIn status={status} busy={busy} act={act} />
  const resets = account.relay ? new Date(account.relay.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : ''
  const trialEnds = account.trialEnds ? new Date(account.trialEnds).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : ''
  // On the trial the plan is Pro, but Pro can still be bought.
  const subscribed = account.plan === 'pro' && !account.trialEnds
  const used = account.relay && account.plan !== 'pro' ? Math.min(1, account.relay.used / Math.max(1, account.relay.allowance)) : undefined
  return (
    <div className="ambio-devices__account">
      <div className="ambio-settings__row">
        <div>
          <strong>{account.email ?? 'Signed in'}</strong>
          <small>{trialEnds ? `Ambio Pro trial until ${trialEnds}, then Free.` : account.plan === 'pro' ? 'Ambio Pro.' : 'Free.'}</small>
        </div>
        <div className="ambio-devices__actions">
          {account.plan === 'pro' && account.billedBy === 'paddle' && (
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.managePro())}>Manage Ambio Pro</button>
          )}
          <button type="button" className="ambio-settings__button ambio-devices__quiet" disabled={busy} onClick={() => void act(() => window.ambio.remote.signOut())}>Sign out</button>
        </div>
      </div>
      {account.relay && used !== undefined && (
        <div className="ambio-devices__usage">
          <div className="ambio-devices__meter" role="meter" aria-label="Relay used this month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
            <span style={{ width: `${used * 100}%` }} data-full={!account.relay.allowed || undefined} />
          </div>
          <small>
            {account.relay.allowed
              ? `${size(account.relay.used)} of ${size(account.relay.allowance)} of relay used this month. Resets ${resets}.`
              : `This month’s free relay is used. It works again ${resets}, or now with Ambio Pro. At home and over Tailscale, everything still works.`}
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
      {account.problem && <small className="ambio-devices__problem">{account.problem}</small>}
    </div>
  )
}

/* ---------- Other ways to connect ---------- */

function OtherWays({ status, mode, busy, act }: { status: RemoteStatus; mode: Mode; busy: boolean; act: Act }) {
  const [draft, setDraft] = useState('')
  useEffect(() => { setDraft(mode === 'custom' ? status.relay?.url ?? '' : '') }, [mode, status.relay?.url])
  const problem = draft.trim() ? relayUrlProblem(draft.trim()) : undefined
  const addresses = tailscaleAddresses(status)
  return (
    <details className="ambio-devices__other" open={mode !== 'ambio' || undefined}>
      <DisclosureSummary>Other ways to connect</DisclosureSummary>
      <div className="ambio-settings__row">
        <div>
          <strong>Tailscale</strong>
          <small>
            Your phone reaches this computer directly, with no Ambio account, when both are signed in to the same Tailscale network.
            {addresses.length ? ` This computer is at ${addresses.join(' and ')}.` : status.listening ? ' Tailscale isn’t running on this computer.' : ''}
            {mode !== 'tailscale' && ' Paired phones also use it when they can.'}
          </small>
        </div>
        {mode === 'tailscale'
          ? <span className="ambio-devices__chosen">In use</span>
          : <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(async () => { await window.ambio.remote.setRelay(null); return window.ambio.remote.setEnabled(true) })}>Use Tailscale only</button>}
      </div>
      <div className="ambio-settings__row ambio-devices__own-relay">
        <div>
          <strong>Your own relay</strong>
          <small>Run Ambio’s relay on your own server. No Ambio account needed.</small>
          <form className="ambio-devices__relay-form" onSubmit={event => { event.preventDefault(); if (draft.trim() && !problem) void act(async () => { await window.ambio.remote.setRelay(draft.trim()); return window.ambio.remote.setEnabled(true) }) }}>
            <input className="ambio-inspector-input" type="url" aria-label="Relay address" placeholder="wss://relay.example.com" value={draft}
              disabled={busy} onChange={event => setDraft(event.target.value)} />
            <button type="submit" className="ambio-settings__button" disabled={busy || !draft.trim() || !!problem || (mode === 'custom' && draft.trim().replace(/\/+$/, '') === status.relay?.url)}>Use this relay</button>
          </form>
          {problem && <small className="ambio-devices__problem">{problem}</small>}
        </div>
      </div>
      {mode !== 'ambio' && (
        <div className="ambio-settings__row">
          <div>
            <strong>Ambio’s relay</strong>
            <small>Reach this computer from any network with a free Ambio account.</small>
          </div>
          <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(async () => { await window.ambio.remote.setRelay(HOSTED_RELAY); return window.ambio.remote.setEnabled(true) })}>Use Ambio’s relay</button>
        </div>
      )}
    </details>
  )
}
