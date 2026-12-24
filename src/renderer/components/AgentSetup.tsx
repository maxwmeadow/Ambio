import { useState, type ReactNode } from 'react'
import type { AgentHostInfo } from '../../../electron/preload'
import { chatModelOptions } from '../../shared/agentChat'
import { CLI_CLIENTS, RUN_NEEDS_INSTALL, TERMINAL_COMMAND, agentName, toolSetupOf, type DeliveryHost } from '../../shared/agentDelivery'
import { chatProviderUsable, chatReadiness } from '../../shared/agentReadiness'
import { openModelServices } from '../modelServiceNavigation'
import { rememberedChatConnection } from '../projectLocalState'
import { startMapping, type MappingRun, type RunnableChoice } from '../screens/MapWithAgent'
import { useAgentStatus, type AgentStatus } from '../store/agentStatus'
import { CHAT_TEST, startAgentTest, testKey, useAgentTests, type AgentTest } from '../store/agentTests'
import { AgentCard, AgentPill, AgentPills, AgentProblem, AgentStep, CopyLine, Spinner } from './AgentCards'
import { AgentKinds, appName, useAppAgent } from './AgentConnections'
import { AgentSignInDetails } from './AgentSignIn'
import { AgentModelPicker, useAgentModel } from './AgentModelMenu'
import { appPresentation, connectionCheckPrompt } from './agentConnectionsModel'
import { signInPlanText } from './agentSignInModel'
import { useRunAgent, type AgentProject } from './runAgent'
import { SettingsHead } from './SettingsPage'
import { DisclosureSummary } from './ui/Chevron'
import { Select } from './ui/Select'

const KINDS = [
  { id: 'run', label: 'Use it in Ambio' },
  { id: 'apps', label: 'Use it in another app' },
] as const
const CHAT = 'ambio-chat'

/** What setup may offer once an agent works: mapping the open project. */
export interface SetupMapping {
  onStarted: (run: MappingRun) => void
  /** Something has to happen before this project can be mapped; it takes over when it returns true. */
  before?: () => boolean
}

/**
 * Getting an agent ready, for someone who has never done it: choose one,
 * connect it, try it, and map the project with it from Ambio or from outside.
 * It opens any time from Settings or the Agent menu, with or without a
 * project, and is where a new project starts.
 */
export function AgentSetup({ project, mapping, action }: { project?: AgentProject; mapping?: SetupMapping; action?: ReactNode }) {
  const status = useAgentStatus({ workspaceId: project?.id, projectRoot: project?.rootPath })
  const [kind, setKind] = useState<'run' | 'apps'>('run')
  const [picked, setPicked] = useState<{ run?: string; apps?: string }>({})
  const chat = chatReadiness(status.providers)
  // Until the person picks: something that already works, else Ambio's own chat.
  const readyRun = CLI_CLIENTS.find(client => status.readiness(client.id).state === 'ready')
  const run = picked.run ?? (chat.state === 'ready' ? CHAT : readyRun?.id ?? CHAT)
  const apps = status.hosts?.filter(host => host.modality !== 'cli') ?? []
  const app = apps.find(host => host.id === picked.apps) ?? apps.find(host => host.detected) ?? apps[0]
  return <div className="ambio-agent-guide">
    <SettingsHead title="Set up an agent" action={action} />
    <div className="ambio-agent-connections__bar">
      <AgentKinds label="Where you want to use the agent" kinds={KINDS} value={kind} onChange={setKind} />
      <button type="button" className="ambio-settings__link" disabled={status.checking} onClick={() => void status.checkAgain()}>{status.checking ? 'Checking…' : 'Check again'}</button>
    </div>
    {status.error && <p className="ambio-agent-connections__error" role="alert">{status.error}</p>}
    <p className="ambio-settings__text">{kind === 'run' ? 'Message these from Ambio. You only need one to start.'
      : 'Keep working in the app you already use. Its agent can map this project and update the map from there.'}</p>
    {kind === 'run' ? <>
      <AgentPills label="Agents" columns={5}>
        <AgentPill clientId={CHAT} name="Ambio chat" tone={chat.tone} status={chat.label} selected={run === CHAT} onSelect={() => setPicked(current => ({ ...current, run: CHAT }))} />
        {CLI_CLIENTS.map(client => {
          const { tone, label } = status.readiness(client.id)
          return <AgentPill key={client.id} clientId={client.id} name={agentName(client.id)} tone={tone} status={label} selected={run === client.id} onSelect={() => setPicked(current => ({ ...current, run: client.id }))} />
        })}
      </AgentPills>
      {run === CHAT ? <ChatCard status={status} project={project} mapping={mapping} /> : <RunSteps key={run} id={run} status={status} project={project} mapping={mapping} />}
    </> : <>
      <AgentPills label="Agents">{apps.map(host => {
        const { tone, label } = appPresentation(host, status.presence)
        return <AgentPill key={host.id} clientId={host.id} name={appName(host)} tone={tone} status={label} selected={app?.id === host.id} onSelect={() => setPicked(current => ({ ...current, apps: host.id }))} />
      })}</AgentPills>
      {app && <AppSteps key={app.id} status={status} host={app} project={project} mapping={!!mapping} />}
    </>}
  </div>
}

function TryStep({ number, ready, test, answered, project, onSend }: { number: number; ready: boolean; test?: AgentTest; answered?: boolean; project?: AgentProject; onSend: () => void }) {
  const done = test?.state === 'answered'
  return <AgentStep number={number} state={!ready ? 'wait' : done ? 'done' : 'now'} title="Try it"
    text={done ? test.usedMap ? 'It answered and can use your map.' : 'It answered, but did not read your map. Ask it to use Ambio’s tools.'
      : !project ? 'Open a project, then come back here to send it a test message.'
        : answered ? 'It has already answered you here, so you can skip this.'
          : 'Sends one short message to check that it answers. This uses a little of your plan.'}
    action={!done && <button type="button" className={`ambio-settings__button${answered ? '' : ' ambio-settings__button--primary'}`} disabled={!project || test?.state === 'sending'} onClick={onSend}>
      {test?.state === 'sending' ? <><Spinner />Waiting for an answer</> : test?.state === 'failed' ? 'Try again' : 'Send a test message'}</button>}>
    {test?.reply ? <blockquote className="ambio-agent-step__reply">{test.reply}</blockquote>
      : test?.state === 'failed' && <p className="ambio-agent-card__note" data-failed role="alert">{test.error}</p>}
  </AgentStep>
}

/** Mapping with an agent Ambio runs, or Ambio chat. */
function MapStep({ number, ready, primary, name, choice, required, project, mapping, text }: {
  number: number; ready: boolean; primary: boolean; name: string; choice?: RunnableChoice
  required?: AgentHostInfo; project: AgentProject; mapping: SetupMapping; text: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const model = useAgentModel({
    key: choice?.kind === 'run' ? choice.host.id : choice ? `chat:${choice.provider.id}` : '',
    hostId: ready && choice?.kind === 'run' ? choice.host.id : undefined,
    chatOptions: choice?.kind === 'chat' ? chatModelOptions(choice.provider) : undefined,
  })
  const map = async () => {
    if (!choice || mapping.before?.()) return
    setBusy(true); setError('')
    try {
      mapping.onStarted(await startMapping({ choice, workspaceId: project.id, projectRoot: project.rootPath, required, model: model.value || undefined, thinking: model.value ? model.thinking : undefined }))
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  return <AgentStep number={number} state={ready ? 'now' : 'wait'} title="Map this project" text={text}
    action={<button type="button" className={`ambio-settings__button${primary ? ' ambio-settings__button--primary' : ''}`} disabled={busy || !choice} onClick={() => void map()}>{busy ? 'Starting…' : `Map with ${name}`}</button>}>
    <AgentModelPicker model={model} disabled={busy} />
    {error && <p className="ambio-agent-card__note" data-failed role="alert">{error}</p>}
  </AgentStep>
}

function ChatCard({ status, project, mapping }: { status: AgentStatus; project?: AgentProject; mapping?: SetupMapping }) {
  const readiness = chatReadiness(status.providers)
  const usable = status.providers?.filter(chatProviderUsable) ?? []
  const [chosen, setChosen] = useState(() => project ? rememberedChatConnection(project.id) : null)
  const provider = usable.find(item => item.id === chosen) ?? usable[0]
  const test = useAgentTests(state => state.tests[testKey(project?.id, CHAT_TEST)])
  const ready = !!provider
  return <AgentCard clientId={CHAT} name="Ambio chat" tone={readiness.tone} detail={readiness.detail}>
    <ol>
      <AgentStep number={1} state={ready ? 'done' : 'now'} title="Connect a model"
        text={ready ? `Using ${provider.name}. Change it any time in Settings, Connections.` : 'Ambio’s own agent, built into the workspace. Use your ChatGPT plan, or an API key from OpenAI, Anthropic, Google or a compatible provider.'}
        action={ready ? <>
          {usable.length > 1 && <Select label="Connection" value={provider.id} options={usable.map(item => ({ value: item.id, label: item.name }))} onChange={setChosen} />}
          <button type="button" className="ambio-settings__button" onClick={() => openModelServices()}>Change</button>
        </> : <>
          <button type="button" className="ambio-settings__button ambio-settings__button--primary" onClick={() => openModelServices('chatgpt')}>Sign in with ChatGPT</button>
          <button type="button" className="ambio-settings__button" onClick={() => openModelServices('openai')}>Use an API key</button>
        </>} />
      <TryStep number={2} ready={ready} test={test} project={project} onSend={() => { if (project && provider) void startAgentTest(project, { provider }) }} />
      {project && mapping && <MapStep number={3} ready={ready} primary={test?.state === 'answered'} name="Ambio chat" project={project} mapping={mapping}
        choice={provider && { id: `chat:${provider.id}`, label: 'Ambio chat', kind: 'chat', provider }}
        text="Ambio chat reads your code and drafts the map. You review it before anything is saved. It sends the code it reads to your model service." />}
    </ol>
  </AgentCard>
}

function RunSteps({ id, status, project, mapping }: { id: string; status: AgentStatus; project?: AgentProject; mapping?: SetupMapping }) {
  const agent = useRunAgent({ status, id, project })
  const { name, host, integration, needs, readiness, flow, note, test } = agent
  const { state } = readiness
  // A failed test still leaves the agent installed and signed in: its error sits beside the test.
  const testFailed = test?.state === 'failed' && !!host?.available && !status.versions[id]?.startError
  if (!host || state === 'missing' || state === 'broken' && !testFailed) return <AgentCard clientId={id} name={name} tone={readiness.tone} detail={readiness.detail} action={host && agent.fix()}>
    {host && <AgentProblem host={host} name={name} readiness={readiness} busy={!!agent.busy} onLocate={() => void agent.locate()} onAutomatic={() => void agent.automatic()} />}
    {note && <p className="ambio-agent-card__note" data-failed={!note.ok || undefined} role="status">{note.text}</p>}
  </AgentCard>
  const usable = testFailed || ['ready', 'untested', 'testing'].includes(state)
  const account = flow.state?.phase === 'signedIn' ? [flow.state.account && `Signed in as ${flow.state.account}`, signInPlanText(flow.state)].filter(Boolean).join(', ') : ''
  const first = needs
    ? <AgentStep number={1} state={usable ? 'done' : 'now'} title={`Add Ambio to ${needs.app}`} text={usable ? `Added to ${needs.app}’s settings.` : `${needs.app} only reads Ambio from its own settings.`} action={!usable && agent.fix()} />
    : <AgentStep number={1} state={state === 'ready' || !!account ? 'done' : 'now'} title="Sign in"
      text={account || state === 'ready' ? `${account || 'Signed in'}.`
        : usable ? <>Ambio can’t check this for {name}. If you haven’t signed in, run <code>{TERMINAL_COMMAND[id]}</code> in a terminal first.</>
          : state === 'checking' ? 'Checking…' : 'Opens the sign-in page in your browser.'}
      action={!usable && state !== 'checking' && agent.fix()}>
      {state === 'signingIn' && <AgentSignInDetails flow={flow} />}
      {flow.error && <p className="ambio-agent-card__note" data-failed role="alert">{flow.error}</p>}
    </AgentStep>
  const hasAmbio = toolSetupOf(integration) === 'configured'
  return <AgentCard clientId={id} name={name} tone={readiness.tone} detail={readiness.detail} busy={state === 'signingIn'}>
    <ol>
      {first}
      <TryStep number={2} ready={usable} test={test} answered={host.worked} project={project} onSend={agent.sendTest} />
      {project && mapping && <MapStep number={3} ready={usable} primary={!!host.worked || test?.state === 'answered'} name={name} project={project} mapping={mapping}
        choice={{ id, label: host.label, kind: 'run', host: host as DeliveryHost }} required={RUN_NEEDS_INSTALL[id] && !hasAmbio ? integration : undefined}
        text={`${name} reads your code and drafts the map. You review it before anything is saved. It sends the code it reads to ${CLI_CLIENTS.find(client => client.id === id)?.provider ?? 'its model service'}.${id === 'claude-code' ? ' It runs with full access while mapping.' : ''}`} />}
    </ol>
    {note && !note.ok && <p className="ambio-agent-card__note" data-failed role="alert">{note.text}</p>}
    {project && mapping && integration && <details className="ambio-agent-card__details">
      <DisclosureSummary>Map from my own terminal instead</DisclosureSummary>
      <ol>
        <AgentStep number={1} state={hasAmbio ? 'done' : 'now'} title={`Add Ambio to ${needs?.app ?? name}`}
          text={hasAmbio ? `Your own ${needs?.app ?? name} sessions can use Ambio.` : 'Lets sessions you start yourself see and draw on your map.'}
          action={!hasAmbio && <button type="button" className="ambio-settings__button" disabled={!!agent.busy} onClick={() => void agent.addAmbio()}>{agent.busy === 'install' ? 'Adding…' : integration.configured ? 'Repair' : 'Add Ambio'}</button>} />
        <AgentStep number={2} state={hasAmbio ? 'now' : 'wait'} title={`Start ${name} in your project folder`}
          text={<>Open a terminal in <code>{project.rootPath}</code>. Use a new session, so it picks up Ambio.</>}><CopyLine text={TERMINAL_COMMAND[id]} label="the start command" /></AgentStep>
        <AgentStep number={3} state={hasAmbio ? 'now' : 'wait'} title="Ask it to map the project" text="Keep Ambio open. The draft appears here for you to review.">
          <CopyLine text={mapRequest(integration)} label="the mapping request" /></AgentStep>
      </ol>
    </details>}
  </AgentCard>
}

/** What the person types: the skill Ambio installed where the client has one, else the request in words. */
const mapRequest = (host: AgentHostInfo) => host.triggerKind === 'chat prompt' || !host.command
  ? host.promptText ?? 'Use Ambio’s tools to map this project’s architecture.' : host.command

function AppSteps({ status, host, project, mapping }: { status: AgentStatus; host: AgentHostInfo; project?: AgentProject; mapping: boolean }) {
  const app = useAppAgent({ status, host, project })
  const { state, tone, detail } = app.presentation
  const live = state === 'live'
  const added = live || state === 'installed'
  return <AgentCard clientId={host.id} name={app.name} tone={tone} detail={detail} action={state === 'missing' && app.action()}>
    {app.note && <p className="ambio-agent-card__note" data-failed={!app.note.ok || undefined} role={app.note.ok ? 'status' : 'alert'}>{app.note.text}</p>}
    {state === 'missing' ? <div className="ambio-agent-card__help">
      {host.detectionError && <p role="alert">{host.detectionError}</p>}
      <p>Install {app.name}, then check again.</p>
      <div className="ambio-agent-card__links"><button type="button" className="ambio-settings__link" disabled={!!app.busy} onClick={() => void app.act('locate', () => window.ambio.locateAgentHost(host.id))}>It’s installed somewhere else</button></div>
    </div> : <ol>
      <AgentStep number={1} state={added ? 'done' : 'now'} title={state === 'repair' ? `Repair Ambio in ${app.name}` : `Add Ambio to ${app.name}`}
        text={added ? `Ambio is in ${app.name}’s settings.` : state === 'repair' ? `${detail}.` : `Adds Ambio’s tools to ${app.name}’s settings. Nothing else in them changes.`}
        action={added ? host.configured && app.removeButton : app.addButton} />
      <AgentStep number={2} state={live ? 'done' : added ? 'now' : 'wait'} title={`Restart ${app.name}`}
        text={live ? 'It connected to Ambio.' : `${host.restartDetail} Then open this project in it.`}
        action={!live && project && !host.connectionHostId && <span className="ambio-agent-card__aside" role="status"><Spinner />Waiting for it to connect</span>} />
      {project && <AgentStep number={3} state={added ? 'now' : 'wait'} title={mapping ? 'Ask it to map the project' : 'Ask it to check'}
        text={mapping ? `Send this in ${app.name}’s chat and keep Ambio open. The draft appears here for you to review.` : `Send this in ${app.name}’s chat to check that it can use your map.`}>
        <CopyLine text={mapping ? mapRequest(host) : connectionCheckPrompt(project)} label="the request" />
      </AgentStep>}
    </ol>}
  </AgentCard>
}
