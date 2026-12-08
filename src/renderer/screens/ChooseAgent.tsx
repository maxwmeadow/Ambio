import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentHostInfo } from '../../../electron/preload'
import { agentPillTone, runAgentState, runIntegrationHost, type AgentHostState, type AgentPillTone } from './connectAgentPresentation'
import { CHAT_SETUP, startMapping, useRunnableChoices, type MappingRun, type RunnableChoice } from './MapWithAgent'
import { openModelServices } from '../modelServiceNavigation'
import { rememberedChatConnection } from '../projectLocalState'
import { AgentModelPicker, useAgentModel } from '../components/AgentModelMenu'
import { chatModelOptions } from '../../shared/agentChat'
import { APP_CLIENTS, CLI_CLIENTS, RUN_NEEDS_INSTALL } from '../../shared/agentDelivery'
import { ConnectorLogo } from '../components/ConnectorLogo'
import { InfoPopover } from '../components/ui/InfoPopover'
import { Select } from '../components/ui/Select'

/**
 * Setup's first step: supported client pills grouped by connection type. Each route keeps
 * its own availability and setup; product marks are bundled for offline use.
 * The selected client's details open in a sidebar without losing state.
 */

const APP_STATUS: Record<AgentHostState, string> = {
  live: 'Connected now',
  installed: 'Ambio added',
  repair: 'Needs repair',
  available: 'Ambio not added yet',
  missing: 'Not found',
}

export function ChooseAgent({
  sidebarTarget,
  blankProject, workspaceId, projectRoot, hosts, stateOf, selectedAppId, onSelectApp, installing, notes, locateNotices,
  onInstall, onRemove, onLocate, onClearOverride, rescanning, onRescan, onContinue, onOpenCanvas, onStarted, hostDiscoveryError,
}: {
  sidebarTarget: HTMLDivElement | null
  blankProject: boolean
  workspaceId: string
  projectRoot: string
  hosts: AgentHostInfo[]
  stateOf: (host: AgentHostInfo) => AgentHostState
  selectedAppId: string | null
  onSelectApp: (hostId: string) => void
  installing: string | null
  notes: Record<string, { ok: boolean; text: string }>
  locateNotices: Record<string, string>
  onInstall: (host: AgentHostInfo) => void
  onRemove: (host: AgentHostInfo) => void
  onLocate: (host: AgentHostInfo) => void
  onClearOverride: (host: AgentHostInfo) => void
  rescanning: boolean
  onRescan: () => Promise<void>
  onContinue: () => void
  onOpenCanvas: () => void
  onStarted: (run: MappingRun, warning?: string, retry?: () => void) => void
  hostDiscoveryError?: string
}) {
  const discovery = useRunnableChoices()
  const sectionId = useId()
  const accessDescriptionId = `${sectionId}-access`
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const selectedPill = useRef<HTMLButtonElement | null>(null)
  const closeSidebar = () => {
    setSidebarOpen(false)
    selectedPill.current?.focus()
  }
  useEffect(() => {
    // On small screens, the details stack below the choices.
    if (sidebarOpen && window.matchMedia('(max-width: 850px)').matches) sidebarTarget?.scrollIntoView({ block: 'nearest' })
  }, [sidebarOpen, sidebarTarget])
  const runnable = discovery.choices
  const chatChoices = runnable.filter(choice => choice.kind === 'chat')
  const [connectionId, setConnectionId] = useState(() => rememberedChatConnection(workspaceId))
  const selectedChat = chatChoices.find(choice => choice.provider.id === connectionId) ?? chatChoices[0]
  // CLIs are agents Ambio runs; only apps need Ambio added and a restart.
  const apps = useMemo(() => hosts.filter(host => host.modality !== 'cli'), [hosts])
  const foundApps = apps.filter(host => stateOf(host) !== 'missing')
  const [selection, setSelection] = useState<string | null>(null)
  const [addToSessions, setAddToSessions] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Until the user picks, an agent Ambio can run now, else an app with Ambio, else the first app.
  const available = runnable.find(choice => choice.kind === 'chat' || choice.kind === 'run' && choice.host.available)
  const fallback = (available?.kind === 'chat' ? CHAT_SETUP : available?.id)
    ?? runnable?.[0]?.id
    ?? (foundApps.find(host => stateOf(host) === 'live' || stateOf(host) === 'installed') ?? foundApps[0])?.id
    ?? null
  const chosen = selection && (selection === CHAT_SETUP || runnable.some(choice => choice.id === selection) || apps.some(host => host.id === selection))
    ? selection : fallback
  const run = (chosen === CHAT_SETUP ? selectedChat : undefined) ?? runnable.find(choice => choice.id === chosen)
  const app = run ? undefined : apps.find(host => host.id === chosen)
  const appName = app ? APP_CLIENTS.find(client => client.id === app.id)?.label ?? app.label : ''
  const appState = app ? stateOf(app) : null

  // Later steps must follow the app actually shown as selected, including a default.
  useEffect(() => { if (app && app.id !== selectedAppId) onSelectApp(app.id) }, [app?.id, selectedAppId])

  // The model the mapping runs with, remembered with the agent panel's choice for the same agent.
  const model = useAgentModel({
    key: run?.kind === 'run' ? run.host.id : run?.kind === 'chat' ? `chat:${run.provider.id}` : '',
    hostId: run?.kind === 'run' && run.host.available ? run.host.id : undefined,
    chatOptions: run?.kind === 'chat' ? chatModelOptions(run.provider) : undefined,
  })
  // Adding Ambio to a CLI serves the user's own sessions; Ambio's runs do not need it.
  const installer = run?.kind === 'run' ? hosts.find(host => host.id === run.host.id && host.modality === 'cli') : undefined
  const offerInstall = !blankProject && !!installer && !(installer.configured && installer.workflowInstalled)
  // Some CLIs only reach Ambio through their app's settings: then adding Ambio
  // is part of mapping, not an option, and the screen says what it changes.
  const needs = run?.kind === 'run' ? RUN_NEEDS_INSTALL[run.host.id] : undefined
  const required = needs ? hosts.find(host => host.id === needs.installer) : undefined
  const mustInstall = !blankProject && !!needs && !!required && !required.configured

  const map = async (choice: Exclude<RunnableChoice, { kind: 'setup' }>) => {
    setBusy(true); setError('')
    try {
      const selectedModel = model.value || undefined
      const doMap = async () => {
        const { run: started, warning } = await startMapping({
          choice,
          workspaceId,
          projectRoot,
          installer: offerInstall && addToSessions ? installer : undefined,
          required: mustInstall ? required : undefined,
          model: selectedModel,
          thinking: selectedModel ? model.thinking : undefined,
        })
        onStarted(started, warning, doMap)
      }
      await doMap()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }

  const locateExecutable = async (clear = false) => {
    if (run?.kind !== 'run') return
    setBusy(true); setError('')
    try {
      const outcome = await (clear ? window.ambio.clearAgentExecutableOverride(run.host.id) : window.ambio.locateAgentExecutable(run.host.id))
      if (!outcome.ok && outcome.detail !== 'Cancelled.') setError(outcome.detail)
      if (outcome.ok) await discovery.refresh()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }

  const option = (id: string, name: string, status: string, tone: AgentPillTone, disabled = false) =>
    <button key={id} type="button" role="radio" aria-checked={chosen === id} aria-label={`${name} — ${status}`} title={`${name} — ${status}`} tabIndex={chosen === id ? 0 : -1} className="ambio-choose__option" data-tone={tone} disabled={disabled || busy}
      aria-controls={sidebarOpen && chosen === id ? `${sectionId}-details` : undefined}
      onClick={event => {
        selectedPill.current = event.currentTarget
        if (chosen !== id) setError('')
        setSelection(id); setSidebarOpen(true)
      }}>
      <ConnectorLogo clientId={id} />
      <strong>{name}</strong>
      <span className="ambio-choose__status-text">{status}</span>
    </button>

  // A CLI pill reads like an app pill: found or not, then whether Ambio is in
  // place for it. A CLI that reaches Ambio only through its app says so.
  const runOption = (choice: Extract<RunnableChoice, { kind: 'run' }>) => {
    const { id, label, host } = choice
    if (host.discoveryError) return option(id, label, 'Could not check, select for details', 'attention')
    if (!host.available && discovery.loading) return option(id, label, 'Checking…', 'off')
    const integration = runIntegrationHost(host.id, hosts)
    const state = runAgentState(host.available, integration && stateOf(integration))
    const needs = RUN_NEEDS_INSTALL[host.id]
    const status = !integration && state === 'installed' ? 'Ready, nothing to add'
      : state === 'available' && needs ? `Adds Ambio to ${needs.app}`
        : APP_STATUS[state]
    return option(id, label, status, agentPillTone(state))
  }

  const appOption = (host: AgentHostInfo) => {
    const state = stateOf(host)
    const label = APP_CLIENTS.find(client => client.id === host.id)?.label ?? host.label
    const status = host.detectionError ? 'Could not fully check' : !host.detected && state !== 'live' ? host.configured ? 'Ambio added, app not found' : 'Not found' : APP_STATUS[state]
    return option(host.id, label, status, agentPillTone(state))
  }

  // The one next step for what is chosen.
  let detail: React.ReactNode = null
  let action: React.ReactNode = null
  if (run?.kind === 'setup') {
    action = <button type="button" className="ambio-connect__primary" onClick={() => openModelServices('chatgpt')}>Connect Ambio chat</button>
  } else if (run?.kind === 'run' && !run.host.available) {
    detail = <p>{run.host.discoveryError ?? `${run.label} was not found. Install the standalone CLI and sign in, or locate its executable if it is already installed.`}
      {run.id === 'codex' && ' The Codex IDE extension and desktop app have separate connectors.'}</p>
    action = <button type="button" className="ambio-connect__secondary" disabled={busy} onClick={() => void locateExecutable()}>Locate {run.label}…</button>
  } else if (run && blankProject) {
    detail = <p>Nothing to set up. Choose {run.label} in the agent panel when you send your first message.</p>
    action = <button type="button" className="ambio-connect__primary" onClick={onOpenCanvas}>Open canvas</button>
  } else if (run && mustInstall && needs && required) {
    detail = <div className="ambio-choose__required">
      <div className="ambio-choose__required-head">
        <strong>Ambio adds itself to {needs.app} first</strong>
        <InfoPopover className="ambio-choose__info" label={`About connecting through ${needs.app}`} title={`About ${needs.app} connection`}>
          <p>{run.label} reaches Ambio&rsquo;s tools through {needs.app}&rsquo;s settings.</p>
          <p>Mapping adds Ambio&rsquo;s server to <code>{required.configPath}</code>{needs.alsoChanges ? ` ${needs.alsoChanges}` : ''}, so your own {needs.app} sessions get Ambio too.</p>
          <p>Nothing else changes; remove it any time in Settings &rarr; Agents.</p>
        </InfoPopover>
      </div>

      <p>{run.label} connects to Ambio through {needs.app}. Ambio will configure {needs.app} automatically before mapping.</p>

    </div>
    action = <div className="ambio-choose__actions"><AgentModelPicker model={model} disabled={busy} /><button type="button" className="ambio-connect__primary" aria-describedby={accessDescriptionId} disabled={busy} onClick={() => { void map(run) }}>{busy ? 'Adding Ambio\u2026' : `Add Ambio and map with ${run.label}`}</button></div>
  } else if (run) {
    action = <div className="ambio-choose__actions"><AgentModelPicker model={model} disabled={busy} /><button type="button" className="ambio-connect__primary" aria-describedby={accessDescriptionId} disabled={busy} onClick={() => { void map(run) }}>{busy ? 'Starting…' : `Map with ${run.label}`}</button></div>
  } else if (app && appState) {
    const working = installing === app.id
    const summary = (text: React.ReactNode, ...about: React.ReactNode[]) => <div className="ambio-choose__summary">
      <p>{text}</p>
      <InfoPopover className="ambio-choose__info" label={`About ${appName} integration`} title={`About ${appName} integration`}>{about}</InfoPopover>
    </div>
    if (appState === 'missing') {
      detail = <p>{appName} was not found. If it is installed somewhere else, point Ambio at its configuration file.</p>
      action = <button type="button" className="ambio-connect__secondary" onClick={() => onLocate(app)}>Locate {appName}…</button>
    } else if (appState === 'available') {
      detail = summary(<>Adds Ambio&rsquo;s tools to {appName}. Work there and watch the map update here.</>,
        <p key="1">Ambio installs its MCP server into {appName}&rsquo;s settings.</p>,
        <p key="2">You interact directly inside {appName}&rsquo;s chat rather than Ambio chat. When the agent uses Ambio&rsquo;s tools, your architecture map updates live in Ambio.</p>,
        <p key="3">Nothing else changes; remove it any time in Settings &rarr; Agents.</p>)
      action = <button type="button" className="ambio-connect__primary" disabled={working} onClick={() => onInstall(app)}>{working ? 'Adding Ambio…' : `Add Ambio to ${appName}`}</button>
    } else if (appState === 'repair') {
      detail = summary(<>Ambio&rsquo;s setup in {appName} is incomplete. Repair it, then restart {appName}.</>,
        <p key="1">Ambio&rsquo;s MCP configuration or skills in <code>{app.configPath}</code> need repair.</p>,
        <p key="2">Repairing restores Ambio&rsquo;s tools so {appName} can communicate with your project.</p>)
      action = <button type="button" className="ambio-connect__primary" disabled={working} onClick={() => onInstall(app)}>{working ? 'Working…' : `Repair Ambio in ${appName}`}</button>
    } else {
      detail = summary(appState === 'live' ? `Connected to ${appName}.` : blankProject ? `Ambio is added. Restart ${appName} if it was open, then check the connection.` : `Ambio is added. Restart ${appName} if it was open.`,
        <p key="1">Ambio is configured in <code>{app.configPath}</code>.</p>,
        app.restartDetail && <p key="2">{app.restartDetail}</p>,
        <p key="3">Work directly in {appName}&rsquo;s chat. When the agent uses Ambio&rsquo;s tools, changes appear live on your canvas.</p>)
      action = blankProject
        ? <button type="button" className="ambio-connect__primary" onClick={onContinue}>Continue with {appName}</button>
        : <p className="ambio-choose__access">Map with Ambio chat or a CLI first. You can work in {appName} from the canvas after review.</p>
    }
  }
  const executable = run?.kind === 'run' ? run.host.executablePath ?? run.host.executableOverride : undefined
  const note = app ? notes[app.id] ?? (locateNotices[app.id] ? { ok: true, text: locateNotices[app.id] } : undefined) : undefined

  return <>
    <div className="ambio-connect__scroll">
      <div className="ambio-choose" role="radiogroup" aria-label="Agents" onKeyDown={event => {
        if (event.key === 'Escape' && sidebarOpen) { event.preventDefault(); closeSidebar(); return }
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        const pills = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'))
        const index = pills.indexOf(event.target as HTMLButtonElement)
        if (index < 0) return
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? pills.length - 1
          : (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + pills.length) % pills.length
        event.preventDefault()
        pills[next].focus(); pills[next].click()
      }}>
        <section className="ambio-choose__section" aria-labelledby={`${sectionId}-chat`}>
          <h3 id={`${sectionId}-chat`} className="ambio-choose__heading">Ambio chat</h3>
          <div className="ambio-choose__pills">
            {(selectedChat || runnable.some(choice => choice.kind === 'setup')) &&
              option(CHAT_SETUP, 'Ambio chat', selectedChat ? 'Connected' : 'Needs a connection', selectedChat ? 'ready' : 'attention')}
          </div>
        </section>
        <section className="ambio-choose__section" aria-labelledby={`${sectionId}-run`}>
          <h3 id={`${sectionId}-run`} className="ambio-choose__heading">Ambio runs it</h3>
          <div className="ambio-choose__pills">
            {runnable.map(choice => choice.kind === 'run' ? runOption(choice) : null)}
          </div>
        </section>
        <section className="ambio-choose__section" aria-labelledby={`${sectionId}-app`}>
          <h3 id={`${sectionId}-app`} className="ambio-choose__heading">In another app</h3>
          <div className="ambio-choose__pills">
            {APP_CLIENTS.map(client => {
              const host = apps.find(host => host.id === client.id)
              return host ? appOption(host) : option(client.id, client.label, 'Could not check, rescan', 'attention', true)
            })}
          </div>
        </section>
      </div>
      {discovery.error && <p className="ambio-choose__note" role="alert">{discovery.error}</p>}
      {hostDiscoveryError && <p className="ambio-choose__note" role="alert">{hostDiscoveryError}</p>}
      <div className="ambio-choose__more">
        <button type="button" className="ambio-choose__quiet" disabled={rescanning || discovery.loading} aria-busy={rescanning || discovery.loading} onClick={() => { void Promise.allSettled([onRescan(), discovery.refresh()]) }}>{rescanning || discovery.loading ? 'Looking…' : 'Rescan'}</button>
      </div>
    </div>
    {sidebarOpen && sidebarTarget && chosen && createPortal(<section
      id={`${sectionId}-details`} className="ambio-choose__sidebar" role="region" aria-labelledby={`${sectionId}-title`}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); closeSidebar() }
      }}>
      <header className="ambio-choose__sidebar-header">
        <ConnectorLogo clientId={chosen} />
        <div>
          {(!run || run.kind === 'run') && <p>{run ? 'Ambio runs it' : 'In another app'}</p>}
          <h3 id={`${sectionId}-title`}>{run?.label ?? appName}</h3>
        </div>
        <button type="button" className="ambio-choose__close" aria-label="Close connector details" onClick={closeSidebar}>×</button>
      </header>
      <div className="ambio-choose__detail" key={chosen}>
        {run?.kind === 'run' && run.host.available && <p>Uses your own sign-in and billing.</p>}
        {run?.kind === 'setup' && <>
          <p>Ambio&rsquo;s most native experience: an agent built into your workspace.</p>
          <p><button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices('chatgpt')}>Sign in with ChatGPT</button> to use your eligible plan&rsquo;s usage limits.</p>
          <p>Or use your own API key from <button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices('openai')}>OpenAI</button>, <button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices('anthropic')}>Anthropic</button>, <button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices('google')}>Google</button>, or an <button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices('compatible')}>OpenAI-compatible provider</button>.</p>
        </>}
        {run?.kind === 'chat' && <div className="ambio-choose__connection">
          <span className="ambio-choose__connection-label">Connection</span>
          <Select label="Connection" className="ambio-choose__connection-select" value={run.provider.id} disabled={busy}
            options={chatChoices.map(choice => ({ value: choice.provider.id, label: choice.provider.name }))}
            onChange={id => { setConnectionId(id); setError('') }} />
          <button type="button" className="ambio-choose__provider-link" onClick={() => openModelServices()}>Manage connections</button>
        </div>}
        {detail}
        {note && <p className="ambio-choose__note" data-ok={note.ok} role="status">{note.text}</p>}
        {error && <p className="ambio-choose__note" data-ok="false" role="alert">{error}</p>}
        {app && <div className="ambio-choose__run-settings ambio-choose__options">
          {app.detectionError && <p className="ambio-choose__note" data-ok="false" role="alert">{app.detectionError}</p>}
          {app.connectionHostId && <p className="ambio-choose__discovery">Shares settings with {app.familyLabel}.</p>}
          {appState !== 'missing' && <p className="ambio-choose__discovery">
            Using <code title={app.configPath}>{app.configPath.split(/[\\/]/).pop()}</code>
            <button type="button" className="ambio-choose__quiet" disabled={!!installing} onClick={() => onLocate(app)}>Change</button>
            {app.configOverride && <button type="button" className="ambio-choose__quiet" disabled={!!installing} onClick={() => onClearOverride(app)}>Use default location</button>}
          </p>}
          {appState === 'missing' && app.configOverride && <p className="ambio-choose__discovery"><button type="button" className="ambio-choose__quiet" disabled={!!installing} onClick={() => onClearOverride(app)}>Use default location</button></p>}
          {(appState === 'installed' || appState === 'live' || appState === 'repair') && <p className="ambio-choose__discovery">
            <button type="button" className="ambio-choose__quiet" disabled={!!installing} onClick={() => onRemove(app)}>Remove Ambio from {appName}</button>
          </p>}
        </div>}
        {run?.kind === 'run' && run.host.available && <div className="ambio-choose__run-settings ambio-choose__options">
          {offerInstall && !mustInstall && <div className="ambio-choose__sessions-choice">
            <label className="ambio-choose__sessions">
              <input type="checkbox" checked={addToSessions} disabled={busy} onChange={event => setAddToSessions(event.target.checked)} />
              <span>Also use Ambio in my own sessions</span>
            </label>
            <InfoPopover className="ambio-choose__info" label={`About adding Ambio to your own ${run.label} sessions`} title="About your own CLI sessions">
              <p>Adds Ambio&rsquo;s connection and agent instructions to {run.label}. Sessions you start outside Ambio can then read and update your map and exchange messages with Ambio. Runs started here work without this option. Remove the connection any time in Settings &rarr; Agents.</p>
            </InfoPopover>
          </div>}
          {executable && <p className="ambio-choose__discovery">
            Using <code title={executable}>{executable.split(/[\\/]/).pop()}</code>
            <button type="button" className="ambio-choose__quiet" disabled={busy} onClick={() => void locateExecutable()}>Change</button>
            {run.host.executableOverride && <button type="button" className="ambio-choose__quiet" disabled={busy} onClick={() => void locateExecutable(true)}>Use automatic detection</button>}
          </p>}
        </div>}
        {run?.kind === 'run' && !run.host.available && run.host.executableOverride && <p className="ambio-choose__discovery">
          Your CLI location: <code>{run.host.executableOverride}</code>
          <button type="button" className="ambio-choose__quiet" disabled={busy} onClick={() => void locateExecutable(true)}>Use automatic detection</button>
        </p>}
      </div>
      <footer className="ambio-choose__footer" aria-label="Next step">
        {!blankProject && run?.kind === 'chat' && <p id={accessDescriptionId} className="ambio-choose__access">
          Ambio chat can read project files and draft a map for review. It sends the context it uses to your selected model service.
        </p>}
        {action}
        {!blankProject && run?.kind === 'run' && run.host.available && <p id={accessDescriptionId} className="ambio-choose__access">
          Sends project code to {CLI_CLIENTS.find(client => client.id === run.host.id)?.provider ?? 'its model service'}.
          {run.host.id === 'claude-code' && ' Runs with full access while mapping.'}
        </p>}
      </footer>
    </section>, sidebarTarget)}
  </>
}
