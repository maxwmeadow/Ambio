import { useEffect, useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { Select } from './ui/Select'
import type { EffectiveCapability } from '../../shared/remote/changes'
import type { RemoteDeviceView, RemotePairing, RemoteStatus } from '../../shared/remote/settings'
import '../styles/deviceSettings.css'

/**
 * Settings, Devices (docs/REMOTE_AND_MOBILE_PLAN.md §8.1): turn remote access
 * on, pair a phone by QR code with the projects it may use and the most an
 * agent it starts may do, and see or remove paired devices. Remote access
 * listens on Tailscale only.
 */

const LIMITS: Array<{ value: EffectiveCapability; label: string; detail: string }> = [
  { value: 'read-only', label: 'Read only', detail: 'Agents started from the phone read and answer, and change nothing.' },
  { value: 'edits', label: 'Edit files', detail: 'Agents may edit files in the project, and ask before running commands.' },
  { value: 'commands', label: 'Edit and run commands', detail: 'Agents may edit files and run commands without asking.' },
  { value: 'full', label: 'Full access', detail: 'Agents may do anything they could at this computer.' },
]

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
        Follow and steer agents from your phone. Remote access works over Tailscale only: nothing is open to the internet,
        and every device is paired here and limited to the projects and access you choose.
      </p>
      <label className="ambio-settings__row ambio-settings__toggle">
        <div>
          <strong>Remote access</strong>
          <small>
            {!status ? 'Loading.'
              : status.problem ? status.problem
              : status.listening ? `On. Listening on Tailscale at ${status.routes.map(route => route.replace(/^ws:\/\//, '')).join(' and ')}.`
              : 'Off. Paired devices cannot connect.'}
          </small>
        </div>
        <input type="checkbox" role="switch" disabled={!status || busy} checked={!!status?.enabled}
          onChange={event => { const enabled = event.target.checked; setPairing(undefined); void act(() => window.ambio.remote.setEnabled(enabled)) }} />
      </label>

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
