import { useEffect, useId, useState, type ReactNode } from 'react'
import type { AgentHostInfo, ConnectionTestResult } from '../../../electron/preload'
import { AGENT_ACCESS, APP_CLIENTS, CLI_CLIENTS, agentAccessDescriptions, agentName, type AgentAccess, type DeliveryHost } from '../../shared/agentDelivery'
import type { AppSettings } from '../../shared/appSettings'
import { versionText, type AgentVersion } from '../../shared/agentVersions'
import { useAgentStatus, type AgentStatus } from '../store/agentStatus'
import { updateAgent } from '../store/agentVersions'
import { rememberDeliveryHost } from '../projectLocalState'
import { appPresentation } from './agentConnectionsModel'
import { AgentCard, AgentPill, AgentPills, AgentProblem, AgentRow, Spinner } from './AgentCards'
import { rememberAccess, useRememberedAccess } from './AgentAccess'
import { AgentSignInDetails } from './AgentSignIn'
import { signInControls, signInPlanText } from './agentSignInModel'
import { useRunAgent, type AgentProject } from './runAgent'
import { SettingsHead } from './SettingsPage'
import { DisclosureSummary } from './ui/Chevron'
import { Select } from './ui/Select'
import '../styles/agentConnections.css'

const KINDS = [
  { id: 'run', label: 'Ambio runs it' },
  { id: 'apps', label: 'In another app' },
] as const
type Kind = (typeof KINDS)[number]['id']

/** The two ways to use an agent, the same in Settings and in setup. */
export function AgentKinds({ kinds, value, onChange, label }: { kinds: ReadonlyArray<{ id: Kind; label: string }>; value: Kind; onChange: (kind: Kind) => void; label: string }) {
  return <div className="ambio-agent-kinds" role="group" aria-label={label}>
    {kinds.map(kind => <button key={kind.id} type="button" aria-pressed={value === kind.id} onClick={() => onChange(kind.id)}>{kind.label}</button>)}
  </div>
}

/**
 * Settings → Agents. An agent Ambio runs is colored by whether it can take a
 * message now; using Ambio in the person's own sessions of it is a switch of
 * its own (DECISIONS 2026-12-24). An agent in another app is colored by
 * whether that app has Ambio. It works with or without a project open.
 */
export function AgentConnections({ project, onSetUp, initialClient, settings, onSettings }: {
  project?: AgentProject
  onSetUp: () => void
  /** A CLI to open with, as when Teams sends someone to set one up. */
  initialClient?: string
  settings: Pick<AppSettings, 'defaultAgent' | 'updateAgents'>
  onSettings: (patch: Partial<AppSettings>) => void
}) {
  const status = useAgentStatus({ workspaceId: project?.id, projectRoot: project?.rootPath })
  const [kind, setKind] = useState<Kind>('run')
  const [picked, setPicked] = useState<Partial<Record<Kind, string>>>(initialClient ? { run: initialClient } : {})
  const ready = CLI_CLIENTS.find(client => status.readiness(client.id).state === 'ready')
  const run = picked.run ?? (CLI_CLIENTS.some(client => client.id === settings.defaultAgent) ? settings.defaultAgent : ready?.id ?? CLI_CLIENTS[0].id)
  const apps = status.hosts?.filter(host => host.modality !== 'cli') ?? []
  const app = apps.find(host => host.id === picked.apps) ?? apps.find(host => host.detected) ?? apps[0]

  return <div className="ambio-agent-connections">
    <SettingsHead title="Agents" action={<button type="button" className="ambio-settings__button" onClick={onSetUp}>Set up an agent</button>} />
    <div className="ambio-agent-connections__bar">
      <AgentKinds label="How you use the agent" kinds={KINDS} value={kind} onChange={setKind} />
      <button type="button" className="ambio-settings__link" disabled={status.checking} onClick={() => void status.checkAgain()}>{status.checking ? 'Checking…' : 'Check again'}</button>
    </div>
    {status.error && <p className="ambio-agent-connections__error" role="alert">{status.error}</p>}
    {kind === 'run' ? <section aria-label="Agents Ambio runs">
      <p className="ambio-settings__text">Ambio starts these for you when you send a message. The border shows whether you can message one right now.</p>
      <AgentPills label="Agents Ambio runs">{CLI_CLIENTS.map(client => {
        const { tone, label } = status.readiness(client.id)
        return <AgentPill key={client.id} clientId={client.id} name={agentName(client.id)} tone={tone} status={label} selected={run === client.id} onSelect={() => setPicked(current => ({ ...current, run: client.id }))} />
      })}</AgentPills>
      <RunCard key={run} status={status} id={run} project={project} isDefault={settings.defaultAgent === run} onDefault={() => {
        onSettings({ defaultAgent: run })
        if (project) rememberDeliveryHost(project.id, run)
      }} />
    </section> : <section aria-label="Agents in other apps">
      <p className="ambio-settings__text">You talk to these agents in their own app. Add Ambio and they can use your map from there.{!project && ' Open a project to see which are connected.'}</p>
      {!status.hosts && !status.error && <p role="status">Checking…</p>}
      <AgentPills label="Agents in other apps">{apps.map(host => {
        const { tone, label } = appPresentation(host, status.presence)
        return <AgentPill key={host.id} clientId={host.id} name={appName(host)} tone={tone} status={label} selected={app?.id === host.id} onSelect={() => setPicked(current => ({ ...current, apps: host.id }))} />
      })}</AgentPills>
      {app && <AppCard key={app.id} status={status} host={app} project={project} />}
    </section>}
    <label className="ambio-settings__row ambio-settings__toggle">
      <div><strong>Keep agents up to date</strong><small>Ambio updates the CLIs it runs while they are idle, so you get new models without opening a terminal. It asks the makers’ servers for the newest version and sends nothing about you.</small></div>
      <input type="checkbox" role="switch" checked={settings.updateAgents} onChange={event => onSettings({ updateAgents: event.target.checked })} />
    </label>
  </div>
}

export const appName = (host: AgentHostInfo) => APP_CLIENTS.find(client => client.id === host.id)?.label ?? host.label

function RunCard({ status, id, project, isDefault, onDefault }: { status: AgentStatus; id: string; project?: AgentProject; isDefault: boolean; onDefault: () => void }) {
  const agent = useRunAgent({ status, id, project })
  const { name, host, integration, needs, readiness, flow, note, busy } = agent
  const title = useId()
  const on = !!integration && (integration.configured || integration.unreadablePaths.length > 0)
  const incomplete = !!integration && (integration.unreadablePaths.length > 0 || integration.configured && !integration.workflowInstalled)
  const canSignOut = !!flow.state && signInControls(flow.state).signOut
  const action = readiness.state === 'ready'
    ? isDefault ? <span className="ambio-agent-card__aside">Your default agent</span>
      : <button type="button" className="ambio-settings__button" title="New conversations start with this agent until you choose another in the message box" onClick={onDefault}>Make default</button>
    : agent.fix()
  return <AgentCard clientId={id} name={name} tone={readiness.tone} detail={readiness.detail} busy={readiness.state === 'signingIn'} action={action}>
    {host && <AgentProblem host={host} name={name} readiness={readiness} busy={!!busy} onLocate={() => void agent.locate()} onAutomatic={() => void agent.automatic()} />}
    {readiness.state === 'untested' && <div className="ambio-agent-card__help"><p>{project ? `A test sends one short message and uses a little of your ${name} plan.` : `Open a project to send ${name} a test message.`}</p></div>}
    {readiness.state === 'signingIn' && <div className="ambio-agent-card__help"><AgentSignInDetails flow={flow} /></div>}
    {flow.error && <p className="ambio-agent-card__note" data-failed role="alert">{flow.error}</p>}
    {host?.available && flow.state?.phase === 'signedIn' && <AgentRow title="Account"
      text={flow.state.account ? [flow.state.account, signInPlanText(flow.state)].filter(Boolean).join(', ') : flow.state.message ?? 'Signed in.'}>
      {canSignOut && <button type="button" className="ambio-settings__button" disabled={flow.busy} onClick={() => void flow.run(() => window.ambio.agentSignIn.signOut(flow.hostId!))}>{flow.busy ? 'Signing out…' : 'Sign out'}</button>}
    </AgentRow>}
    {host?.available && <UpdateRow name={name} version={status.versions[id]} />}
    {host?.available && <AccessRow host={host} />}
    {host?.available && integration && <AgentRow titleId={title} title={`Use Ambio in my own ${needs?.app ?? name} sessions`}
      text={<>{needs ? `${needs.app} only reads Ambio from its own settings, so messaging it from here needs this on too.`
        : `Lets ${name} see and draw on your map when you start it yourself in a terminal or editor. Messaging it from Ambio works without this.`}
      {integration.sharedSurfaces.length > 0 && !needs && ` It also covers ${integration.sharedSurfaces.map(surface => surface.label).join(' and ')}.`}</>}
      note={<>
        {incomplete && !busy && <small className="ambio-agent-card__warning">{integration.unreadablePaths.length ? 'Ambio could not read its settings file. ' : 'Part of this setup is missing. '}
          <button type="button" className="ambio-settings__link" onClick={() => void agent.addAmbio()}>Repair</button></small>}
        {note && <small className="ambio-agent-card__note" data-failed={!note.ok || undefined} role={note.ok ? 'status' : 'alert'}>{note.text}</small>}
      </>}>
      <input type="checkbox" role="switch" className="ambio-switch" aria-labelledby={title} checked={on} disabled={!!busy} onChange={event => void (event.target.checked ? agent.addAmbio() : agent.removeAmbio())} />
    </AgentRow>}
    {!integration && note && <p className="ambio-agent-card__note" data-failed={!note.ok || undefined} role="status">{note.text}</p>}
    {host?.available && <Details name={name} host={integration} project={project} disabled={!!busy} act={agent.act} lead={<>
      <dt>Program</dt><dd><code>{host.executablePath ?? host.executableOverride ?? 'Found on this computer'}</code>
        <button type="button" className="ambio-settings__link" disabled={!!busy} onClick={() => void agent.locate()}>Change</button>
        {host.executableOverride && <button type="button" className="ambio-settings__link" disabled={!!busy} onClick={() => void agent.automatic()}>Find it automatically</button>}</dd>
      <dt>Version</dt><dd role="status">{versionText(status.versions[id])}</dd>
    </>} />}
  </AgentCard>
}

/** Only while there is something to say: an old CLI is why a new model is missing. */
function UpdateRow({ name, version }: { name: string; version?: AgentVersion }) {
  if (!version || !version.behind && !version.updating && !version.updateError) return null
  return <AgentRow title={version.updating ? `Updating${version.latest ? ` to ${version.latest}` : ''}` : `Version ${version.latest} is available`}
    text={version.updating ? 'A message you send now starts when it finishes.' : <>You have {version.installed}. New models often need the newest version.{version.command && <> Update it with <code>{version.command}</code>.</>}</>}
    note={version.updateError && !version.updating && <small className="ambio-agent-card__note" data-failed role="alert">{version.updateError}</small>}>
    {version.updating ? <Spinner /> : version.updater === 'ambio' && <button type="button" className="ambio-settings__button" aria-label={`Update ${name}`} onClick={() => void updateAgent(version.hostId)}>{version.updateError ? 'Try again' : 'Update'}</button>}
  </AgentRow>
}

/** The level this agent works at everywhere (DECISIONS 2026-11-05: never preselected). */
function AccessRow({ host }: { host: DeliveryHost }) {
  const title = useId()
  const levels = host.access ?? []
  const saved = useRememberedAccess(host.id)
  const value = saved && levels.includes(saved) ? saved : undefined
  if (host.accessPending) return null
  if (!levels.length) return <AgentRow title="What it may do without asking" text={`${agentName(host.id)} has no way to ask you from here, so it runs with full access. Use it on projects and computers you trust.`} />
  const level = AGENT_ACCESS.find(item => item.id === value)
  return <AgentRow titleId={title} title="What it may do without asking" text={level ? agentAccessDescriptions(host.id)?.[level.id] ?? level.hint
    : saved ? 'The level you chose is not in this version. Choose another.' : 'Choose how much it may do before it asks you in the conversation.'}>
    <Select<AgentAccess | ''> label="What it may do without asking" placeholder="Choose" value={value ?? ''}
      options={AGENT_ACCESS.filter(item => levels.includes(item.id)).map(item => ({ value: item.id, label: item.label }))}
      onChange={next => { if (next) rememberAccess(host.id, next) }} />
  </AgentRow>
}

function AppCard({ status, host, project }: { status: AgentStatus; host: AgentHostInfo; project?: AgentProject }) {
  const app = useAppAgent({ status, host, project })
  const { state, tone, detail } = app.presentation
  return <AgentCard clientId={host.id} name={app.name} tone={tone} detail={detail} action={app.action()}>
    {host.detectionError && <p className="ambio-agent-card__note" data-failed role="alert">{host.detectionError}</p>}
    {app.note && <p className="ambio-agent-card__note" data-failed={!app.note.ok || undefined} role={app.note.ok ? 'status' : 'alert'}>{app.note.text}</p>}
    {state === 'installed' && <AgentRow title={host.restartAction} text={`${host.restartDetail} It loads Ambio when it starts.`} />}
    {host.connectionHostId && <AgentRow title="Shared settings" text={`Uses the same settings as ${host.familyLabel}’s CLI, so adding or removing Ambio here does it for both.`} />}
    <Details name={app.name} host={host} project={project} disabled={!!app.busy} act={app.act} />
  </AgentCard>
}

/** An agent in another app: adding Ambio to it, and taking it out again. */
export function useAppAgent({ status, host, project }: { status: AgentStatus; host: AgentHostInfo; project?: AgentProject }) {
  const name = appName(host)
  const presentation = appPresentation(host, status.presence)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const act = async (key: string, work: () => Promise<{ ok: boolean; detail: string }>) => {
    setBusy(key); setNote(undefined)
    try { const result = await work(); if (!result.ok && result.detail !== 'Cancelled.') setNote({ ok: false, text: result.detail }) }
    catch (error) { setNote({ ok: false, text: error instanceof Error ? error.message : String(error) }) }
    finally { setBusy(''); void status.refresh() }
  }
  const add = () => act('install', () => window.ambio.installAgent(host.id, project?.rootPath))
  const remove = () => act('remove', () => window.ambio.uninstallAgent(host.id, project?.rootPath))
  const addButton = <button type="button" className="ambio-settings__button ambio-settings__button--primary" disabled={!!busy} onClick={() => void add()}>{busy === 'install' ? 'Adding…' : presentation.state === 'repair' ? 'Repair' : 'Add Ambio'}</button>
  const removeButton = <button type="button" className="ambio-settings__button" disabled={!!busy} onClick={() => void remove()}>{busy === 'remove' ? 'Removing…' : 'Remove Ambio'}</button>
  const action = (): ReactNode => presentation.state === 'missing'
    ? <button type="button" className="ambio-settings__button" disabled={status.checking} onClick={() => void status.checkAgain()}>{status.checking ? 'Checking…' : 'Check again'}</button>
    : presentation.state === 'available' ? addButton : presentation.state === 'repair' ? <>{removeButton}{addButton}</> : host.configured ? removeButton : null
  return { name, presentation, busy, note, act, addButton, removeButton, action }
}

/** Where things are, for the rare time it matters. */
function Details({ name, host, project, lead, disabled, act }: {
  name: string; host?: AgentHostInfo; project?: AgentProject; lead?: ReactNode; disabled: boolean
  act: (key: string, work: () => Promise<{ ok: boolean; detail: string }>) => Promise<void>
}) {
  const [test, setTest] = useState<ConnectionTestResult | 'running'>()
  useEffect(() => setTest(undefined), [host?.configured])
  const files = host ? [...new Set([...host.configuredPaths, ...host.unreadablePaths, ...(host.configured || host.unreadablePaths.length ? [] : [host.configPath])])] : []
  const show = (path: string) => <button type="button" className="ambio-settings__link" aria-label={`Show ${path}`} onClick={() => window.ambio.showInFolder(path)}>Show</button>
  return <details className="ambio-agent-card__details">
    <DisclosureSummary aria-label={`Details for ${name}`}>Details</DisclosureSummary>
    <dl>
      {lead}
      {host && files.map((path, index) => <div key={path} className="ambio-agent-card__fact"><dt>{index ? '' : files.length > 1 ? 'Settings files' : 'Settings file'}</dt><dd><code>{path}</code>
        {host.configured && show(path)}
        {!index && <button type="button" className="ambio-settings__link" disabled={disabled} onClick={() => void act('locate', () => window.ambio.locateAgentHost(host.id))}>Change</button>}
        {!index && host.configOverride && <button type="button" className="ambio-settings__link" disabled={disabled} onClick={() => void act('locate', () => window.ambio.clearAgentHostOverride(host.id))}>Use the usual place</button>}</dd></div>)}
      {host?.workflowInstalled && host.workflowPath && <><dt>Mapping skill</dt><dd><code>{host.workflowPath}</code>{show(host.workflowPath)}</dd></>}
      {!!host?.inheritedPaths?.length && <><dt>Also finds Ambio in</dt><dd>{host.inheritedPaths.map(path => <code key={path}>{path}</code>)}</dd></>}
      {host?.configured && <><dt>Connection</dt><dd><button type="button" className="ambio-settings__link" disabled={test === 'running'} onClick={() => {
        setTest('running')
        void window.ambio.testAgentConnection(host.id, project?.rootPath).then(setTest, error => { setTest({ ok: false, testedAt: Date.now(), checks: [{ id: 'failed', label: 'Test', state: 'fail', detail: String(error) }] } as unknown as ConnectionTestResult) })
      }}>{test === 'running' ? 'Testing…' : 'Test the connection'}</button>
        {test && test !== 'running' && <ul className="ambio-agent-card__checks" aria-label={`Test results for ${name}`}>{test.checks.map(check => <li key={check.id} data-state={check.state}><strong>{check.label}</strong><span>{check.detail}</span></li>)}</ul>}
      </dd></>}
    </dl>
  </details>
}
