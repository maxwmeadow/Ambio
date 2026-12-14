import { useEffect, useMemo, useState } from 'react'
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
 * Settings, Devices (docs/REMOTE_AND_MOBILE_PLAN.md §8.1): turn remote access
 * on, pair a phone by QR code with the projects it may use and the most an
 * agent it starts may do, and see or remove paired devices. Remote access
 * listens on Tailscale only.
 */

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

function PairingCode({ pairing, onDone }: { pairing: RemotePairing; onDone: () => void }) {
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
        ? <p className="ambio-settings__text">This code expired. Make a new one to pair.</p>
        : <div className="ambio-devices__qr" role="img" aria-label="Pairing code: scan it with the Ambio app" dangerouslySetInnerHTML={{ __html: svg }} />}
      <div>
        <strong>Scan with the Ambio app</strong>
        <small>
          {expired ? 'Codes last five minutes and work once.' : `Works once. Expires in ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}.`}
          {' '}The phone must be signed in to the same Tailscale network as this computer.
        </small>
        <button type="button" className="ambio-settings__button" onClick={onDone}>{expired ? 'Close' : 'Done'}</button>
      </div>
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
        <small>Limit: {limitLabel(device.grants.ceiling)}. {device.grants.approve ? 'Can answer permission requests.' : 'Cannot answer permission requests.'} Last seen {when(device.lastSeenAt)}.</small>
      </div>
      <button type="button" className="ambio-settings__button ambio-settings__button--danger" onClick={onRevoke}>Remove</button>
    </div>
  )
}

export function DeviceSettings() {
  const [status, setStatus] = useState<RemoteStatus>()
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [limit, setLimit] = useState<EffectiveCapability>('edits')
  const [pairing, setPairing] = useState<RemotePairing>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!window.ambio?.remote) return
    let live = true
    const refresh = () => { void window.ambio.remote.status().then(next => { if (live) setStatus(next) }, failure => { if (live) setError(String(failure?.message ?? failure)) }) }
    refresh()
    void window.ambio.listRecentProjects().then(list => {
      if (!live) return
      setProjects(list.map(project => ({ id: project.id, name: project.name })))
      setChosen(current => current.length ? current : list.slice(0, 1).map(project => project.id))
    })
    const off = window.ambio.remote.onChanged(refresh)
    return () => { live = false; off() }
  }, [])

  const names = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects])

  const act = async (work: () => Promise<RemoteStatus | void>) => {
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

  return (
    <div className="ambio-devices">
      <p className="ambio-settings__text">
        Follow and steer agents from your phone while Ambio is open. Pair each device over Tailscale and choose which
        projects it can use and what its agents can do.
      </p>
      <label className="ambio-settings__row ambio-settings__toggle">
        <div>
          <strong>Remote access</strong>
          <small>
            {!status ? 'Loading.'
              : status.problem ? status.problem
              : status.listening ? listeningText(status)
              : 'Off. Paired devices cannot connect.'}
          </small>
        </div>
        <input type="checkbox" role="switch" disabled={!status || busy} checked={!!status?.enabled}
          onChange={event => { const enabled = event.target.checked; setPairing(undefined); void act(() => window.ambio.remote.setEnabled(enabled)) }} />
      </label>

      {(window.ambio.platform === 'win32' || window.ambio.platform === 'darwin') && (
        <label className="ambio-settings__row ambio-settings__toggle">
          <div>
            <strong id="remote-keep-awake-label">Keep this computer awake</strong>
            <small id="remote-keep-awake-description">Prevents idle sleep while this computer is plugged in and available for remote access. The display can still turn off.</small>
          </div>
          <input type="checkbox" role="switch" aria-labelledby="remote-keep-awake-label" aria-describedby="remote-keep-awake-description"
            disabled={!status?.enabled || busy} checked={!!status?.keepAwakeWhilePluggedIn}
            onChange={event => {
              const enabled = event.target.checked
              void act(() => window.ambio.remote.setKeepAwakeWhilePluggedIn(enabled))
            }} />
        </label>
      )}

      <RelaySetting status={status} busy={busy} act={act} />

      {status?.listening && !pairing && (
        <fieldset className="ambio-devices__pair" disabled={busy}>
          <legend>Pair a device</legend>
          <div className="ambio-devices__projects" role="group" aria-label="Projects the device may use">
            {projects.length === 0 && <small>Open a project first.</small>}
            {projects.map(project => (
              <label key={project.id}>
                <input type="checkbox" checked={chosen.includes(project.id)}
                  onChange={event => setChosen(current => event.target.checked ? [...current, project.id] : current.filter(id => id !== project.id))} />
                {project.name}
              </label>
            ))}
          </div>
          <div className="ambio-settings__row">
            <div>
              <strong>Most an agent it starts may do</strong>
              <small>{LIMITS.find(item => item.value === limit)?.detail}</small>
            </div>
            <Select value={limit} label="Most an agent it starts may do" options={LIMITS.map(item => ({ value: item.value, label: item.label }))} onChange={setLimit} />
          </div>
          <button type="button" className="ambio-settings__button" disabled={!chosen.length}
            onClick={() => void act(async () => { setPairing(await window.ambio.remote.pair(chosen, limit)) })}>
            Show pairing code
          </button>
        </fieldset>
      )}

      {pairing && <PairingCode pairing={pairing} onDone={() => setPairing(undefined)} />}

      {error && <p className="ambio-devices__error" role="alert">{error}</p>}

      {!!status?.devices.length && (
        <section aria-label="Paired devices">
          <h3>Paired devices</h3>
          {status.devices.map(device => (
            <DeviceRow key={device.id} device={device} projects={names}
              onRevoke={() => void act(() => window.ambio.remote.revoke(device.id))} />
          ))}
        </section>
      )}
    </div>
  )
}

function listeningText(status: RemoteStatus): string {
  const direct = status.routes.filter(route => !isRelayRoute(route)).map(route => route.replace(/^ws:\/\//, ''))
  const parts = [
    direct.length ? `listening on Tailscale at ${direct.join(' and ')}` : '',
    status.relay ? (status.relay.state === 'online' ? 'reachable through the relay' : status.relay.state === 'connecting' ? 'connecting to the relay' : `the relay is unreachable${status.relay.error ? ` (${status.relay.error})` : ''}`) : '',
  ].filter(Boolean)
  return `On, ${parts.join(', and ')}.`
}

/** Where phones reach this computer without Tailscale: a relay it links out to. */
function RelaySetting({ status, busy, act }: { status: RemoteStatus | undefined; busy: boolean; act: (work: () => Promise<RemoteStatus | void>) => Promise<void> }) {
  const [draft, setDraft] = useState('')
  useEffect(() => { setDraft(status?.relay?.url ?? '') }, [status?.relay?.url])
  const problem = draft.trim() ? relayUrlProblem(draft.trim()) : undefined
  const changed = draft.trim().replace(/\/+$/, '') !== (status?.relay?.url ?? '')
  return (
    <details className="ambio-devices__relay" open={!!status?.relay}>
      <DisclosureSummary>Reach this computer without Tailscale</DisclosureSummary>
      <p className="ambio-settings__text">
        Phones connect through a relay on Wi-Fi or cellular. Sessions are encrypted end to end between the phone and this
        computer, so the relay cannot read them. Phones paired before you set a relay learn it the next time they connect.
        Ambio's relay needs this computer and the phone signed in to the same Ambio account; your own relay needs none.
      </p>
      {!status?.relay && (
        <button type="button" className="ambio-settings__button" disabled={!status || busy} onClick={() => void act(() => window.ambio.remote.setRelay(HOSTED_RELAY))}>Use Ambio's relay</button>
      )}
      <form className="ambio-devices__relay-form" onSubmit={event => { event.preventDefault(); if (!problem && changed) void act(() => window.ambio.remote.setRelay(draft.trim() || null)) }}>
        <input className="ambio-inspector-input" type="url" aria-label="Relay address" placeholder="wss://relay.example.com" value={draft}
          disabled={!status || busy} onChange={event => setDraft(event.target.value)} />
        <button type="submit" className="ambio-settings__button" disabled={!status || busy || !!problem || !changed}>{draft.trim() ? 'Use relay' : 'Remove relay'}</button>
      </form>
      {problem && <small className="ambio-devices__relay-problem">{problem}</small>}
      {status?.relay && isHostedRelay(status.relay.url) && <AccountSetting status={status} busy={busy} act={act} />}
    </details>
  )
}

const MB = 1024 * 1024
const size = (bytes: number) => bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`

/** The Ambio account, for Ambio's hosted relay: signs in through the browser. */
function AccountSetting({ status, busy, act }: { status: RemoteStatus; busy: boolean; act: (work: () => Promise<RemoteStatus | void>) => Promise<void> }) {
  const { account } = status
  // The plan and usage are fetched again when Settings opens.
  useEffect(() => { if (account.signedIn) void window.ambio.remote.refreshAccount() }, [account.signedIn])
  const resets = account.relay ? new Date(account.relay.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : ''
  const trialEnds = account.trialEnds ? new Date(account.trialEnds).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : ''
  // On the trial the plan is Pro, but Pro can still be bought.
  const subscribed = account.plan === 'pro' && !account.trialEnds
  return (
    <div className="ambio-devices__account">
      {account.pending ? (
        <>
          <p className="ambio-settings__text">
            Finish signing in in your browser, and check it shows this code: <strong className="ambio-devices__account-code">{account.pending.userCode}</strong>
          </p>
          <div className="ambio-devices__account-actions">
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signIn())}>Open the browser again</button>
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(async () => window.ambio.remote.cancelSignIn())}>Cancel</button>
          </div>
        </>
      ) : !account.signedIn ? (
        <>
          <p className="ambio-settings__text">Sign in to your Ambio account, the same one as on your phone.</p>
          <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signIn())}>Sign in</button>
        </>
      ) : (
        <>
          <p className="ambio-settings__text">
            Signed in{account.email ? ` as ${account.email}` : ''}, {trialEnds ? `Ambio Pro trial until ${trialEnds}, then Free.` : account.plan === 'pro' ? 'Ambio Pro.' : 'Free.'}
            {account.relay && account.plan !== 'pro' && (account.relay.allowed
              ? ` ${size(account.relay.used)} of ${size(account.relay.allowance)} of relay used this month; resets ${resets}.`
              : ` This month's free relay allowance is used. The relay works again ${resets}, or with Ambio Pro. At home and over Tailscale, everything still works.`)}
            {account.relay?.reason === 'blocked' && ' This account cannot use the relay.'}
          </p>
          {!subscribed && (account.canBuy ? (
            <>
              <p className="ambio-settings__text">
                Ambio Pro: the relay without a monthly allowance, on every computer and phone signed in to this account. $3.99 a month or $35.99 a year,
                renewing until you cancel. Sold by Paddle under Ambio's <a href={`${SITE_ORIGIN}/terms`} target="_blank" rel="noreferrer">terms</a> and <a href={`${SITE_ORIGIN}/privacy`} target="_blank" rel="noreferrer">privacy policy</a>.
              </p>
              <div className="ambio-devices__account-actions">
                <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('monthly'))}>Get Pro monthly</button>
                <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.buyPro('yearly'))}>Get Pro yearly</button>
              </div>
            </>
          ) : <p className="ambio-settings__text">Get Ambio Pro in the iPhone app, in Ambio account.</p>)}
          <div className="ambio-devices__account-actions">
            {account.plan === 'pro' && account.billedBy === 'paddle' && (
              <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.managePro())}>Manage Ambio Pro</button>
            )}
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.refreshAccount())}>Refresh</button>
            <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => void act(() => window.ambio.remote.signOut())}>Sign out</button>
          </div>
        </>
      )}
      {account.problem && <small className="ambio-devices__relay-problem">{account.problem}</small>}
    </div>
  )
}
