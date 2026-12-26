import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CLI_CLIENTS, type DeliveryHost, type ModelOption } from '../../shared/agentDelivery'
import { chatModelOptions, type ChatProvider } from '../../shared/agentChat'
import {
  AMBIO_CHAT_CLIENT, DEFAULT_ROLES, namedByAmbio, suggestedTeamName, TEAM_LIMITS, newTeam, teamClients,
  type AgentTeam, type TeamMember, type TeamRole, type TeamSession,
} from '../../shared/agentTeams'
import { refreshAgentModelCatalog, useAgentModelCatalogs } from '../store/agentModelCatalog'
import { CHAT_PROVIDERS_CHANGED } from './AgentChatPanel'
import { rememberedAccess } from './AgentAccess'
import { ConnectorLogo } from './ConnectorLogo'
import { DisclosureSummary } from './ui/Chevron'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { Select, type SelectOption } from './ui/Select'
import { SettingsHead } from './SettingsPage'
import '../styles/agentTeams.css'

const cleanError = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)

/** The saved teams, kept current. */
export function useTeams(active = true): AgentTeam[] {
  const [teams, setTeams] = useState<AgentTeam[]>([])
  useEffect(() => {
    if (!active || !window.ambio?.listTeams) return
    let live = true
    void window.ambio.listTeams().then(items => { if (live) setTeams(items) }, () => {})
    const unsubscribe = window.ambio.onTeamsChanged(items => { if (live) setTeams(items) })
    return () => { live = false; unsubscribe() }
  }, [active])
  return teams
}

/** The project's team conversations: leads, their tasks and who is doing each. */
export function useTeamSessions(workspaceId: string | undefined): TeamSession[] {
  const [sessions, setSessions] = useState<TeamSession[]>([])
  useEffect(() => {
    setSessions([])
    if (!workspaceId || !window.ambio?.teamSessions) return
    let live = true
    void window.ambio.teamSessions(workspaceId).then(items => { if (live) setSessions(items) }, () => {})
    const unsubscribe = window.ambio.onTeamSessionsChanged(change => { if (live && change.workspaceId === workspaceId) setSessions(change.sessions) })
    return () => { live = false; unsubscribe() }
  }, [workspaceId])
  return sessions
}

/** Who can be in a team: every client Ambio runs, and Ambio chat on each saved connection. */
export interface TeamClients {
  hosts: DeliveryHost[]
  providers: ChatProvider[]
  clientName: (client: string) => string
  connectionName: (id: string) => string
  usable: (member: TeamMember) => boolean
}

export function useTeamClients(active = true): TeamClients {
  const [hosts, setHosts] = useState<DeliveryHost[]>([])
  const [providers, setProviders] = useState<ChatProvider[]>([])
  useEffect(() => {
    if (!active || !window.ambio) return
    let live = true
    void window.ambio.listDeliveryHosts().then(items => { if (live) setHosts(items.filter(item => item.route === 'run')) }, () => {})
    const readProviders = () => { void window.ambio.chatProviders().then(items => { if (live) setProviders(items) }, () => {}) }
    readProviders()
    window.addEventListener(CHAT_PROVIDERS_CHANGED, readProviders)
    return () => { live = false; window.removeEventListener(CHAT_PROVIDERS_CHANGED, readProviders) }
  }, [active])
  return useMemo(() => ({
    hosts, providers,
    clientName: (client: string) => client === AMBIO_CHAT_CLIENT ? 'Ambio chat' : hosts.find(host => host.id === client)?.label ?? client,
    connectionName: (id: string) => providers.find(provider => provider.id === id)?.name ?? 'a removed connection',
    usable: (member: TeamMember) => member.client === AMBIO_CHAT_CLIENT
      ? providers.some(provider => provider.id === member.connection)
      : hosts.some(host => host.id === member.client && host.available),
  }), [hosts, providers])
}

// ─── Settings → Teams ────────────────────────────────────────────────────────

/** Settings → Teams: who leads, who it hands work to, and who steps in when one runs out. */
let draft: AgentTeam | null = null

/** onSetUp: open a client's setup in Settings → Agents; a team being edited is kept until Teams is opened again. */
export function TeamSettings({ onSetUp, editTeam }: { onSetUp?: (client: string) => void; editTeam?: string } = {}) {
  const teams = useTeams()
  const clients = useTeamClients()
  const [editing, setEditingState] = useState<AgentTeam | null>(() => editTeam ? null : draft)
  const setEditing = (team: AgentTeam | null) => { draft = team; setEditingState(team) }
  // Opened from the message box's Edit team: that team's page, once it has loaded.
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    const team = editTeam && !opened ? teams.find(item => item.id === editTeam) : undefined
    if (team) { setOpened(true); setEditing(structuredClone(team)) }
  }, [editTeam, opened, teams])
  const models = useTeamModels(editing ? [] : teams, clients)
  const ready = clients.hosts.filter(item => item.available)
  const start: TeamMember | undefined = ready[0] ? { client: ready[0].id }
    : clients.providers[0] ? { client: AMBIO_CHAT_CLIENT, connection: clients.providers[0].id } : undefined
  if (editing) return <TeamEditor team={editing} clients={clients} onDone={() => setEditing(null)} onChange={team => { draft = team }} onSetUp={onSetUp} />
  const create = () => { if (start) setEditing(newTeam('', Date.now(), start)) }
  const newButton = <button type="button" className="ambio-settings__button ambio-teams__primary" disabled={!start} onClick={create}>New team</button>
  if (!teams.length) return <section className="ambio-teams ambio-teams--empty" aria-label="Teams">
    <div className="ambio-teams__diagram" aria-hidden="true">
      <Seat role="Lead" client={ready[0]?.id ?? AMBIO_CHAT_CLIENT} />
      <span className="ambio-teams__arrow" />
      <div className="ambio-teams__diagram-helpers">
        <Seat role="Executor" client={(ready[1] ?? ready[0])?.id ?? AMBIO_CHAT_CLIENT} />
        <Seat role="Reviewer" client={(ready[2] ?? ready[0])?.id ?? AMBIO_CHAT_CLIENT} />
      </div>
    </div>
    <h3>Put your agents on one team</h3>
    <ol className="ambio-teams__steps">
      <li><strong>The lead plans with you.</strong> Pick the team in the message box and talk to it like any agent.</li>
      <li><strong>It hands out the work.</strong> Executors build, reviewers check, several at once.</li>
      <li><strong>Backups take over.</strong> When an agent runs out of usage, the next one carries on.</li>
    </ol>
    {newButton}
    {!start && <small className="ambio-teams__hint">Set up an agent in Agents, or an Ambio chat connection in Connections, first.</small>}
  </section>
  // Ambio chat runs its connection's model when none is chosen; another client its own default.
  const label = (member: TeamMember) => {
    const list = models.options(member)
    const id = member.model ?? (member.client === AMBIO_CHAT_CLIENT ? list[0]?.id : undefined)
    return id ? list.find(item => item.id === id)?.label ?? id : undefined
  }
  return <section className="ambio-teams" aria-label="Teams">
    <SettingsHead title="Teams" action={newButton}>A lead plans with you and hands out the work. Choose a team in the message box.</SettingsHead>
    <ul className="ambio-teams__list" aria-label="Saved teams">
      {teams.map(team => <li key={team.id} className="ambio-teams__team">
        <div className="ambio-teams__team-head">
          <strong>{team.name}</strong>
          <button type="button" className="ambio-settings__button" aria-label={`Edit ${team.name}`} onClick={() => setEditing(structuredClone(team))}>Edit</button>
        </div>
        <div className="ambio-teams__flow">
          <MemberCard role="Lead" members={team.lead} clients={clients} label={label} />
          {team.roles.length > 0 && <div className="ambio-teams__flow-helpers">
            {team.roles.map(role => <MemberCard key={role.id} role={role.name} members={role.candidates} clients={clients} label={label} />)}
          </div>}
        </div>
      </li>)}
    </ul>
  </section>
}

/** The empty page's picture: a role and a client's mark. */
function Seat({ role, client }: { role: string; client: string }) {
  return <div className="ambio-teams__seat"><ConnectorLogo clientId={client} className="ambio-teams__logo" /><span>{role}</span></div>
}

/** One role on a saved team: who does it, on what, and who takes over. */
function MemberCard({ role, members, clients, label }: {
  role: string; members: TeamMember[]; clients: TeamClients; label: (member: TeamMember) => string | undefined
}) {
  const [first, ...backups] = members
  const chat = (member: TeamMember) => member.client === AMBIO_CHAT_CLIENT
  const client = (member: TeamMember) => chat(member) ? 'Ambio chat' : clients.clientName(member.client)
  // The model leads; without one chosen, the client does, on its default model.
  const title = (member: TeamMember) => label(member) ?? client(member)
  const detail = (member: TeamMember) => [label(member) ? client(member) : 'Default model',
    chat(member) && clients.connectionName(member.connection ?? ''), member.thinking && `${member.thinking} thinking`].filter(Boolean).join(', ')
  const backupWords = (member: TeamMember) => label(member) ? `${client(member)}, ${label(member)}` : client(member)
  return <div className="ambio-teams__member">
    <span className="ambio-teams__role-label" title={role}>{role}</span>
    <div className="ambio-teams__who">
      {first ? <>
        <ConnectorLogo clientId={first.client} className="ambio-teams__logo" />
        <div>
          <strong title={title(first)}>{title(first)}</strong>
          <small title={detail(first)}>{detail(first)}</small>
        </div>
      </> : <small>Nobody yet</small>}
    </div>
    {backups.map((member, index) => <div key={index} className="ambio-teams__backup">
      <span>{index === 0 ? 'Backup' : 'Then'}</span>
      <ConnectorLogo clientId={member.client} className="ambio-teams__logo ambio-teams__logo--small" />
      <span title={detail(member)}>{backupWords(member)}</span>
    </div>)}
  </div>
}

/** The name Ambio offers for a team (suggestedTeamName), from its lead and first role. */
const suggestedName = (team: AgentTeam, who: (member: TeamMember) => string) =>
  suggestedTeamName(team.lead[0], team.roles[0] && { ...team.roles[0], member: team.roles[0].candidates[0] }, who)

function TeamEditor({ team: initial, clients, onDone, onChange, onSetUp }: {
  team: AgentTeam; clients: TeamClients; onDone: () => void; onChange: (team: AgentTeam) => void; onSetUp?: (client: string) => void
}) {
  const [edited, setTeam] = useState(initial)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [newRoleId, setNewRoleId] = useState<string>()
  // A team saved before Ambio kept who named it is told by the agents and models there are.
  const unsaid = !!initial.name && initial.autoName === undefined
  const models = useTeamModels([initial, edited], clients, unsaid)
  const who = (member: TeamMember) => {
    const model = member.model && models.options(member).find(item => item.id === member.model)
    return model ? model.label : member.client === AMBIO_CHAT_CLIENT ? clients.connectionName(member.connection ?? '') : clients.clientName(member.client)
  }
  const suggestion = suggestedName(edited, who)
  // A name Ambio gave goes on following the lineup; one the person typed is theirs.
  const automatic = edited.autoName ?? (unsaid && (initial.name === suggestedName(initial, who) || namedByAmbio(initial, models.labels)))
  // Until a chosen model's name has been read, the name it has stays.
  const named = [edited.lead[0], edited.roles[0]?.candidates[0]].every(member => !member?.model || !models.reading(member))
  const team = automatic && named ? { ...edited, name: suggestion } : edited
  useEffect(() => { onChange(team) }, [edited, team.name])
  const update = (patch: Partial<AgentTeam>) => { setTeam(current => ({ ...current, ...patch })); setError('') }
  const setRole = (id: string, patch: Partial<Pick<TeamRole, 'name' | 'purpose' | 'candidates'>>) => {
    update({ roles: team.roles.map(role => role.id === id ? { ...role, ...patch } : role) })
  }
  const addRole = (preset?: typeof DEFAULT_ROLES[number]) => {
    const candidates = [{ ...(team.roles[0]?.candidates[0] ?? team.lead[0]) }]
    if (preset) {
      update({ roles: [...team.roles, { ...preset, candidates }] })
      return
    }
    let number = 1
    while (team.roles.some(role => role.id === `custom-${number}`)) number++
    const id = `custom-${number}`
    update({ roles: [...team.roles, { id, name: '', purpose: '', candidates }] })
    setNewRoleId(id)
  }
  const unused = DEFAULT_ROLES.filter(role => !team.roles.some(item => item.id === role.id))
  const save = async () => {
    setSaving(true)
    // Its conversations take the change: anyone new on the team runs there at the level the person set for that agent.
    const access = Object.fromEntries(teamClients(team).flatMap(client => { const level = rememberedAccess(client); return level ? [[client, level] as const] : [] }))
    const name = team.name.trim() || suggestion
    try { await window.ambio.saveTeam({ ...team, name, autoName: automatic || name === suggestion }, access); onDone() }
    catch (failure) { setError(cleanError(failure)) } finally { setSaving(false) }
  }
  return <section className="ambio-teams__editor" aria-label={team.id ? `Edit ${team.name}` : 'New team'}>
    <SettingsHead title={team.id ? 'Edit team' : 'New team'} />
    <label className="ambio-teams__name">
      <span>Team name</span>
      <input value={team.name} maxLength={TEAM_LIMITS.name} placeholder={suggestion} autoFocus={!team.id} onChange={event => update({ name: event.target.value, autoName: false })} />
    </label>

    <ol className="ambio-teams__lineup" aria-label="Who does what">
      <RoleRow name="Lead" purpose="Plans with you and hands out the work." members={team.lead} clients={clients} models={models} onSetUp={onSetUp}
        onChange={lead => update({ lead })}>
        <details className="ambio-teams__role-details">
          <DisclosureSummary>Edit lead message</DisclosureSummary>
          <TeamMessage label="Lead message" value={team.leadInstructions ?? ''} placeholder="How should the lead plan, delegate, and check work?"
            onChange={leadInstructions => update({ leadInstructions })} />
        </details>
      </RoleRow>
      {team.roles.map(role => <RoleRow key={role.id} name={role.name.trim() || 'Custom role'} purpose={role.purpose} members={role.candidates} clients={clients} models={models} onSetUp={onSetUp}
        onChange={candidates => setRole(role.id, { candidates })}
        onRemove={team.roles.length > 1 ? () => update({ roles: team.roles.filter(item => item.id !== role.id) }) : undefined}>
        <details className="ambio-teams__role-details" open={newRoleId === role.id || undefined}>
          <DisclosureSummary>Edit role</DisclosureSummary>
          <label className="ambio-teams__role-field">
            <span>Role name</span>
            <input value={role.name} maxLength={TEAM_LIMITS.roleName} autoFocus={newRoleId === role.id}
              onChange={event => setRole(role.id, { name: event.target.value })} />
          </label>
          <TeamMessage label="Role message" value={role.purpose} placeholder="When should the lead use this role, and what should its agents do?"
            onChange={purpose => setRole(role.id, { purpose })} />
        </details>
      </RoleRow>)}
    </ol>
    {team.roles.length < TEAM_LIMITS.roles && <div className="ambio-teams__add-roles">
      {unused.map(role => <button key={role.id} type="button" title={role.purpose}
        onClick={() => addRole(role)}>
        + {role.name}
      </button>)}
      <button type="button" onClick={() => addRole()}>+ Custom role</button>
    </div>}

    <details className="ambio-teams__options">
      <DisclosureSummary>Options</DisclosureSummary>
      <div className="ambio-teams__option">
        <div><strong>Tasks at once</strong><small>How many agents the lead can have working at the same time.</small></div>
        <Segmented label="Tasks at once" value={String(team.maxChildren)} onChange={value => update({ maxChildren: Number(value) })}
          options={Array.from({ length: TEAM_LIMITS.maxChildren }, (_, at) => ({ value: String(at + 1), label: String(at + 1) }))} />
      </div>
      <div className="ambio-teams__option">
        <div><strong>Where tasks work</strong><small>A worktree keeps each task&rsquo;s changes apart until you merge them.</small></div>
        <Segmented label="Where tasks work" value={team.isolation} onChange={isolation => update({ isolation })}
          options={[{ value: 'shared', label: 'Lead’s checkout' }, { value: 'worktree', label: 'Own worktree' }]} />
      </div>
    </details>

    {error && <p className="ambio-teams__error" role="alert">{error}</p>}
    <div className="ambio-teams__actions">
      {team.id && <button type="button" className="ambio-settings__button ambio-settings__button--danger" onClick={() => setConfirmDelete(true)}>Delete</button>}
      <span />
      <button type="button" className="ambio-settings__button" onClick={onDone}>Cancel</button>
      <button type="button" className="ambio-settings__button ambio-teams__primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save team'}</button>
    </div>
    {confirmDelete && <ConfirmDialog title={`Delete ${team.name}?`} confirmLabel="Delete team"
      onConfirm={async () => { await window.ambio.removeTeam(team.id); onDone() }} onClose={() => setConfirmDelete(false)}>
      Conversations already started with this team keep going.
    </ConfirmDialog>}
  </section>
}

/** One role: what it is for, the agent that does it, and the backups that take over in order. */
function RoleRow({ name, purpose, members, clients, models, onChange, onRemove, onSetUp, children }: {
  name: string; purpose: string; members: TeamMember[]; clients: TeamClients; onSetUp?: (client: string) => void
  models: TeamModels; onChange: (members: TeamMember[]) => void; onRemove?: () => void; children: ReactNode
}) {
  const set = (index: number, member: TeamMember) => onChange(members.map((item, at) => at === index ? member : item))
  return <li className="ambio-teams__role">
    <div className="ambio-teams__role-name">
      <strong>{name}</strong>
      <small>{purpose}</small>
      {onRemove && <button type="button" className="ambio-teams__icon" aria-label={`Remove ${name}`} title={`Remove ${name}`} onClick={onRemove}>×</button>}
    </div>
    {children}
    <div className="ambio-teams__agents">
      {members.map((member, index) => <div key={index} className="ambio-teams__agent">
        <span className="ambio-teams__then">{index > 0 ? 'then' : ''}</span>
        <AgentPicker member={member} clients={clients} models={models} onSetUp={onSetUp} label={index === 0 ? name : `${name} backup ${index}`} onChange={next => set(index, next)} />
        {index > 0 && <button type="button" className="ambio-teams__icon" aria-label={`Remove ${name} backup ${index}`} title="Remove backup"
          onClick={() => onChange(members.filter((_, at) => at !== index))}>×</button>}
      </div>)}
      {members.length < TEAM_LIMITS.candidates && <button type="button" className="ambio-teams__link" title="Takes over when the agent above runs out of usage"
        onClick={() => onChange([...members, { ...members.at(-1)! }])}>
        + Backup
      </button>}
    </div>
  </li>
}

function TeamMessage({ label, value, placeholder, onChange }: {
  label: string; value: string; placeholder: string; onChange: (value: string) => void
}) {
  return <label className="ambio-teams__role-field">
    <span>{label}</span>
    <textarea rows={3} value={value} maxLength={TEAM_LIMITS.message} placeholder={placeholder}
      onChange={event => onChange(event.target.value)} />
  </label>
}

/** Use the same CLI catalogs as Message Agent, scoped to the members shown here. */
function useTeamModels(teams: readonly AgentTeam[], clients: TeamClients, everyClient = false) {
  const members = teams.flatMap(team => [...team.lead, ...team.roles.flatMap(role => role.candidates)])
  const catalogs = useAgentModelCatalogs(everyClient ? clients.hosts.filter(host => host.available).map(host => host.id)
    : members.filter(member => member.client !== AMBIO_CHAT_CLIENT && clients.usable(member)).map(member => member.client))
  return {
    catalogs,
    /** What the clients, connections and models read so far are called. */
    labels: [...CLI_CLIENTS, ...clients.hosts, ...Object.values(catalogs).flatMap(catalog => catalog?.options ?? [])].map(item => item.label)
      .concat(clients.providers.map(provider => provider.name)),
    /** Its client's models are not known yet. */
    reading: (member: TeamMember) => member.client === AMBIO_CHAT_CLIENT ? !clients.providers.length
      : !clients.hosts.length || clients.usable(member) && !catalogs[member.client]?.options.length && !catalogs[member.client]?.error,
    options(member: TeamMember): ModelOption[] {
      if (member.client !== AMBIO_CHAT_CLIENT) return catalogs[member.client]?.options ?? []
      const provider = clients.providers.find(item => item.id === member.connection)
      return provider ? chatModelOptions(provider) : []
    },
  }
}

type TeamModels = ReturnType<typeof useTeamModels>

/**
 * One agent, chosen the way the message box chooses one: the client, Ambio
 * chat's connection, the model, then the thinking level when the model has
 * levels. All on one line.
 */
function AgentPicker({ member, clients, models, label, onChange, onSetUp }: {
  member: TeamMember; clients: TeamClients; models: TeamModels; label: string
  onChange: (member: TeamMember) => void; onSetUp?: (client: string) => void
}) {
  const chat = member.client === AMBIO_CHAT_CLIENT
  const logo = (client: string) => <ConnectorLogo clientId={client} className="ambio-select__icon" />
  // Every CLI Ambio can run is listed; one not on this computer opens its setup instead.
  const found = new Set(clients.hosts.filter(host => host.available).map(host => host.id))
  const name = (id: string) => clients.hosts.find(host => host.id === id)?.label ?? CLI_CLIENTS.find(item => item.id === id)?.label ?? id
  const known = [...new Set([...CLI_CLIENTS.map(item => item.id as string), ...clients.hosts.map(host => host.id)])]
  const clientOptions: SelectOption[] = [
    ...known.filter(id => found.has(id)).map(id => ({ value: id, label: name(id), icon: logo(id), group: 'On this computer' })),
    { value: AMBIO_CHAT_CLIENT, label: 'Ambio chat', icon: logo(AMBIO_CHAT_CLIENT), group: 'Built into Ambio', ...(clients.providers.length ? {} : { detail: 'Set up a connection' }) },
    ...known.filter(id => !found.has(id)).map(id => ({ value: id, label: name(id), icon: logo(id), group: 'Not found on this computer', detail: 'Set up' })),
  ]
  const needsSetUp = (id: string) => id === AMBIO_CHAT_CLIENT ? !clients.providers.length : !found.has(id)
  const list = models.options(member)
  const catalog = models.catalogs[member.client]
  const modelAction = !chat && found.has(member.client) && typeof window.ambio?.refreshAgentModels === 'function' ? {
    label: catalog?.refreshing ? 'Refreshing models…' : 'Refresh models',
    busy: catalog?.refreshing,
    error: catalog?.error,
    run: () => void refreshAgentModelCatalog(member.client),
  } : undefined
  const provider = chat ? clients.providers.find(item => item.id === member.connection) : undefined
  // Ambio chat always runs a model of its connection's; another client may keep its own default.
  const modelValue = member.model ?? (chat ? provider?.model ?? '' : '')
  const defaultModel = list.find(model => model.isDefault)?.label
  const modelOptions: SelectOption[] = [...(chat ? [] : [{ value: '', label: 'Default model', ...(defaultModel ? { detail: defaultModel } : {}) }]), ...list.map(model => ({ value: model.id, label: model.label }))]
  if (!modelOptions.some(option => option.value === modelValue)) modelOptions.push({ value: modelValue, label: modelValue || 'Default model' })
  const model = list.find(item => item.id === modelValue)
  const levels = model?.thinkingLevels ?? []
  const thinkingOptions: SelectOption[] = [...(model?.defaultThinking ? [] : [{ value: '', label: 'Default' }]), ...levels.map(level => ({ value: level.id, label: level.label }))]
  const thinkingValue = member.thinking && levels.some(level => level.id === member.thinking) ? member.thinking : model?.defaultThinking ?? ''
  const { model: _model, thinking: _thinking, ...base } = member
  return <div className="ambio-teams__picker">
    <Select label={`Client for ${label}`} value={member.client} options={clientOptions} className="ambio-teams__client"
      onChange={client => needsSetUp(client) ? onSetUp?.(client) : onChange(client === AMBIO_CHAT_CLIENT ? { client, connection: member.connection && chat ? member.connection : clients.providers[0]?.id } : { client })} />
    {chat && <Select label={`Connection for ${label}`} value={member.connection ?? ''} className="ambio-teams__connection" placeholder="Connection"
      options={clients.providers.map(item => ({ value: item.id, label: item.name }))}
      onChange={connection => onChange({ client: AMBIO_CHAT_CLIENT, connection })} />}
    <Select label={`Model for ${label}`} value={modelValue} options={modelOptions} className="ambio-teams__model" action={modelAction}
      onChange={chosen => { const { connection, client } = base; onChange({ client, ...(connection ? { connection } : {}), ...(chosen ? { model: chosen } : {}) }) }} />
    {levels.length > 0 && <Select label={`Thinking for ${label}`} value={thinkingValue} options={thinkingOptions} className="ambio-teams__thinking"
      renderValue={option => <>{option?.label ?? 'Default'}<small>thinking</small></>}
      onChange={thinking => onChange({ ...base, ...(member.model ? { model: member.model } : {}), ...(thinking ? { thinking } : {}) })} />}
  </div>
}

/** A short choice shown all at once: a row of buttons, one pressed. */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return <div className="ambio-teams__segmented" role="radiogroup" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}
