import { taskRunning } from '../../shared/backgroundTasks'
import { AgentSignIn } from './AgentSignIn'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CHAT_DELIVERY, DESTINATION_GUIDE, RUN_NEEDS_INSTALL, chooseDeliveryHost, toolSetupOf, type AgentAccess, type AgentToolSetup, type DeliveryEvent, type DeliveryHost, type DeliveryRequest, type DeliveryRun } from '../../shared/agentDelivery'
import type { DeliveryReadinessResult } from '../../shared/agentReadiness'
import { archdApi } from '../archdEndpoint.ts'
import { TurnLogo } from './AgentTurn'
import { SplitClientLogos } from './ConversationClientIcon'
import { InboxIcon } from './InboxIcon'
import { Chevron } from './ui/Chevron'
import { rememberDeliveryHost, rememberedDeliveryHost } from '../projectLocalState'
import { AgentAccessChoices, type AgentAccessChoice } from './AgentAccess'
import { agentDefault, ModelList, ModelRow, SetupBack, ThinkingRow, modelLabel, thinkingLabel, type AgentModelChoice } from './AgentModelMenu'
import { useTutorialStore } from '../store/tutorialStore'

/** A finished run is read once more whenever a background task it started ends: that settles the task's step. */
type SettledEvents = DeliveryEvent[] & { settled?: number }
const tasksEnded = (run: DeliveryRun) => run.tasks?.filter(task => !taskRunning(task)).length ?? 0

/** Follow the selected CLI's tool registration, including changes written outside this window. */
export function useAgentToolSetup(hostId: string | undefined, projectRoot: string | undefined, enabled: boolean) {
  const installerId = hostId ? RUN_NEEDS_INSTALL[hostId]?.installer : undefined
  const [checked, setChecked] = useState<{ hostId: string; projectRoot?: string; status: AgentToolSetup }>()
  useEffect(() => {
    if (!enabled || !hostId || !installerId) return
    let active = true
    let reading = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let direct = typeof window.ambio.requiredAgentToolSetup === 'function'
    const read = async (): Promise<AgentToolSetup> => {
      if (direct) {
        const status = await window.ambio.requiredAgentToolSetup(hostId, projectRoot).catch(() => undefined)
        if (status) return status
        direct = false
      }
      // Development can hot-reload the renderer or preload before main restarts.
      const host = (await window.ambio.listAgentHosts(projectRoot)).find(item => item.id === installerId)
      return toolSetupOf(host)
    }
    const refresh = async () => {
      if (!active || reading) return
      clearTimeout(timer)
      reading = true
      const status = await read().catch((): AgentToolSetup => 'unavailable')
      reading = false
      if (!active) return
      setChecked(current => current?.hostId === hostId && current.projectRoot === projectRoot && current.status === status
        ? current : { hostId, projectRoot, status })
      timer = setTimeout(refresh, direct ? 2000 : 5000)
    }
    const unsubscribe = window.ambio.onAgentConfigurationChanged?.(refresh)
    window.addEventListener('focus', refresh)
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      unsubscribe?.()
    }
  }, [enabled, hostId, installerId, projectRoot])
  return enabled && checked?.hostId === hostId && checked?.projectRoot === projectRoot ? checked?.status : undefined
}

export function useAgentDelivery(workspaceId: string, isOpen: boolean, rootPath?: string, enabled = true) {
  const [hosts, setHosts] = useState<DeliveryHost[]>([])
  const [hostId, setHostIdState] = useState('')
  // Once the user picks a destination in this panel, a refresh must not move it.
  const chosen = useRef(false)
  const setHostId = (value: string) => {
    chosen.current = true
    setHostIdState(value)
    rememberDeliveryHost(workspaceId, value)
  }
  const [runs, setRuns] = useState<DeliveryRun[]>([])
  // What each run has said and done, by run key, for the turn it answers.
  const [events, setEvents] = useState<Record<string, DeliveryEvent[]>>({})
  const seen = useRef<Record<string, DeliveryEvent[]>>({})
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  // Whether a new conversation's Build gets a worktree of its own
  // (GIT_AND_PROJECT_SHAPES stage 4), remembered per project; registered in
  // projectLocalState.
  const lock = useRef(false)
  const workspace = useRef(workspaceId)
  workspace.current = workspaceId
  // Another project's agents are not this one's: until this project's are read,
  // there are none, so no agent's introduction shows for a choice not yet made.
  useEffect(() => { chosen.current = false; setHosts([]); setHostIdState(''); setRuns([]); setEvents({}); seen.current = {}; setNotice('') }, [workspaceId])
  useEffect(() => {
    if (!enabled || !isOpen) return
    let active = true
    // Start on an agent that can receive the request: the one used last here,
    // else one connected now, else one Ambio is installed in.
    const installed = Promise.resolve().then(() => window.ambio.listAgentHosts(rootPath))
      .then(items => items.filter(item => item.configured && !item.problems?.length && item.workflowInstalled).map(item => item.id), () => [] as string[])
    const live = fetch(`${archdApi()}/api/agent/presence?workspace=${encodeURIComponent(workspaceId)}`)
      .then(response => response.ok ? response.json() as Promise<{ connections?: Array<{ hostId: string }> }> : {})
      .then(body => (body as { connections?: Array<{ hostId: string }> }).connections?.map(item => item.hostId) ?? [], () => [] as string[])
    // Codex's levels can arrive after the first read; until then the list is
    // read again with each poll (each read looks for every agent's CLI).
    let hostsPending = true
    void window.ambio.listDeliveryHosts().then(async items => {
      hostsPending = items.some(item => item.accessPending)
      const [installedNow, liveNow, preferred] = await Promise.all([installed, live, Promise.resolve().then(() => window.ambio.getSettings()).then(settings => settings.defaultAgent, () => '')])
      if (!active) return
      setHosts(items)
      if (!chosen.current) setHostIdState(chooseDeliveryHost({ hosts: items, remembered: rememberedDeliveryHost(workspaceId), preferred, liveIds: liveNow, installedIds: installedNow }))
    }, () => { if (active) setNotice('Agents are unavailable right now. Try again in a moment.') })
    // A run in progress is followed closely; otherwise the list is only kept current.
    let timer: ReturnType<typeof setTimeout> | undefined
    let refreshing = false
    let refreshQueued = false
    let hasLiveRuns = false
    const refresh = async () => {
      hasLiveRuns = false
      try {
        if (hostsPending) {
          const hostsNow = await window.ambio.listDeliveryHosts()
          hostsPending = hostsNow.some(item => item.accessPending)
          // The first read sets the agents together with the one to start on;
          // setting them here first would show no agent (and its introduction)
          // for a moment before that choice lands.
          if (active) setHosts(current => current.length === 0 || JSON.stringify(current) === JSON.stringify(hostsNow) ? current : hostsNow)
        }
        const items = await window.ambio.listDeliveryRuns(workspaceId)
        if (!active) return
        setRuns(items)
        for (const run of items) {
          const working = run.state === 'starting' || run.state === 'running' || run.state === 'stopping'
          hasLiveRuns ||= working || !!run.tasks?.some(taskRunning)
          // Read a finished run once more, for what it said last.
          const known = seen.current[run.key]
          if (!working && known && (known as SettledEvents).settled === tasksEnded(run)) continue
          const fresh = await window.ambio.listDeliveryEvents?.(workspaceId, run.key, 0) ?? []
          if (!active) return
          const next = Object.assign(fresh, { settled: working ? undefined : tasksEnded(run) })
          if (!known || JSON.stringify(known) !== JSON.stringify(fresh) || !working) { seen.current = { ...seen.current, [run.key]: next }; setEvents(seen.current) }
        }
      } catch { if (active) setNotice('Agent run status unavailable. Check the host before sending again.') }
    }
    const runRefresh = async () => {
      if (!active) return
      if (refreshing) { refreshQueued = true; return }
      refreshing = true
      clearTimeout(timer)
      try {
        await refresh()
      } finally {
        refreshing = false
        if (active) {
          if (refreshQueued) { refreshQueued = false; void runRefresh() }
          else timer = setTimeout(() => { void runRefresh() }, hasLiveRuns ? 1000 : 3000)
        }
      }
    }
    const unlisten = window.ambio.onDeliveryUpdated?.(update => {
      if (update.workspaceId === workspaceId) void runRefresh()
    })
    void runRefresh()
    return () => { active = false; clearTimeout(timer); unlisten?.() }
  }, [workspaceId, isOpen, rootPath, enabled])
  // Folded away, the panel still follows its runs for the Sessions list:
  // only the runs, not what each one said.
  useEffect(() => {
    if (!enabled || isOpen || !workspaceId) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const items = await window.ambio.listDeliveryRuns(workspaceId)
        if (!active) return
        setRuns(current => JSON.stringify(current) === JSON.stringify(items) ? current : items)
        timer = setTimeout(() => { void poll() }, items.some(run => runWorking(run) || run.tasks?.some(taskRunning)) ? 1500 : 5000)
      } catch { if (active) timer = setTimeout(() => { void poll() }, 5000) }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [workspaceId, isOpen, enabled])
  // `place` is the turn's own: only a conversation's first Build can ask for a worktree.
  const deliver = async (messageId: string, destination = hostId, model?: string, place: 'here' | 'worktree' = 'here', options: { thinking?: string; access?: AgentAccess } & Pick<DeliveryRequest, 'codexTransport' | 'codexReview' | 'command' | 'team' | 'teamAccess' | 'leaveTeam'> = {}, reportFailure = false) => {
    if (!destination || lock.current) {
      if (reportFailure) throw new Error('Another message is being sent.')
      return
    }
    lock.current = true; setBusy(messageId)
    try {
      const result = await window.ambio.deliverWorkOrder({ workspaceId, messageId, hostId: destination, ...(model ? { model } : {}), ...options, where: place })
      if (workspace.current !== workspaceId) return
      // A run says where it stands on its turn; the notice is for routes that need the user.
      setNotice(result.run ? '' : result.detail)
      if (result.run) setRuns(items => [...items.filter(item => item.key !== result.run!.key), result.run!])
      if (reportFailure && (!result.run || result.run.state === 'launch-failed')) throw new Error(result.detail)
    } catch (error) {
      if (reportFailure) throw error
      if (workspace.current === workspaceId) setNotice(`Message saved; the agent did not start. ${error instanceof Error ? error.message : String(error)}`)
    } finally { lock.current = false; setBusy('') }
  }
  const stop = async (run: DeliveryRun) => {
    try {
      await window.ambio.stopDeliveryRun(workspaceId, run.key)
      if (workspace.current === workspaceId) {
        const [runsNow, finished] = await Promise.all([window.ambio.listDeliveryRuns(workspaceId), window.ambio.listDeliveryEvents(workspaceId, run.key, 0)])
        if (workspace.current === workspaceId) {
          seen.current = { ...seen.current, [run.key]: Object.assign(finished, { settled: tasksEnded(run) }) }
          setEvents(seen.current); setRuns(runsNow)
        }
      }
      return true
    } catch (error) { if (workspace.current === workspaceId) setNotice(String(error)); return false }
  }
  return { hosts, hostId, setHostId, runs, events, notice, setNotice, busy, deliver, stop }
}

export function deliveryAction(host?: DeliveryHost, hostId = ''): string {
  if (hostId.startsWith(CHAT_DELIVERY)) return 'Send to Ambio chat'
  return host ? `Start ${host.label}` : 'Choose an agent'
}

interface ChatConnectionChoice {
  value: string
  items: AgentChoice[]
  manage: () => void
  set: (value: string) => void
}

export function AgentDeliveryDestination({ hosts, hostId, onChange, disabled, connection, onNewConversation, fixed, access, model, modelDisabled, teams = [], teamWorking = false, teamLead, onEditTeam, beside }: {
  hosts: DeliveryHost[]; hostId: string; onChange: (value: string) => void; disabled: boolean
  /** Controls that sit right after the picker, such as Background tasks. */
  beside?: ReactNode
  /** Opens the chosen team's page; a team sets its own models, so the menu offers this instead. */
  onEditTeam?: (teamId: string) => void
  /** Saved teams (value `team:<id>`). In an open conversation one takes it over, or says it starts a new one. */
  teams?: AgentChoice[]
  /** The open conversation's team has tasks under way: one agent can take it back only once they end. */
  teamWorking?: boolean
  /** The chosen team's lead (a host ID): its guide, access and sign-in stand for the team's. */
  teamLead?: string
  /** Present while composing with Ambio chat, including before setup. */
  connection?: ChatConnectionChoice
  /** Set while another client's conversation is open: a choice that cannot continue it (Ambio chat, some teams) starts a new one. */
  onNewConversation?: () => void
  /** The agent an open conversation is bound to, shown instead of the picker; teamId when a team is chosen for it. offersTeams: a team may still take it over. */
  fixed?: { label: string; guideId: string; teamId?: string; clientIds?: string[]; disabled?: boolean; offersTeams?: boolean }
  /** The level the chosen agent's next turn would run at; its guide asks for one while none is chosen. */
  access?: AgentAccessChoice
  /** The chosen agent's model and thinking level, chosen in the same control. */
  model?: AgentModelChoice
  modelDisabled?: boolean
}) {
  const [seen, setSeen] = useState(seenGuides)
  // The agent whose guide was opened from the menu's info button or the fixed agent's name.
  const [reading, setReading] = useState<string | null>(null)
  // A team is introduced, given access and signed in as the agent that leads it.
  const hostOf = (value: string) => value.startsWith('team:') ? teamLead ?? '' : value
  const guideOf = (value: string) => fixed?.guideId ?? hostOf(value)
  const nameOf = (value: string) => fixed?.label ?? (value === CHAT_DELIVERY ? 'Ambio chat'
    : hosts.find(item => item.id === value)?.label ?? teams.find(item => item.value === value)?.label ?? 'No agent chosen')
  // An agent Ambio starts runs at a level Ambio sets.
  const accessHostOf = (value: string) => {
    const host = hosts.find(item => item.id === hostOf(value))
    return !fixed && host?.route === 'run' && host.access?.length ? host : undefined
  }
  const signInHostOf = (value: string) => hosts.find(item => item.id === guideOf(value))?.signIn
  const choose = (value: string) => {
    if (value === CHAT_DELIVERY || teams.find(item => item.value === value)?.startsNew) onNewConversation?.()
    onChange(value)
  }
  const held = teamWorking ? { disabled: true, detail: 'Its team is still working' } : {}
  const choice = (item: DeliveryHost): AgentChoice => ({ value: item.id, label: item.label, ...held, disabled: !item.available || teamWorking })
  // Agents in other apps are asked in those apps (DECISIONS 2026-11-16); only agents Ambio runs are listed.
  const started = hosts.filter(item => item.route === 'run' && item.available)
  const missing = hosts.filter(item => item.route === 'run' && !item.available)
  // The picker, the guides it opens and the first-use introduction are one
  // choice: changing any of them changes the destination.
  const groups: AgentChoiceGroup[] = [
    { label: 'Teams', items: teams },
    { label: 'Built into Ambio', items: [{ value: CHAT_DELIVERY, label: 'Ambio chat', ...(onNewConversation ? { detail: 'Starts a new conversation' } : held) }] },
    { label: 'Ambio runs it for you', items: fixed ? [] : started.map(choice) },
    { label: 'Not found on this computer', items: fixed ? [] : missing.map(choice) },
  ].filter(group => group.items.length > 0).map(group => ({ ...group, items: group.items.map(item => ({ ...item, info: !!DESTINATION_GUIDE[guideOf(item.value)] })) }))
  const fixedField = fixed && <p className="ambio-inbox__delivery-fixed">{fixed.label}<small>Start a new conversation to use another agent.</small></p>
  const guidePicker = (value: string, onPick: (value: string) => void) => fixedField
    || <AgentMenu label="Agent to read about" value={value} groups={groups} variant="field" onChange={onPick} />
  const guideId = guideOf(hostId)
  // Each kind of agent works differently, so the first time one is chosen its
  // guide is put in front of the user until they confirm they have read it,
  // and again while an agent Ambio runs has no access level chosen.
  const needsIntroduction = hosts.length > 0 && ((!!DESTINATION_GUIDE[guideId] && !seen.includes(guideId)) || !!access?.needsChoice)
  // Once up, it stays until confirmed: choosing a level inside it must not close it.
  const [introduced, setIntroduced] = useState<string | null>(null)
  useEffect(() => { if (needsIntroduction) setIntroduced(hostId) }, [needsIntroduction, hostId])
  const touring = useTutorialStore(s => s.open)
  const introduce = !touring && (needsIntroduction || introduced === hostId)
  // One control in the message box's row: the agent, its model and thinking level.
  return <div className="ambio-inbox__agent-picker">
    <AgentSetupMenu value={hostId} groups={groups} disabled={disabled} onChange={choose} onInfo={setReading} connection={connection} onEditTeam={onEditTeam} teamLead={teamLead}
      fixed={fixed ? { label: fixed.label, guideId: fixed.guideId, teamId: fixed.teamId, clientIds: fixed.clientIds, disabled: fixed.disabled, offersTeams: fixed.offersTeams, onAbout: () => setReading(fixed.guideId) } : undefined} model={model} modelDisabled={modelDisabled} />
    {beside}
    {introduce
      ? <DestinationGuide name={nameOf(hostId)} guideId={guideId} accessHost={accessHostOf(hostId)} signInHost={signInHostOf(hostId)} picker={guidePicker(hostId, choose)}
        intro={{ ready: !access?.needsChoice, onConfirm: () => { setSeen(markGuideSeen(guideId)); setIntroduced(null) } }} />
      : reading !== null && <DestinationGuide name={nameOf(reading)} guideId={guideOf(reading)} accessHost={accessHostOf(reading)} signInHost={signInHostOf(reading)} picker={guidePicker(reading, setReading)}
        onClose={() => setReading(null)} onUse={!fixed && reading !== hostId ? () => { setSeen(markGuideSeen(guideOf(reading))); setReading(null); choose(reading) } : undefined} />}
  </div>
}

/** The chosen agent's readiness, one line above the picker. */
export function DeliveryReadiness({ readiness, onFix }: { readiness: DeliveryReadinessResult; onFix?: () => void }) {
  return <section className="ambio-inbox__handoff" aria-label="Agent readiness">
    <div className="ambio-inbox__handoff-status"><span className={`ambio-inbox__signal ambio-inbox__signal--${readiness.tone}`} />
      <span title={readiness.text}>{readiness.text}</span>
      {readiness.fix && onFix && <button type="button" onClick={onFix}>{readiness.fixLabel ?? (readiness.fix === 'connections' ? 'Connections' : 'Agents')}</button>}
    </div>
  </section>
}

/** info: the agent has a guide, opened from the row's info button. */
export interface AgentChoice { value: string; label: string; detail?: string; disabled?: boolean; info?: boolean; clientId?: string
  /** Cannot continue the open conversation. */
  startsNew?: boolean
  /** A team's clients, lead first: its logo is split between them. */
  clientIds?: string[] }

/**
 * One client's logo, or a team's clients split by slashes, in a light agent
 * menu or control.
 */
export function ChoiceLogo({ clientId, clientIds, className, size }: {
  clientId?: string
  clientIds?: readonly string[]
  className: string
  size: number
}) {
  if (clientIds && clientIds.length > 1) {
    return (
      <span className="ambio-split-logo" style={{ width: `${size}px`, height: `${size}px` }}>
        <SplitClientLogos clients={clientIds} size={size} />
      </span>
    )
  }
  return <TurnLogo clientId={clientIds?.[0] ?? clientId} className={className} />
}

export interface AgentChoiceGroup { label?: string; items: AgentChoice[] }

/**
 * Choosing an agent, in Ambio's own menu like the model and request type:
 * agents grouped by how they run, a short state under each, and the current
 * one checked. Hovering a row shows its info button, which opens that agent's
 * guide. Used in the message box and in the agent guides.
 */
function AgentMenu({ label, value, groups, onChange, onInfo, disabled, variant }: {
  label: string; value: string; groups: AgentChoiceGroup[]; onChange: (value: string) => void; disabled?: boolean
  onInfo?: (value: string) => void
  /** segment: part of the message box's agent pill; field: a full-width control in a guide. */
  variant: 'segment' | 'field'
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const current = groups.flatMap(group => group.items).find(item => item.value === value)
  return <div ref={anchor} className={`ambio-agent-menu ambio-agent-menu--${variant}`} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); setOpen(false) }
  }}>
    <button type="button" className="ambio-agent-menu__trigger" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
      aria-label={`${label}: ${current?.label ?? 'none'}`} data-value={value} onClick={() => setOpen(!open)}>
      <ChoiceLogo clientId={current?.clientId ?? value} clientIds={current?.clientIds} className="ambio-agent-menu__logo" size={16} />
      <span>{current?.label ?? 'Choose an agent'}</span>
      <InboxIcon name="chevron" size={11} />
    </button>
    {open && <AgentChoiceList className="ambio-agent-menu__list" label={label} value={value} groups={groups} showLogos
      onPick={item => { onChange(item); setOpen(false) }} onInfo={onInfo ? item => { setOpen(false); onInfo(item) } : undefined} />}
  </div>
}

/** The agents, grouped by how they run, each with its state and its guide's info button. */
function AgentChoiceList({ className, label, value, groups, onPick, onInfo, showLogos = false }: {
  className: string; label: string; value: string; groups: AgentChoiceGroup[]
  onPick: (value: string) => void; onInfo?: (value: string) => void; showLogos?: boolean
}) {
  return <div className={className} role="menu" aria-label={label} data-logos={showLogos || undefined}>
    {groups.filter(group => group.items.length).map((group, index) => <div key={group.label ?? index} role="group" aria-label={group.label}>
      {group.label && <div className="ambio-agent-menu__heading">{group.label}</div>}
      {group.items.map(item => <div key={item.value || 'manual'} className="ambio-agent-menu__row">
        <button type="button" role="menuitemradio" aria-checked={item.value === value} data-value={item.value}
          disabled={item.disabled} autoFocus={item.value === value} onClick={() => onPick(item.value)}>
          {showLogos && <span className="ambio-agent-menu__logo-slot" aria-hidden="true"><ChoiceLogo clientId={item.clientId ?? item.value} clientIds={item.clientIds} className="ambio-agent-menu__logo" size={16} /></span>}
          <strong>{item.label}</strong>
          {item.detail && <small>{item.detail}</small>}
          {item.value === value && <InboxIcon name="check" size={13} />}
        </button>
        {onInfo && item.info && <button type="button" className="ambio-agent-menu__info" aria-label={`About ${item.label}`} title={`How ${item.label} works here`}
          onClick={() => onInfo(item.value)}><InboxIcon name="info" size={13} /></button>}
      </div>)}
    </div>)}
  </div>
}

/** In the composer the menu's group already says how an agent runs, so "CLI" and the like are left off. */
const shortAgentName = (label: string) => label.replace(/\s+(\(CLI\)|\(IDE\)|CLI|IDE)$/, '')

/**
 * The composer's shared client and model menu. Ambio chat adds a Connection
 * row above Model. Each row opens its list in place, with a way back.
 */
function AgentSetupMenu({ value, groups, disabled, onChange, onInfo, fixed, model: agentModel, modelDisabled, connection: agentConnection, onEditTeam, teamLead }: {
  value: string; groups: AgentChoiceGroup[]; disabled: boolean
  onEditTeam?: (teamId: string) => void; teamLead?: string
  onChange: (value: string) => void; onInfo: (value: string) => void
  /** An Ambio chat conversation keeps its client: with no team to offer, the client row names it and opens its guide. */
  fixed?: { label: string; guideId: string; teamId?: string; clientIds?: string[]; onAbout: () => void; disabled?: boolean; offersTeams?: boolean }
  model?: AgentModelChoice; modelDisabled?: boolean
  connection?: ChatConnectionChoice
}) {
  const [view, setView] = useState<'main' | 'agents' | 'connections' | 'models' | null>(null)
  const open = view !== null
  // A team runs the models in its own setup: the menu names it and offers its page.
  const team = fixed?.teamId ?? (value.startsWith('team:') ? value.slice('team:'.length) : undefined)
  const model = team ? undefined : agentModel
  const connection = team ? undefined : agentConnection
  const anchor = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node)) setView(null) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const selectedItem = groups.flatMap(group => group.items).find(item => item.value === value)
  const agent = fixed?.label ?? selectedItem?.label ?? 'Choose an agent'
  const clientLogoId = fixed ? fixed.guideId : selectedItem?.clientId ?? (value.startsWith('team:') ? teamLead : value)
  const clientLogoIds = fixed ? fixed.clientIds : selectedItem?.clientIds
  const offersModels = !!model && (model.loading || model.options.length > 0 || !!model.refresh)
  const chosenModel = model && (model.value || agentDefault(model)) ? modelLabel(model) : undefined
  const thinking = model ? thinkingLabel(model) : undefined
  const summary = [agent, chosenModel ?? (offersModels ? 'default model' : undefined), thinking && `${thinking} thinking`].filter(Boolean).join(', ')
  const connectionLabel = connection?.items.find(item => item.value === connection.value)?.label
  const connectionAction = connectionLabel ?? (connection?.items.length ? 'Choose connection' : 'Set up connection')
  const close = () => setView(null)
  const showRows = () => { setView('main'); trigger.current?.focus() }
  return <div ref={anchor} className="ambio-agent-setup" onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation()
    if (view === 'main') { close(); trigger.current?.focus() }
    else showRows()
  }}>
    <button ref={trigger} type="button" className="ambio-agent-setup__trigger" disabled={fixed?.disabled || (disabled && !fixed)} aria-haspopup="dialog" aria-expanded={open}
      aria-label={`Client and model: ${summary}`} title={summary} data-value={value} onClick={() => setView(open ? null : 'main')}>
      <ChoiceLogo clientId={clientLogoId} clientIds={clientLogoIds} className="ambio-agent-setup__logo" size={14} />
      <span className="ambio-agent-setup__primary">{team ? agent : chosenModel ?? shortAgentName(agent)}</span>
      {thinking && <span className="ambio-agent-setup__secondary">{thinking}</span>}
      <Chevron direction={open ? 'up' : 'down'} size={11} />
    </button>
    {open && <div className="ambio-agent-setup__panel" role="dialog" aria-label="Client and model">
      {view === 'main' && <div className="ambio-agent-setup__rows">
        {fixed && !fixed.offersTeams
          ? <button type="button" className="ambio-agent-setup__row" aria-label={`Client: ${fixed.label}`} title="How this client works here. Start a new conversation to use another client." onClick={() => { close(); fixed.onAbout() }}>
            <span className="ambio-agent-setup__label">Client</span>
            <span className="ambio-agent-setup__value"><span className="ambio-agent-setup__client"><ChoiceLogo clientId={clientLogoId} clientIds={clientLogoIds} className="ambio-agent-setup__logo" size={14} /><strong>{fixed.label}</strong></span><small>Kept for this conversation</small></span>
            <InboxIcon name="info" size={13} />
          </button>
          : <button type="button" className="ambio-agent-setup__row" aria-label={`Client: ${agent}`} disabled={disabled} onClick={() => setView('agents')}>
            <span className="ambio-agent-setup__label">Client</span>
            <span className="ambio-agent-setup__value"><span className="ambio-agent-setup__client"><ChoiceLogo clientId={clientLogoId} clientIds={clientLogoIds} className="ambio-agent-setup__logo" size={14} /><strong>{agent}</strong></span></span>
            <InboxIcon name="chevron" size={12} />
          </button>}
        {connection && (fixed
          ? <div className="ambio-agent-setup__row" title="Start a new conversation to use another connection">
            <span className="ambio-agent-setup__label">Connection</span>
            <span className="ambio-agent-setup__value"><strong>{connectionLabel ?? 'Unavailable'}</strong></span>
          </div>
          : <button type="button" className="ambio-agent-setup__row" disabled={disabled} onClick={() => {
            if (connection.items.length) setView('connections')
            else { close(); connection.manage() }
          }}>
            <span className="ambio-agent-setup__label">Connection</span>
            <span className="ambio-agent-setup__value"><strong>{connectionAction}</strong></span>
            <Chevron />
          </button>)}
        {model && <ModelRow model={model} disabled={modelDisabled} emptyLabel={connection ? fixed ? 'Unavailable' : 'Choose a connection first' : undefined}
          onOpen={() => setView('models')} />}
        {model && <ThinkingRow model={model} disabled={modelDisabled} />}
        {team && onEditTeam && <button type="button" className="ambio-agent-setup__row" onClick={() => { close(); onEditTeam(team) }}>
          <span className="ambio-agent-setup__label">Team</span>
          <span className="ambio-agent-setup__value"><strong>Edit team</strong><small>Roles, models and backups</small></span>
          <InboxIcon name="chevron" size={12} />
        </button>}
      </div>}
      {view !== 'main' && <SetupBack label={view === 'agents' ? 'Client' : view === 'connections' ? 'Connection' : 'Model'} onBack={showRows} />}
      {view === 'agents' && <AgentChoiceList className="ambio-agent-menu__list ambio-agent-setup__list" label="Work-order destination" value={value} groups={groups} showLogos
        onPick={item => { onChange(item); if (item === CHAT_DELIVERY) showRows() }} onInfo={item => { close(); onInfo(item) }} />}
      {view === 'connections' && connection && <>
        <AgentChoiceList className="ambio-agent-menu__list ambio-agent-setup__list" label="Chat connections" value={connection.value} groups={[{ items: connection.items }]}
          onPick={item => { connection.set(item); showRows() }} />
        <button type="button" className="ambio-agent-setup__refresh" onClick={() => { close(); connection.manage() }}>Manage connections</button>
      </>}
      {view === 'models' && model && <ModelList model={model} disabled={modelDisabled} />}
    </div>}
  </div>
}

/** Which agents' guides this user has confirmed, on this machine. */
const GUIDES_SEEN_KEY = 'ambio:destination-guides-seen'
function seenGuides(): string[] {
  try { const saved = JSON.parse(localStorage.getItem(GUIDES_SEEN_KEY) ?? '[]'); return Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : [] } catch { return [] }
}
function markGuideSeen(guideId: string): string[] {
  const next = [...new Set([...seenGuides(), guideId])]
  try { localStorage.setItem(GUIDES_SEEN_KEY, JSON.stringify(next)) } catch { /* shown again next time */ }
  return next
}

/** How an agent works from the panel and what it can do, as numbered steps and a list. */
function DestinationGuideBody({ guideId }: { guideId: string }) {
  const guide = DESTINATION_GUIDE[guideId]
  if (!guide) return null
  return <div className="ambio-guide__body">
    <section><h3>What you need</h3><ul>{guide.need.map(item => <li key={item}><span aria-hidden="true"><InboxIcon name="plus" size={11} /></span>{item}</li>)}</ul></section>
    <section><h3>How it works</h3><ol>{guide.how.map((step, index) => <li key={step}><span aria-hidden="true">{index + 1}</span>{step}</li>)}</ol></section>
    <section><h3>What it can do</h3><ul>{guide.can.map(item => <li key={item}><span aria-hidden="true"><InboxIcon name="check" size={12} /></span>{item}</li>)}</ul></section>
  </div>
}

/**
 * An agent's guide, full screen: how it works here and, for an agent Ambio
 * runs, how much it may do without asking. The first time an agent is chosen
 * (intro) only confirming closes it, and confirming waits for an access level;
 * opened again from the agent menu it closes freely, and can choose the agent
 * it describes. The picker inside reads about, or chooses, another agent.
 */
function DestinationGuide({ name, guideId, accessHost, signInHost, picker, intro, onClose, onUse }: {
  name: string; guideId: string; accessHost?: DeliveryHost; signInHost?: DeliveryHost['signIn']; picker: ReactNode
  intro?: { ready: boolean; onConfirm: () => void }
  onClose?: () => void
  /** Reading about an agent other than the chosen one: choose it. */
  onUse?: () => void
}) {
  const dialog = useRef<HTMLElement>(null)
  useEffect(() => { dialog.current?.focus() }, [])
  return createPortal(<div className="ambio-guide-backdrop" onPointerDown={event => { if (!intro && event.target === event.currentTarget) onClose?.() }} onKeyDown={event => {
    // Escape must not close the panel behind it; on first use, confirming is the only way past.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); if (!intro) onClose?.() }
  }}>
    <section ref={dialog} tabIndex={-1} className="ambio-guide ambio-guide--intro" role="dialog" aria-modal="true" aria-label={intro ? `Before you use ${name}` : `About ${name}`}>
      <header className="ambio-guide__header"><span className="ambio-guide__eyebrow">{intro ? 'Before you use this agent' : 'How it works here'}</span><h2>{name}</h2>
        {intro && <p>Every agent works a little differently from this panel. Here is what to expect from this one.</p>}
        {!intro && <button type="button" className="ambio-guide__close" aria-label="Close" onClick={onClose}><InboxIcon name="close" size={14} /></button>}</header>
      <div className="ambio-guide__picker"><span>Agent</span>{picker}</div>
      {accessHost && <div className="ambio-guide__access"><AgentAccessChoices host={accessHost} /></div>}
      {signInHost && <AgentSignIn hostId={signInHost} surface="guide" />}
      <DestinationGuideBody guideId={guideId} />
      <footer className="ambio-guide__footer">
        {intro
          ? <><p><span className="ambio-guide__info-mark"><InboxIcon name="info" size={14} /></span>{accessHost && !intro.ready
            ? 'Choose what it may do without asking to continue. You can change it later here or in Settings → Agents.'
            : 'To read this again, hover over the agent in the agent menu and press its info button.'}</p>
            <button type="button" className="ambio-guide__confirm" disabled={!intro.ready} onClick={intro.onConfirm}>Got it</button></>
          : <><p>{accessHost ? 'What it may do without asking is also in Settings → Agents.' : ''}</p>
            <button type="button" className="ambio-guide__confirm" onClick={onUse ?? onClose}>{onUse ? `Use ${name}` : 'Done'}</button></>}
      </footer>
    </section>
  </div>, document.body)
}

/** A run that has not ended yet. */
export const runWorking = (run?: DeliveryRun) => !!run && (run.state === 'starting' || run.state === 'running' || run.state === 'stopping')
